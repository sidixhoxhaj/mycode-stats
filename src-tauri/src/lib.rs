/// OS date and time formats for the UI.
mod formats;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokenusage_core::history::{self, History};
use tokenusage_core::limits::{self, HookState};
use tokenusage_core::model::{Dataset, LimitWindow, MachineInfo, SyncStatus, Tool};
use tokenusage_core::pricing::Pricing;
use tokenusage_core::profiles::{self, LoginEvent, ProfileSettings};
use tokenusage_core::provision;
use tokenusage_core::shared::{self, Step};
use tokenusage_core::supabase::{self, AuthSession, SharedSetting, SupabaseConfig, SyncCache};
use tokenusage_core::{
    apply_pricing, machine_name, os_name, sources, DirSetting, Resolver, Scanner,
};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub auto_detect: bool,
    pub claude_dirs: Vec<DirSetting>,
    pub codex_dirs: Vec<DirSetting>,
    pub machine_name: String,
    pub sync_enabled: bool,
    pub supabase: SupabaseConfig,
    pub refresh_minutes: u32,
    pub profiles: ProfileSettings,
    /// Look for a new version at start and once a day (ADR 0017).
    pub check_updates: bool,
    /// When the profiles and folders shared through sync last changed here. Kept by the app;
    /// whatever the UI sends is ignored.
    pub shared_changed: shared::Changed,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            auto_detect: true,
            claude_dirs: vec![],
            codex_dirs: vec![],
            machine_name: String::new(),
            sync_enabled: false,
            supabase: SupabaseConfig::default(),
            refresh_minutes: 10,
            profiles: ProfileSettings::default(),
            check_updates: true,
            shared_changed: shared::Changed::default(),
        }
    }
}

#[derive(Default)]
struct Inner {
    scanner: Scanner,
    logins: Option<Vec<LoginEvent>>,
    pricing: Option<(Arc<Pricing>, Instant)>,
}

#[derive(Default, Clone)]
struct AppState(Arc<Mutex<Inner>>);

fn config_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}
fn cache_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

