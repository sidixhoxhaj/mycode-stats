use mycode_core::limits::{self, HookState};
use mycode_core::model::{Dataset, LimitWindow, MachineInfo, SyncStatus, Tool};
use mycode_core::pricing::Pricing;
use mycode_core::profiles::{self, LoginEvent, ProfileSettings};
use mycode_core::provision;
use mycode_core::shared::{self, Step};
use mycode_core::supabase::{self, AuthSession, SharedSetting, SupabaseConfig, SyncCache};
use mycode_core::{apply_pricing, machine_name, os_name, sources, DirSetting, Resolver, Scanner};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const KEYRING_SERVICE: &str = "mycode-stats";
const KEYRING_USER: &str = "supabase-session";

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

fn write_private(path: &PathBuf, data: &str) -> Result<(), String> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn read_settings(app: &AppHandle) -> Settings {
    std::fs::read_to_string(config_dir(app).join("settings.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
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
    let now = chrono::Utc::now().timestamp();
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

// ---- login session: OS keychain first, private file as fallback ----

fn auth_file(app: &AppHandle) -> PathBuf {
    config_dir(app).join("session.json")
}

fn load_auth(app: &AppHandle) -> Option<AuthSession> {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER) {
        if let Ok(s) = entry.get_password() {
            if let Ok(a) = serde_json::from_str(&s) {
                return Some(a);
            }
        }
    }
    std::fs::read_to_string(auth_file(app))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

fn store_auth(app: &AppHandle, a: &AuthSession) {
    let json = serde_json::to_string(a).unwrap_or_default();
    let in_keychain = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .and_then(|e| e.set_password(&json))
        .is_ok();
    if in_keychain {
        let _ = std::fs::remove_file(auth_file(app));
    } else {
        let _ = write_private(&auth_file(app), &json);
    }
}

fn clear_auth(app: &AppHandle) {
    if let Ok(e) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER) {
        let _ = e.delete_credential();
    }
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
    let now = chrono::Utc::now().timestamp();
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
/// change wins. The phone app only takes them. Saves the settings file when something changed.
fn sync_shared_settings(
    app: &AppHandle,
    settings: &mut Settings,
    auth: &AuthSession,
) -> Result<(), String> {
    let remote = supabase::pull_settings(&settings.supabase, auth)?;
    let find = |k: &str| remote.iter().find(|r| r.key == k);
    let home = shared::home();
    let now = chrono::Utc::now().timestamp();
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

    if !push.is_empty() && !VIEW_ONLY {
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
            store_auth(app, &n);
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
    store_auth(&app, &a);
    Ok(a.email)
}

// ---- setting up a Supabase project with the user's access token (ADR 0016) ----
// The token comes in with each call and is never stored.

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    if VIEW_ONLY {
        return Err("Set up sync on a computer first.".into());
    }
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct SupabaseOverview {
    orgs: Vec<provision::Org>,
    projects: Vec<provision::Project>,
    regions: Vec<(String, String)>,
}

#[tauri::command]
async fn supabase_overview(token: String) -> Result<SupabaseOverview, String> {
    let o = blocking(move || provision::overview(&token)).await?;
    Ok(SupabaseOverview {
        orgs: o.orgs,
        projects: o.projects,
        regions: provision::REGIONS
            .iter()
            .map(|(c, n)| (c.to_string(), n.to_string()))
            .collect(),
    })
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
    store_auth(&app, &session);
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
    if VIEW_ONLY {
        return Err("Not available in the phone app.".into());
    }
    let s = read_settings(&app);
    let a = load_auth(&app).ok_or("Not signed in")?;
    let machine = this_machine(&s);
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let a = match supabase::ensure_fresh(&s.supabase, &a)? {
            Some(n) => {
                store_auth(&app2, &n);
                n
            }
            None => a,
        };
        supabase::delete_machine(&s.supabase, &a, &machine)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = std::fs::remove_file(cache_dir(&app).join("sync-cache.json"));
    Ok(())
}

#[tauri::command]
async fn load_data(
    app: AppHandle,
    state: State<'_, AppState>,
    sync: bool,
) -> Result<Dataset, String> {
    let state = state.inner().clone();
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
    let keep_from = chrono::Utc::now().timestamp() - 400 * 86400;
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
    if VIEW_ONLY {
        return vec![];
    }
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
    if VIEW_ONLY {
        return Err("Not available on this device".into());
    }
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

/// The phone app only views synced data: it has no logs to scan and never uploads.
const VIEW_ONLY: bool = cfg!(mobile);

#[derive(Serialize)]
struct AppInfo {
    mobile: bool,
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo { mobile: VIEW_ONLY }
}

fn collect(app: &AppHandle, state: &AppState, do_sync: bool) -> Dataset {
    let mut settings = read_settings(app);
    let mut status = SyncStatus {
        enabled: (VIEW_ONLY || settings.sync_enabled) && settings.supabase.is_set(),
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
    let machine = if VIEW_ONLY {
        String::new()
    } else {
        this_machine(&settings)
    };

    let (local, tracking_since) = if VIEW_ONLY {
        (
            mycode_core::Local {
                records: vec![],
                sessions: vec![],
                sources: vec![],
                limits: vec![],
            },
            0,
        )
    } else {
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
        (local, logins.iter().map(|e| e.ts).min().unwrap_or(0))
    };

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

    let limits = if VIEW_ONLY {
        vec![]
    } else {
        update_limit_history(app, local.limits)
    };
    let mut records = local.records;
    let mut sessions = local.sessions;
    let mut machines = Vec::new();
    if !VIEW_ONLY {
        machines.push(MachineInfo {
            name: machine.clone(),
            os: os_name(),
            last_sync: 0,
            local: true,
        });
    }
    let mut limits = limits;

    if status.enabled {
        let cache_path = cache_dir(app).join("sync-cache.json");
        let mut cache: SyncCache = std::fs::read_to_string(&cache_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        if let (true, Some(a)) = (do_sync, &auth) {
            let os = os_name();
            let upload = (!VIEW_ONLY).then(|| supabase::Upload {
                machine: &machine,
                os: &os,
                records: &records,
                sessions: &sessions,
                limits: &limits,
            });
            match supabase::sync(&settings.supabase, a, &mut cache, upload) {
                Ok(n) => {
                    status.pushed_rows = n;
                    status.last_push = chrono::Utc::now().timestamp();
                }
                Err(e) => status.error = Some(e),
            }
            let _ = write_private(
                &cache_path,
                &serde_json::to_string(&cache).unwrap_or_default(),
            );
        }
        // Show other machines from the cache (also when offline).
        if cache.user_id.is_empty() || status.signed_in_as.is_some() || status.error.is_some() {
            let other = |m: &str| VIEW_ONLY || m != machine;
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

    let (est, unk) = apply_pricing(&mut records, &pricing);
    Dataset {
        generated_at: chrono::Utc::now().timestamp(),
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
    }
}

/// Set only by Quit in the menu bar menu. Any other quit (⌘Q, Dock, app menu) keeps the app
/// running in the menu bar, so it keeps tracking account switches and plan limits.
#[cfg(desktop)]
static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Hides the window and, on macOS, the Dock icon: the app lives on in the menu bar.
#[cfg(desktop)]
fn to_background(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
}

#[cfg(desktop)]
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
#[cfg(desktop)]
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
    limits: Vec<String>,
}

/// The latest summary, for the popover to read when it opens.
#[cfg(desktop)]
static TRAY_SUMMARY: Mutex<Option<TraySummary>> = Mutex::new(None);

/// Linux trays (AppIndicator) only show native menus; macOS and Windows get the popover.
#[cfg(desktop)]
const TRAY_POPOVER: bool = cfg!(any(target_os = "macos", target_os = "windows"));
#[cfg(desktop)]
const POPOVER_WIDTH: f64 = 316.0;

#[cfg(desktop)]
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
        "MyCode Stats",
        false,
        None::<&str>,
    )?)?;
    match summary {
        None => menu.append(&info("Loading…".into())?)?,
        Some(s) => {
            menu.append(&info(format!("Today: {} tokens, all devices", s.today))?)?;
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
        "Open MyCode Stats",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "settings",
        "Settings",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "Quit MyCode Stats",
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/// Updates the menu bar with the latest numbers.
#[tauri::command]
fn set_tray_summary(app: AppHandle, summary: TraySummary) -> Result<(), String> {
    #[cfg(desktop)]
    {
        if TRAY_POPOVER {
            let _ = app.emit_to("tray", "tray-summary", &summary);
        } else if let Some(tray) = app.tray_by_id("main") {
            let menu = tray_menu(&app, Some(&summary)).map_err(|e| e.to_string())?;
            tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
        }
        *TRAY_SUMMARY.lock().unwrap() = Some(summary);
    }
    #[cfg(not(desktop))]
    let _ = (&app, &summary);
    Ok(())
}

/// The latest numbers, for the popover.
#[tauri::command]
fn get_tray_summary() -> Option<TraySummary> {
    #[cfg(desktop)]
    return TRAY_SUMMARY.lock().unwrap().clone();
    #[cfg(not(desktop))]
    None
}

/// A popover button: open the app, open Settings, or quit; or Escape (hide).
#[tauri::command]
fn tray_action(app: AppHandle, action: String) {
    #[cfg(desktop)]
    {
        hide_popover(&app);
        match action.as_str() {
            "quit" => {
                QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
                app.exit(0);
            }
            "settings" => {
                show_window(&app);
                let _ = app.emit("navigate", "settings");
            }
            "hide" => {}
            _ => show_window(&app),
        }
    }
    let _ = (&app, &action);
}

/// The popover's content height in logical pixels, so the window fits it.
#[tauri::command]
fn tray_resize(app: AppHandle, height: f64) {
    #[cfg(desktop)]
    if let Some(w) = app.get_webview_window("tray") {
        let h = height.clamp(120.0, 640.0);
        let _ = w.set_size(tauri::LogicalSize::new(POPOVER_WIDTH, h));
        if let Some(anchor) = *POPOVER_ANCHOR.lock().unwrap() {
            place_popover(&w, anchor);
        }
    }
    let _ = (&app, height);
}

/// Where the tray icon is (physical pixels: x, y, width, height), to place the popover by it.
#[cfg(desktop)]
static POPOVER_ANCHOR: Mutex<Option<(f64, f64, f64, f64)>> = Mutex::new(None);
/// When the popover last hid. A click on the icon right after it closes the popover (the click
/// takes focus away first), so it shouldn't open it again.
#[cfg(desktop)]
static POPOVER_HIDDEN: Mutex<Option<Instant>> = Mutex::new(None);

#[cfg(desktop)]
fn hide_popover(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("tray") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            *POPOVER_HIDDEN.lock().unwrap() = Some(Instant::now());
        }
    }
}

/// Centers the popover under the icon (macOS menu bar) or above it (Windows taskbar), inside the screen.
#[cfg(desktop)]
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

#[cfg(desktop)]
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
#[cfg(desktop)]
fn build_popover(app: &tauri::App) -> tauri::Result<()> {
    let mut b =
        tauri::WebviewWindowBuilder::new(app, "tray", tauri::WebviewUrl::App("index.html".into()))
            .title("MyCode Stats")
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
#[cfg(desktop)]
fn desktop_setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::tray::{MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let mut tray = TrayIconBuilder::with_id("main").tooltip("MyCode Stats");
    if TRAY_POPOVER {
        build_popover(app)?;
        tray = tray
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|icon, e| {
                if let TrayIconEvent::Click {
                    rect,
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
            .show_menu_on_left_click(true)
            .on_menu_event(|app, e| match e.id.as_ref() {
                "quit" => {
                    QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
                    app.exit(0);
                }
                "settings" => {
                    show_window(app);
                    let _ = app.emit("navigate", "settings");
                }
                id if id.starts_with("open") => show_window(app),
                _ => {}
            });
    }
    if cfg!(target_os = "macos") {
        tray = tray.icon_templated(tray_glyph([0, 0, 0]));
    } else {
        tray = tray.icon(tray_glyph([255, 255, 255]));
    }
    tray.build(app)?;

    // Started at login with --hidden: stay in the tray.
    if std::env::args().any(|a| a == "--hidden") {
        to_background(app.handle());
    } else {
        show_window(app.handle());
    }

    // Check for account switches every 30 seconds while the app runs.
    let handle = app.handle().clone();
    let state = app.state::<AppState>().inner().clone();
    std::thread::spawn(move || loop {
        track_logins(&handle, &state);
        std::thread::sleep(Duration::from_secs(30));
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            app_info,
            get_settings,
            save_settings,
            load_data,
            sign_in,
            sign_out,
            supabase_overview,
            supabase_create_project,
            supabase_wait_ready,
            supabase_add_tables,
            supabase_finish,
            delete_machine_data,
            claude_limit_hooks,
            set_claude_limit_hooks,
            set_tray_summary,
            get_tray_summary,
            tray_action,
            tray_resize
        ]);

    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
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
        .expect("error while building mycode-stats")
        .run(|_app, _event| {
            // Quitting any other way than from the menu bar menu keeps the app running there.
            #[cfg(desktop)]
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