/// Writes a file only this user can read. On Unix it is 0600 from the first byte (no window where
/// another user could open it); each write uses its own temp file, so two writes can't mix.
fn write_private(path: &PathBuf, data: &str) -> Result<(), String> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("{}.{n}.tmp", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let result = (|| {
        let mut f = opts.open(&tmp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            f.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        }
        f.write_all(data.as_bytes())?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}

fn read_settings(app: &AppHandle) -> Settings {
    std::fs::read_to_string(config_dir(app).join("settings.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

// ---- local history: this machine's usage after the tools delete old logs (ADR 0020) ----

fn history_file(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("history.json")
}

/// Hash of the history last written, so an unchanged history isn't written again.
static HISTORY_HASH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// One read-merge-save (or clear) at a time, so a clear isn't undone by a scan already running.
static HISTORY_LOCK: Mutex<()> = Mutex::new(());

/// The saved history. A file that can't be read is moved aside as `history.json.bad`, never
/// overwritten, so a bad file or a future format change can't lose it.
fn read_history(app: &AppHandle) -> History {
    let path = history_file(app);
    match std::fs::read_to_string(&path) {
        Ok(s) => serde_json::from_str(&s).unwrap_or_else(|_| {
            let _ = std::fs::rename(&path, path.with_extension("json.bad"));
            History::default()
        }),
        Err(_) => History::default(),
    }
}

fn save_history(app: &AppHandle, h: &History) {
    use std::hash::{Hash, Hasher};
    use std::sync::atomic::Ordering;
    let Ok(json) = serde_json::to_string(h) else {
        return;
    };
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    json.hash(&mut hasher);
    let hash = hasher.finish();
    if HISTORY_HASH.load(Ordering::Relaxed) == hash {
        return;
    }
    if write_private(&history_file(app), &json).is_ok() {
        HISTORY_HASH.store(hash, Ordering::Relaxed);
    }
}

#[tauri::command]
fn clear_history(app: AppHandle) -> Result<(), String> {
    let _guard = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    HISTORY_HASH.store(0, std::sync::atomic::Ordering::Relaxed);
    match std::fs::remove_file(history_file(&app)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

// ---- login tracking: remembers which account each config folder had, and when ----

fn logins_file(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("logins.json")
}

/// Records any account switch since the last check. Returns the full login log.
fn track_logins(app: &AppHandle, state: &AppState) -> Vec<LoginEvent> {
    let settings = read_settings(app);
    let srcs = sources::discover(
        settings.auto_detect,
        &settings.claude_dirs,
        &settings.codex_dirs,
    );
    let mut inner = state.0.lock().unwrap();
    if inner.logins.is_none() {
        inner.logins = Some(
            std::fs::read_to_string(logins_file(app))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default(),
        );
    }
    let log = inner.logins.as_mut().unwrap();
    let now = tokenusage_core::now();
    let mut changed = false;
    for src in srcs.iter().filter(|s| !s.manual_label) {
        changed |= profiles::track_login(
            log,
            src.tool,
            &src.root,
            sources::current_email(src.tool, &src.root),
            now,
        );
    }
    if changed {
        let _ = write_private(
            &logins_file(app),
            &serde_json::to_string_pretty(log).unwrap_or_default(),
        );
    }
    log.clone()
}

// ---- login session: a file only this user can read (ADR 0019) ----

fn auth_file(app: &AppHandle) -> PathBuf {
    config_dir(app).join("session.json")
}

fn load_auth(app: &AppHandle) -> Option<AuthSession> {
    std::fs::read_to_string(auth_file(app))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

fn store_auth(app: &AppHandle, a: &AuthSession) -> Result<(), String> {
    let json = serde_json::to_string(a).map_err(|e| e.to_string())?;
    write_private(&auth_file(app), &json).map_err(|e| format!("Couldn't save the sign-in: {e}"))
}

fn clear_auth(app: &AppHandle) {
    let _ = std::fs::remove_file(auth_file(app));
    let _ = std::fs::remove_file(cache_dir(app).join("sync-cache.json"));
}

fn this_machine(s: &Settings) -> String {
    let n = s.machine_name.trim();
    if n.is_empty() {
        machine_name()
    } else {
        n.to_string()
    }
}

// ---- commands ----

#[tauri::command]
fn get_settings(app: AppHandle) -> Settings {
    let mut s = read_settings(&app);
    if s.machine_name.trim().is_empty() {
        s.machine_name = machine_name();
    }
    s
}

fn write_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    write_private(&config_dir(app).join("settings.json"), &json)
}

#[tauri::command]
fn save_settings(app: AppHandle, mut settings: Settings) -> Result<(), String> {
    // Note when the settings shared with other devices change, so sync knows which copy is newer.
    let old = read_settings(&app);
    let now = tokenusage_core::now();
    settings.shared_changed = old.shared_changed;
    if settings.profiles != old.profiles {
        settings.shared_changed.profiles = now;
    }
    let folders =
        |s: &Settings| shared::shared_folders(&s.claude_dirs, &s.codex_dirs, &shared::home());
    if folders(&settings) != folders(&old) {
        settings.shared_changed.folders = now;
    }
    write_settings(&app, &settings)
}

/// Brings the shared settings (profiles, folders) in line with the other devices: the newest
/// change wins. Saves the settings file when something changed.
fn sync_shared_settings(
    app: &AppHandle,
    settings: &mut Settings,
    auth: &AuthSession,
) -> Result<(), String> {
    let remote = supabase::pull_settings(&settings.supabase, auth)?;
    let find = |k: &str| remote.iter().find(|r| r.key == k);
    let home = shared::home();
    let now = tokenusage_core::now();
    let mut push = Vec::new();
    let mut changed = false;

    // Profiles: take the stored ones if newer and valid; otherwise upload ours.
    let r = find(shared::PROFILES);
    let mut step = shared::step(
        settings.shared_changed.profiles,
        r.map(|r| r.changed_at),
        now,
    );
    if let (Step::Adopt, Some(r)) = (&step, r) {
        match shared::parse_profiles(&r.value) {
            Some(p) => {
                settings.profiles = p;
                settings.shared_changed.profiles = r.changed_at;
                changed = true;
            }
            None => step = Step::Push,
        }
    }
    if step == Step::Push {
        push.push(SharedSetting {
            key: shared::PROFILES.into(),
            value: serde_json::to_value(shared::shared_profiles(&settings.profiles, &home))
                .map_err(|e| e.to_string())?,
            changed_at: settings.shared_changed.profiles.clamp(1, now),
        });
    }

    // Folders: the same, for folders inside the home folder.
    let r = find(shared::FOLDERS);
    let mut step = shared::step(
        settings.shared_changed.folders,
        r.map(|r| r.changed_at),
        now,
    );
    if let (Step::Adopt, Some(r)) = (&step, r) {
        match shared::parse_folders(&r.value) {
            Some(f) => {
                let (claude, codex) =
                    shared::apply_folders(&settings.claude_dirs, &settings.codex_dirs, &f, &home);
                settings.claude_dirs = claude;
                settings.codex_dirs = codex;
                settings.shared_changed.folders = r.changed_at;
                changed = true;
            }
            None => step = Step::Push,
        }
    }
    if step == Step::Push {
        push.push(SharedSetting {
            key: shared::FOLDERS.into(),
            value: serde_json::to_value(shared::shared_folders(
                &settings.claude_dirs,
                &settings.codex_dirs,
                &home,
            ))
            .map_err(|e| e.to_string())?,
            changed_at: settings.shared_changed.folders.clamp(1, now),
        });
    }

    if !push.is_empty() {
        supabase::push_settings(&settings.supabase, auth, &push)?;
        for p in &push {
            match p.key.as_str() {
                shared::PROFILES => settings.shared_changed.profiles = p.changed_at,
                _ => settings.shared_changed.folders = p.changed_at,
            }
        }
        changed = true;
    }
    if changed {
        write_settings(app, settings)?;
    }
    Ok(())
}

/// The stored login session, refreshed when it is about to expire.
fn fresh_auth(app: &AppHandle, cfg: &SupabaseConfig) -> Result<AuthSession, String> {
    let a = load_auth(app).ok_or("Not signed in")?;
    match supabase::ensure_fresh(cfg, &a)? {
        Some(n) => {
            store_auth(app, &n)?;
            Ok(n)
        }
        None => Ok(a),
    }
}

#[tauri::command]
async fn sign_in(app: AppHandle, email: String, password: String) -> Result<String, String> {
    let cfg = read_settings(&app).supabase;
    if !cfg.is_set() {
        return Err("Add your Supabase URL and publishable key first.".into());
    }
    let a =
        tauri::async_runtime::spawn_blocking(move || supabase::sign_in(&cfg, &email, &password))
            .await
            .map_err(|e| e.to_string())??;
    store_auth(&app, &a)?;
    Ok(a.email)
}

// ---- setting up a Supabase project with the user's access token (ADR 0016) ----
// The token comes in with each call and is never stored.

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct SupabaseOverview {
    orgs: Vec<provision::Org>,
    projects: Vec<provision::Project>,
    can_create: bool,
    regions: Vec<(String, String)>,
}

#[tauri::command]
async fn supabase_overview(token: String) -> Result<SupabaseOverview, String> {
    let o = blocking(move || provision::overview(&token)).await?;
    Ok(SupabaseOverview {
        orgs: o.orgs,
        projects: o.projects,
        can_create: o.can_create,
        regions: provision::REGIONS
            .iter()
            .map(|(c, n)| (c.to_string(), n.to_string()))
            .collect(),
    })
}

/// One project from its URL or reference, for a token that can't list projects.
#[tauri::command]
async fn supabase_project(token: String, project: String) -> Result<provision::Project, String> {
    blocking(move || provision::project(&token, &project)).await
}

#[tauri::command]
async fn supabase_create_project(
    token: String,
    org: String,
    name: String,
    region: String,
) -> Result<String, String> {
    blocking(move || provision::create_project(&token, &org, &name, &region)).await
}

#[tauri::command]
async fn supabase_wait_ready(token: String, reference: String) -> Result<(), String> {
    blocking(move || provision::wait_ready(&token, &reference)).await
}

#[tauri::command]
async fn supabase_add_tables(token: String, reference: String) -> Result<(), String> {
    blocking(move || provision::add_tables(&token, &reference)).await
}

/// Keys, sign-ups and the sync account; then saves the project and turns sync on.
#[tauri::command]
async fn supabase_finish(
    app: AppHandle,
    token: String,
    reference: String,
    created_here: bool,
    email: String,
    password: String,
) -> Result<String, String> {
    let (cfg, session) =
        blocking(move || provision::finish(&token, &reference, created_here, &email, &password))
            .await?;
    let mut s = read_settings(&app);
    s.supabase = cfg;
    s.sync_enabled = true;
    write_settings(&app, &s)?;
    store_auth(&app, &session)?;
    Ok(session.email)
}

#[tauri::command]
async fn sign_out(app: AppHandle) -> Result<(), String> {
    let cfg = read_settings(&app).supabase;
    if let Some(a) = load_auth(&app) {
        let _ = tauri::async_runtime::spawn_blocking(move || supabase::sign_out(&cfg, &a)).await;
    }
    clear_auth(&app);
    Ok(())
}

#[tauri::command]
async fn delete_machine_data(app: AppHandle) -> Result<(), String> {
    let s = read_settings(&app);
    let a = load_auth(&app).ok_or("Not signed in")?;
    let machine = this_machine(&s);
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let a = match supabase::ensure_fresh(&s.supabase, &a)? {
            Some(n) => {
                store_auth(&app2, &n)?;
                n
            }
            None => a,
        };
        supabase::delete_machine(&s.supabase, &a, &machine)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = std::fs::remove_file(cache_dir(&app).join("sync-cache.json"));
    // Otherwise the next sync uploads it all again, saved history included (ADR 0020).
    let mut s = read_settings(&app);
    s.sync_enabled = false;
    write_settings(&app, &s)
}

/// Removes another device and its synced usage from the project (Settings → Devices → Remove).
/// Every machine drops it from its cache on its next sync. If that computer syncs again, it
/// comes back with what its logs still hold.
#[tauri::command]
async fn remove_device(app: AppHandle, name: String) -> Result<(), String> {
    let s = read_settings(&app);
    if name.trim().is_empty() || name == this_machine(&s) {
        return Err("Use \"Delete this machine's data\" for this device.".into());
    }
    let a = load_auth(&app).ok_or("Not signed in")?;
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let a = match supabase::ensure_fresh(&s.supabase, &a)? {
            Some(n) => {
                store_auth(&app2, &n)?;
                n
            }
            None => a,
        };
        supabase::delete_machine(&s.supabase, &a, &name)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn load_data(
    app: AppHandle,
    state: State<'_, AppState>,
    sync: bool,
) -> Result<Dataset, String> {
    let state = state.inner().clone();
    LAST_REFRESH.store(tokenusage_core::now(), std::sync::atomic::Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || collect(&app, &state, sync))
        .await
        .map_err(|e| e.to_string())
}

// ---- plan limits ----

/// Limit windows seen so far. Claude Code only shows the current ones, so the app keeps history.
fn limits_file(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("limits.json")
}

fn update_limit_history(app: &AppHandle, new: Vec<LimitWindow>) -> Vec<LimitWindow> {
    let path = limits_file(app);
    let mut all: Vec<LimitWindow> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let before = all.clone();
    limits::merge(&mut all, new);
    let keep_from = tokenusage_core::now() - 400 * 86400;
    all.retain(|w| w.resets_at >= keep_from);
    if all != before {
        let _ = write_private(&path, &serde_json::to_string(&all).unwrap_or_default());
    }
    all
}

#[derive(Serialize)]
struct LimitHook {
    path: String,
    account: String,
    state: HookState,
}

fn claude_roots(app: &AppHandle) -> Vec<(PathBuf, String)> {
    let settings = read_settings(app);
    sources::discover(
        settings.auto_detect,
        &settings.claude_dirs,
        &settings.codex_dirs,
    )
    .into_iter()
    .filter(|s| s.tool == Tool::ClaudeCode && s.root.is_dir())
    .map(|s| (s.root, s.account))
    .collect()
}

/// Whether each Claude Code folder saves its plan limits for the app.
#[tauri::command]
fn claude_limit_hooks(app: AppHandle) -> Vec<LimitHook> {
    claude_roots(&app)
        .into_iter()
        .map(|(root, account)| LimitHook {
            state: limits::hook_state(&root),
            path: root.to_string_lossy().into(),
            account,
        })
        .collect()
}

#[tauri::command]
fn set_claude_limit_hooks(app: AppHandle, on: bool) -> Result<Vec<LimitHook>, String> {
    let mut errors = Vec::new();
    for (root, _) in claude_roots(&app) {
        if let Err(e) = limits::set_hook(&root, on) {
            errors.push(e);
        }
    }
    if errors.is_empty() {
        Ok(claude_limit_hooks(app))
    } else {
        Err(errors.join("\n"))
    }
}

#[derive(Serialize)]
struct AppInfo {
    version: String,
}

#[tauri::command]
fn app_info(app: AppHandle) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
    }
}

// ---- updates (ADR 0017) ----

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    notes: String,
    /// This copy can't replace itself (Linux .deb or .rpm): show where to get the new version.
    manual: bool,
}

#[derive(Clone, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum UpdateProgress {
    Downloading { done: u64, total: Option<u64> },
    Installing,
}

/// Linux installs from .deb or .rpm can't be replaced by the updater; only an AppImage can.
fn manual_updates() -> bool {
    cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_none()
}

fn update_error(e: tauri_plugin_updater::Error) -> String {
    use tauri_plugin_updater::Error as E;
    match e {
        E::Minisign(_) | E::SignatureUtf8(_) => {
            "The download isn't signed by Token Usage, so it wasn't installed.".into()
        }
        E::Reqwest(e) => format!("Couldn't reach GitHub: {e}"),
        other => format!("Couldn't update: {other}"),
    }
}

/// Looks for a newer release. The updater checks its signature before installing anything.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;
    if manual_updates() {
        let current = app.package_info().version.to_string();
        let latest = blocking(tokenusage_core::update::latest_version).await?;
        return Ok(
            tokenusage_core::update::is_newer(&latest, &current).then_some(UpdateInfo {
                version: latest,
                notes: String::new(),
                manual: true,
            }),
        );
    }
    let update = app
        .updater()
        .map_err(update_error)?
        .check()
        .await
        .map_err(update_error)?;
    Ok(update.map(|u| UpdateInfo {
        version: u.version,
        notes: u.body.unwrap_or_default(),
        manual: false,
    }))
}

/// Downloads, checks the signature, installs and restarts. Doesn't return when it works.
#[tauri::command]
async fn install_update(
    app: AppHandle,
    progress: tauri::ipc::Channel<UpdateProgress>,
) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    if manual_updates() {
        return Err("Install the new version from the GitHub releases page.".into());
    }
    let update = app
        .updater()
        .map_err(update_error)?
        .check()
        .await
        .map_err(update_error)?
        .ok_or("You're on the latest version.")?;
    let mut done = 0u64;
    update
        .download_and_install(
            |chunk, total| {
                done += chunk as u64;
                let _ = progress.send(UpdateProgress::Downloading { done, total });
            },
            || {
                let _ = progress.send(UpdateProgress::Installing);
            },
        )
        .await
        .map_err(update_error)?;
    QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
    app.restart();
}

fn collect(app: &AppHandle, state: &AppState, do_sync: bool) -> Dataset {
    let mut settings = read_settings(app);
    let mut status = SyncStatus {
        enabled: settings.sync_enabled && settings.supabase.is_set(),
        ..Default::default()
    };
    let auth = if status.enabled {
        match fresh_auth(app, &settings.supabase) {
            Ok(a) => {
                status.signed_in_as = Some(a.email.clone());
                Some(a)
            }
            Err(e) => {
                status.error = Some(e);
                None
            }
        }
    } else {
        None
    };
    // Shared settings first, so profiles and folders from other devices apply to this scan.
    if let (true, Some(a)) = (do_sync, &auth) {
        if let Err(e) = sync_shared_settings(app, &mut settings, a) {
            status.error = Some(e);
        }
    }
    let machine = this_machine(&settings);

    let srcs = sources::discover(
        settings.auto_detect,
        &settings.claude_dirs,
        &settings.codex_dirs,
    );
    let logins = track_logins(app, state);
    let resolver = Resolver::new(&settings.profiles, &logins);
    let local = state
        .0
        .lock()
        .unwrap()
        .scanner
        .scan(&machine, &srcs, &resolver);
    let tracking_since = logins.iter().map(|e| e.ts).min().unwrap_or(0);

    let pricing = {
        let mut inner = state.0.lock().unwrap();
        let stale = inner
            .pricing
            .as_ref()
            .map(|(_, t)| t.elapsed() > Duration::from_secs(6 * 3600))
            .unwrap_or(true);
        if stale {
            let p = Pricing::load(Some(&cache_dir(app).join("prices.json")));
            inner.pricing = Some((Arc::new(p), Instant::now()));
        }
        inner.pricing.as_ref().unwrap().0.clone()
    };

    // Insights from this device's parsed logs: same file cache as the scan, in memory only.
    let insights = {
        let files = state.0.lock().unwrap().scanner.steps(&srcs);
        tokenusage_core::insights::compute(&files, &pricing, &machine, tokenusage_core::now())
    };

    let limits = update_limit_history(app, local.limits);
    let merged = {
        let _guard = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let m = history::merge(&read_history(app), local.records, local.sessions, &machine);
        save_history(app, &history::to_save(&m.records, &m.sessions));
        m
    };
    let (history_since, history_kept) = (merged.since, merged.from_history as u64);
    let mut records = merged.records;
    let mut sessions = merged.sessions;
    let mut machines = vec![MachineInfo {
        name: machine.clone(),
        os: os_name(),
        last_sync: 0,
        local: true,
    }];
    let mut limits = limits;

    if status.enabled {
        let cache_path = cache_dir(app).join("sync-cache.json");
        let mut cache: SyncCache = std::fs::read_to_string(&cache_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        if let (true, Some(a)) = (do_sync, &auth) {
            let os = os_name();
            let upload = Some(supabase::Upload {
                machine: &machine,
                os: &os,
                records: &records,
                sessions: &sessions,
                limits: &limits,
            });
            match supabase::sync(&settings.supabase, a, &mut cache, upload) {
                Ok(n) => {
                    status.pushed_rows = n;
                    status.last_push = tokenusage_core::now();
                }
                Err(e) => status.error = Some(e),
            }
            status.schema_outdated = cache.schema_outdated;
            let _ = write_private(
                &cache_path,
                &serde_json::to_string(&cache).unwrap_or_default(),
            );
        }
        // Show other machines from the cache (also when offline).
        if cache.user_id.is_empty() || status.signed_in_as.is_some() || status.error.is_some() {
            let other = |m: &str| m != machine;
            records.extend(
                cache
                    .records
                    .values()
                    .filter(|r| other(&r.machine))
                    .cloned(),
            );
            sessions.extend(
                cache
                    .sessions
                    .values()
                    .filter(|s| other(&s.machine))
                    .cloned(),
            );
            machines.extend(cache.machines.values().filter(|m| other(&m.name)).cloned());
            // Limits are per account, so readings from every device merge into one window.
            let theirs = cache
                .limits
                .iter()
                .filter(|(k, _)| other(k.split('|').next().unwrap_or("")))
                .map(|(_, w)| w.clone());
            limits::merge(&mut limits, theirs);
        }
    }

    // Sync turned off here: still signed in, so Settings can show the account and the switch.
    // Set only now, so the other devices' cached usage above stays hidden.
    if !status.enabled && settings.supabase.is_set() {
        status.signed_in_as = load_auth(app).map(|a| a.email);
    }
    let (est, unk) = apply_pricing(&mut records, &pricing);
    Dataset {
        generated_at: tokenusage_core::now(),
        machine,
        machines,
        sync: status,
        records,
        sessions,
        sources: local.sources,
        pricing_source: pricing.source.clone(),
        estimated_models: est,
        unpriced_models: unk,
        profiles: settings.profiles.profiles.clone(),
        tracking_since,
        limits,
        history_since,
        history_kept,
        insights,
    }
}

/// Set only by Quit in the menu bar menu. Any other quit (⌘Q, Dock, app menu) keeps the app
/// running in the menu bar, so it keeps tracking account switches and plan limits.
static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Hides the window and, on macOS, the Dock icon: the app lives on in the menu bar.
fn to_background(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
}

fn show_window(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Menu bar / tray glyph: the brand mark (prompt and three bars), 32×32 px (16 pt on Retina).
/// `icons/tray.alpha` is its alpha mask, made by scripts/make-icons.py. Black on macOS, used as a
/// template image so the system tints it; white on Windows and Linux, as on their dark taskbars.
fn tray_glyph(rgb: [u8; 3]) -> tauri::image::Image<'static> {
    const N: u32 = 32;
    let alpha = include_bytes!("../icons/tray.alpha");
    let px = alpha
        .iter()
        .flat_map(|&a| [rgb[0], rgb[1], rgb[2], a])
        .collect::<Vec<u8>>();
    tauri::image::Image::new_owned(px, N, N)
}

/// What the menu bar shows; computed by the UI (stats.ts) from all synced devices.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct TraySummary {
    today: String,
    /// Unix seconds when the numbers were read.
    updated: i64,
    accounts: Vec<TrayAccount>,
    /// A weekly-limit warning, when you're close to the limit or over pace.
    pace: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct TrayAccount {
    tool: String,
    profile: String,
    /// "Personal · me@personal.dev": the label of the native menu (Linux).
    account: String,
    email: String,
    today: String,
    week: String,
    /// Current 5-hour limit use (0–100), if known.
    session: Option<f64>,
    /// The popover's limit bars: weekly use and reset times, unix seconds.
    session_resets: Option<i64>,
    week_used: Option<f64>,
    week_resets: Option<i64>,
    has_limits: bool,
    limits: Vec<String>,
}

/// The latest summary, for the popover to read when it opens.
static TRAY_SUMMARY: Mutex<Option<TraySummary>> = Mutex::new(None);

/// Linux trays (AppIndicator) only show native menus; macOS and Windows get the popover.
const TRAY_POPOVER: bool = cfg!(any(target_os = "macos", target_os = "windows"));
const POPOVER_WIDTH: f64 = 360.0;

fn tray_menu<R: tauri::Runtime, M: Manager<R>>(
    app: &M,
    summary: Option<&TraySummary>,
) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let menu = Menu::new(app)?;
    // Info rows open the app when clicked; ids starting with "open" do that.
    let mut n = 0;
    let mut info = |text: String| {
        n += 1;
        MenuItem::with_id(app, format!("open-{n}"), text, true, None::<&str>)
    };
    menu.append(&MenuItem::with_id(
        app,
        "title",
        "Token Usage",
        false,
        None::<&str>,
    )?)?;
    match summary {
        None => menu.append(&info("Loading…".into())?)?,
        Some(s) => {
            menu.append(&info(format!("Today: {} tokens, all devices", s.today))?)?;
            if let Some(p) = &s.pace {
                menu.append(&info(p.clone())?)?;
            }
            if !s.accounts.is_empty() {
                menu.append(&PredefinedMenuItem::separator(app)?)?;
                menu.append(&MenuItem::with_id(
                    app,
                    "accounts",
                    "Accounts",
                    false,
                    None::<&str>,
                )?)?;
            }
            for a in &s.accounts {
                menu.append(&info(a.account.clone())?)?;
                if a.limits.is_empty() {
                    menu.append(&info(format!(
                        "    Today {} · This week {}",
                        a.today, a.week
                    ))?)?;
                }
                for l in &a.limits {
                    menu.append(&info(format!("    {l}"))?)?;
                }
            }
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "open",
        "Open Token Usage",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "Quit Token Usage",
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/// The tray icon's right-click menu next to the popover (macOS and Windows).
fn popover_context_menu<R: tauri::Runtime, M: Manager<R>>(
    app: &M,
) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "open",
        "Open Token Usage",
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        if cfg!(windows) {
            "Exit Token Usage"
        } else {
            "Quit Token Usage"
        },
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/// Updates the menu bar with the latest numbers.
#[tauri::command]
fn set_tray_summary(app: AppHandle, summary: TraySummary) -> Result<(), String> {
    if TRAY_POPOVER {
        let _ = app.emit_to("tray", "tray-summary", &summary);
    } else if let Some(tray) = app.tray_by_id("main") {
        let menu = tray_menu(&app, Some(&summary)).map_err(|e| e.to_string())?;
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    *TRAY_SUMMARY.lock().unwrap() = Some(summary);
    Ok(())
}

/// The latest numbers, for the popover.
#[tauri::command]
fn get_tray_summary() -> Option<TraySummary> {
    TRAY_SUMMARY.lock().unwrap().clone()
}

/// A popover button: open the app, refresh or quit; or Escape (hide).
#[tauri::command]
fn tray_action(app: AppHandle, action: String) {
    // Refresh keeps the popover open: it shows the new numbers when they arrive.
    if action == "refresh" {
        let _ = app.emit_to("main", "refresh", ());
        return;
    }
    hide_popover(&app);
    match action.as_str() {
        "hide" => {}
        "quit" => {
            QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
            app.exit(0);
        }
        _ => show_window(&app),
    }
}

/// The popover's content height in logical pixels, so the window fits it.
#[tauri::command]
fn tray_resize(app: AppHandle, height: f64) {
    if let Some(w) = app.get_webview_window("tray") {
        let h = height.clamp(120.0, 640.0);
        let _ = w.set_size(tauri::LogicalSize::new(POPOVER_WIDTH, h));
        if let Some(anchor) = *POPOVER_ANCHOR.lock().unwrap() {
            place_popover(&w, anchor);
        }
    }
}

/// Where the tray icon is (physical pixels: x, y, width, height), to place the popover by it.
static POPOVER_ANCHOR: Mutex<Option<(f64, f64, f64, f64)>> = Mutex::new(None);
/// When the popover last hid. A click on the icon right after it closes the popover (the click
/// takes focus away first), so it shouldn't open it again.
static POPOVER_HIDDEN: Mutex<Option<Instant>> = Mutex::new(None);

fn hide_popover(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("tray") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            *POPOVER_HIDDEN.lock().unwrap() = Some(Instant::now());
        }
    }
}

/// Centers the popover under the icon (macOS menu bar) or above it (Windows taskbar), inside the screen.
fn place_popover(w: &tauri::WebviewWindow, (x, y, iw, ih): (f64, f64, f64, f64)) {
    let Ok(size) = w.outer_size() else { return };
    let (pw, ph) = (size.width as f64, size.height as f64);
    let scale = w.scale_factor().unwrap_or(1.0);
    let gap = 6.0 * scale;
    let mut px = x + iw / 2.0 - pw / 2.0;
    // The taskbar is usually at the bottom on Windows; the menu bar is at the top on macOS.
    let mut py = if cfg!(target_os = "windows") {
        y - ph - gap
    } else {
        y + ih + gap
    };
    if let Ok(Some(m)) = w.monitor_from_point(x + iw / 2.0, y + ih / 2.0) {
        let area = m.work_area();
        let (ax, ay) = (area.position.x as f64, area.position.y as f64);
        let (aw, ah) = (area.size.width as f64, area.size.height as f64);
        px = px.clamp(ax + gap, (ax + aw - pw - gap).max(ax + gap));
        if py + ph > ay + ah || py < ay {
            // A taskbar at the top: open below the icon instead.
            py = if y + ih + gap + ph <= ay + ah {
                y + ih + gap
            } else {
                (ay + ah - ph - gap).max(ay)
            };
        }
    }
    let _ = w.set_position(tauri::PhysicalPosition::new(px, py));
}

fn toggle_popover(app: &AppHandle, rect: tauri::Rect) {
    let Some(w) = app.get_webview_window("tray") else {
        return;
    };
    if w.is_visible().unwrap_or(false) {
        hide_popover(app);
        return;
    }
    if POPOVER_HIDDEN
        .lock()
        .unwrap()
        .is_some_and(|t| t.elapsed() < Duration::from_millis(300))
    {
        return;
    }
    let scale = w.scale_factor().unwrap_or(1.0);
    let pos = rect.position.to_physical::<f64>(scale);
    let size = rect.size.to_physical::<f64>(scale);
    let anchor = (pos.x, pos.y, size.width, size.height);
    *POPOVER_ANCHOR.lock().unwrap() = Some(anchor);
    place_popover(&w, anchor);
    let _ = w.show();
    let _ = w.set_focus();
    let _ = app.emit_to("tray", "tray-opened", ());
}

/// The popover window: borderless, out of the Dock and taskbar, hidden until the icon is clicked.
fn build_popover(app: &tauri::App) -> tauri::Result<()> {
    let mut b =
        tauri::WebviewWindowBuilder::new(app, "tray", tauri::WebviewUrl::App("index.html".into()))
            .title("Token Usage")
            .inner_size(POPOVER_WIDTH, 360.0)
            .decorations(false)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible(false)
            .shadow(true);
    #[cfg(target_os = "macos")]
    {
        use tauri::utils::config::WindowEffectsConfig;
        use tauri::window::{Effect, EffectState};
        b = b
            .transparent(true)
            .visible_on_all_workspaces(true)
            .effects(WindowEffectsConfig {
                effects: vec![Effect::Popover],
                state: Some(EffectState::Active),
                radius: Some(12.0),
                ..Default::default()
            });
    }
    b.build()?;
    Ok(())
}

/// Tray / menu bar icon: the desktop app keeps running there when the window is closed,
/// so it can keep tracking account switches. Clicking it shows today's usage.
// ---- open at login (ADR 0021) ----
//
// macOS 13+ registers the app itself, so Login Items shows "Token Usage" with its icon. A launch
// agent, which the plugin writes, shows up as the bare program "tokenusage", and macOS ignores
// its bundle id unless the app is signed with a Developer ID. Everything else uses the plugin.

#[cfg(target_os = "macos")]
mod login_item {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{class, msg_send};
    use smappservice_rs::{AppService, ServiceManagementError, ServiceStatus, ServiceType};
    use std::path::PathBuf;
    use tauri::{AppHandle, Manager};

    /// Whether this macOS has the login item API (13 and later).
    pub fn supported() -> bool {
        AnyClass::get(c"SMAppService").is_some()
    }

    /// The launch agent an older version of the app left, if any.
    fn old_agent(app: &AppHandle) -> Option<PathBuf> {
        let dir = app.path().home_dir().ok()?.join("Library/LaunchAgents");
        // Names from before and after the rename to Token Usage (ADR 0025).
        [
            "Token Usage.plist",
            "com.sidixhoxhaj.tokenusage.plist",
            "MyCode Stats.plist",
            "com.sidixhoxhaj.mycodestats.plist",
        ]
        .iter()
        .map(|f| dir.join(f))
        .find(|f| f.exists())
    }

    fn remove_old_agents(app: &AppHandle) -> Result<(), String> {
        while let Some(f) = old_agent(app) {
            std::fs::remove_file(f).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn is_enabled() -> bool {
        AppService::new(ServiceType::MainApp).status() == ServiceStatus::Enabled
    }

    pub fn enable(app: &AppHandle) -> Result<(), String> {
        let item = AppService::new(ServiceType::MainApp);
        let result = item.register();
        match item.status() {
            ServiceStatus::Enabled => remove_old_agents(app),
            ServiceStatus::RequiresApproval => Err(
                "Turn on Token Usage in System Settings, General, Login Items & Extensions.".into(),
            ),
            _ => Err(match result {
                Err(e) => format!("macOS couldn't add the login item: {e}"),
                Ok(()) => "macOS couldn't add the login item.".into(),
            }),
        }
    }

    pub fn disable(app: &AppHandle) -> Result<(), String> {
        remove_old_agents(app)?;
        match AppService::new(ServiceType::MainApp).unregister() {
            Ok(()) | Err(ServiceManagementError::JobNotFound) => Ok(()),
            Err(_) if !is_enabled() => Ok(()),
            Err(e) => Err(format!("macOS couldn't remove the login item: {e}")),
        }
    }

    /// Moves a login item from an older version to the app itself.
    pub fn migrate(app: &AppHandle) {
        if supported() && old_agent(app).is_some() {
            let _ = enable(app);
        }
    }

    /// Whether macOS opened the app as a login item. The answer is in the event that launched it,
    /// so this only works while the app is starting.
    pub fn opened_at_login() -> bool {
        const PROP_DATA: u32 = u32::from_be_bytes(*b"prdt"); // keyAEPropData
        const LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit"); // keyAELaunchedAsLogInItem

        // SAFETY: documented methods of NSAppleEventManager and NSAppleEventDescriptor, with the
        // argument and return types from Apple's headers; called on the main thread.
        unsafe {
            let manager: Option<Retained<AnyObject>> =
                msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
            let Some(manager) = manager else { return false };
            let event: Option<Retained<AnyObject>> = msg_send![&*manager, currentAppleEvent];
            let Some(event) = event else { return false };
            let data: Option<Retained<AnyObject>> =
                msg_send![&*event, paramDescriptorForKeyword: PROP_DATA];
            let Some(data) = data else { return false };
            let code: u32 = msg_send![&*data, enumCodeValue];
            code == LOGIN_ITEM
        }
    }
}

#[tauri::command]
fn autostart(app: AppHandle) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    #[cfg(target_os = "macos")]
    if login_item::supported() {
        return Ok(login_item::is_enabled());
    }
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    #[cfg(target_os = "macos")]
    if login_item::supported() {
        return if on {
            login_item::enable(&app)
        } else {
            login_item::disable(&app)
        };
    }
    let item = app.autolaunch();
    if on { item.enable() } else { item.disable() }.map_err(|e| e.to_string())
}

// ---- moving over from MyCode Stats (ADR 0025) ----

/// The app's identifier before it was renamed to Token Usage. Its folders sit next to the new ones.
const OLD_IDENTIFIER: &str = "com.sidixhoxhaj.mycodestats";

/// Copies the old app's settings, history, login data, limit history and sync sign-in to the new
/// folders, the first time the renamed app starts. A folder is copied only if the new one has none
/// of the app's own files yet, so it happens once and never overwrites anything. The copy goes to a
/// temporary folder first and is moved into place only when complete, so a failed copy is tried
/// again next time. The old folders stay, so going back to the old version still works, except the
/// sync sign-in: it's removed from the old folder, so signing out leaves no copy behind (a downgraded
/// app asks to sign in again). Returns whether anything was copied.
fn copy_old_folders(app: &AppHandle) -> bool {
    let p = app.path();
    let mut copied = false;
    for dir in [p.app_config_dir(), p.app_data_dir(), p.app_cache_dir()]
        .into_iter()
        .flatten()
    {
        let Some(old) = dir.parent().map(|d| d.join(OLD_IDENTIFIER)) else {
            continue;
        };
        let has_own_files = std::fs::read_dir(&dir).is_ok_and(|r| {
            r.flatten()
                .any(|e| !WEBVIEW_DIRS.contains(&e.file_name().to_string_lossy().as_ref()))
        });
        if !old.is_dir() || has_own_files {
            continue;
        }
        let tmp = dir.with_extension("copying");
        let _ = std::fs::remove_dir_all(&tmp);
        let moved = copy_dir(&old, &tmp).and_then(|()| {
            std::fs::create_dir_all(&dir)?;
            for e in std::fs::read_dir(&tmp)? {
                let e = e?;
                std::fs::rename(e.path(), dir.join(e.file_name()))?;
            }
            Ok(())
        });
        let _ = std::fs::remove_dir_all(&tmp);
        if moved.is_ok() {
            copied = true;
            let _ = std::fs::remove_file(old.join("session.json"));
        }
    }
    copied
}

/// The webview's own storage: not copied, and not counted as the app's files.
const WEBVIEW_DIRS: [&str; 2] = ["EBWebView", "WebKit"];

/// Copies a folder's files and subfolders. Skips the webview's own storage, which the new
/// webview may already have open. `std::fs::copy` keeps permissions, so private files stay private.
fn copy_dir(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if WEBVIEW_DIRS.contains(&name.to_string_lossy().as_ref()) {
            continue;
        }
        let target = to.join(&name);
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// Runs once at start: the old app's data, its Claude status line file name, and its login item.
fn move_from_old_name(app: &AppHandle) {
    let copied = copy_old_folders(app);
    for (root, _) in claude_roots(app) {
        let _ = limits::migrate_hook(&root);
    }
    // The old version opened at login, and this is the first start of the new one: keep that.
    if copied && started_at_login() {
        let _ = set_autostart(app.clone(), true);
    }
}

/// Opened by the system at login, not by the user: stay in the tray.
fn started_at_login() -> bool {
    #[cfg(target_os = "macos")]
    if login_item::opened_at_login() {
        return true;
    }
    std::env::args().any(|a| a == "--hidden")
}

/// When usage was last read, or the UI last asked to read it (unix seconds).
static LAST_REFRESH: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

/// Whether the next automatic refresh is due. 0 minutes means the default; a clock set back
/// counts as due, so refreshes don't stop until it catches up.
fn refresh_due(last: i64, now: i64, minutes: u32) -> bool {
    let every = if minutes == 0 { 10 } else { minutes } as i64 * 60;
    now < last || now - last >= every
}

fn desktop_setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    move_from_old_name(app.handle());
    #[cfg(target_os = "macos")]
    login_item::migrate(app.handle());

    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Token Usage")
        .on_menu_event(|app, e| match e.id.as_ref() {
            "quit" => {
                QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
                app.exit(0);
            }
            id if id.starts_with("open") => show_window(app),
            _ => {}
        });
    if TRAY_POPOVER {
        build_popover(app)?;
        // Left click: the popover. Right click: a short menu (Open, Quit), as Windows users expect
        // from a tray icon; without it there is no way to quit on Windows.
        tray = tray
            .menu(&popover_context_menu(app)?)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|icon, e| {
                if let TrayIconEvent::Click {
                    rect,
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = e
                {
                    toggle_popover(icon.app_handle(), rect);
                }
            });
    } else {
        tray = tray
            .menu(&tray_menu(app, None)?)
            .show_menu_on_left_click(true);
    }
    if cfg!(target_os = "macos") {
        tray = tray.icon_templated(tray_glyph([0, 0, 0]));
    } else {
        tray = tray.icon(tray_glyph([255, 255, 255]));
    }
    tray.build(app)?;

    if started_at_login() {
        to_background(app.handle());
    } else {
        show_window(app.handle());
    }

    // Every 30 seconds while the app runs: check for account switches, and ask the UI for new
    // numbers when they're due. The timer is here because a hidden window's own timers get paused.
    // It uses the clock time, so a refresh missed during sleep runs right after waking up.
    let handle = app.handle().clone();
    let state = app.state::<AppState>().inner().clone();
    LAST_REFRESH.store(tokenusage_core::now(), std::sync::atomic::Ordering::Relaxed);
    std::thread::spawn(move || loop {
        track_logins(&handle, &state);
        let now = tokenusage_core::now();
        let last = LAST_REFRESH.load(std::sync::atomic::Ordering::Relaxed);
        if refresh_due(last, now, read_settings(&handle).refresh_minutes) {
            LAST_REFRESH.store(now, std::sync::atomic::Ordering::Relaxed);
            let _ = handle.emit_to("main", "refresh", ());
        }
        std::thread::sleep(Duration::from_secs(30));
    });
    Ok(())
}

pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            formats::system_formats,
            app_info,
            get_settings,
            save_settings,
            load_data,
            sign_in,
            sign_out,
            supabase_overview,
            supabase_project,
            supabase_create_project,
            supabase_wait_ready,
            supabase_add_tables,
            supabase_finish,
            delete_machine_data,
            remove_device,
            claude_limit_hooks,
            set_claude_limit_hooks,
            set_tray_summary,
            get_tray_summary,
            tray_action,
            tray_resize,
            clear_history,
            autostart,
            set_autostart,
            check_update,
            install_update
        ]);

    let builder = builder
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| desktop_setup(app))
        .on_window_event(|window, event| match (window.label(), event) {
            // The popover closes when you click anywhere else.
            ("tray", tauri::WindowEvent::Focused(false)) => hide_popover(window.app_handle()),
            ("tray", tauri::WindowEvent::CloseRequested { api, .. }) => {
                api.prevent_close();
                hide_popover(window.app_handle());
            }
            (_, tauri::WindowEvent::CloseRequested { api, .. }) => {
                api.prevent_close();
                to_background(window.app_handle());
            }
            _ => {}
        });

    builder
        .build(tauri::generate_context!())
        .expect("error while building tokenusage")
        .run(|_app, _event| {
            // Quitting any other way than from the menu bar menu keeps the app running there.
            if let tauri::RunEvent::ExitRequested { api, .. } = &_event {
                if !QUITTING.load(std::sync::atomic::Ordering::SeqCst) {
                    api.prevent_exit();
                    to_background(_app);
                }
            }
            // macOS: clicking the Dock icon reopens the window.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                show_window(_app);
            }
        });
}

#[cfg(test)]
mod refresh_tests {
    use super::refresh_due;

    #[test]
    fn due_after_the_interval() {
        assert!(!refresh_due(1000, 1000 + 599, 10));
        assert!(refresh_due(1000, 1000 + 600, 10));
        assert!(!refresh_due(1000, 1000 + 599, 0)); // unset: 10 minutes
        assert!(refresh_due(1000, 900, 10)); // clock set back
    }
}
