//! Optional sync through your own Supabase project.
//! Only counts are sent: tokens, model, project folder name (not the full path), session id and times.
//! Prompts, replies and code never leave the machine. Row-level security limits
//! every row to the signed-in user.

use crate::model::{LimitKind, LimitWindow, MachineInfo, Record, Session, Tokens, Tool};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::time::Duration;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct SupabaseConfig {
    pub url: String,
    /// Publishable (anon) key. Safe to store: access is enforced by RLS.
    pub key: String,
}

impl SupabaseConfig {
    pub fn is_set(&self) -> bool {
        !self.url.trim().is_empty() && !self.key.trim().is_empty()
    }
    fn base(&self) -> String {
        self.url.trim().trim_end_matches('/').to_string()
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuthSession {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: i64,
    pub email: String,
    pub user_id: String,
}

/// Rows pulled from other machines plus what this machine already pushed.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct SyncCache {
    pub user_id: String,
    pub last_updated: String,
    pub records: HashMap<String, Record>,
    pub sessions: HashMap<String, Session>,
    pub machines: HashMap<String, MachineInfo>,
    pub pushed: HashMap<String, u64>,
    /// Plan limit windows from other machines. Missing in caches from before limits synced.
    #[serde(default)]
    pub limits: HashMap<String, LimitWindow>,
    /// Like `last_updated`, for the limits table.
    #[serde(default)]
    pub limits_updated: String,
    /// The project's sessions table lacks the ADR 0023 columns: sessions are pushed without
    /// them until its schema is updated.
    #[serde(default)]
    pub schema_outdated: bool,
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(30))
        .try_proxy_from_env(true)
        .build()
}

fn err(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(code, r) => {
            let body = r.into_string().unwrap_or_default();
            let msg = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| {
                    ["msg", "message", "error_description", "error"]
                        .iter()
                        .find_map(|k| v[*k].as_str().map(String::from))
                })
                .unwrap_or(body);
            format!("Supabase error {code}: {msg}")
        }
        ureq::Error::Transport(t) => format!("Network error: {t}"),
    }
}

fn now() -> i64 {
    crate::now()
}

fn parse_auth(v: Value) -> Result<AuthSession, String> {
    let s = |k: &str| v[k].as_str().map(String::from);
    Ok(AuthSession {
        access_token: s("access_token").ok_or("No access token in response")?,
        refresh_token: s("refresh_token").ok_or("No refresh token in response")?,
        expires_at: v["expires_at"]
            .as_i64()
            .unwrap_or_else(|| now() + v["expires_in"].as_i64().unwrap_or(3600)),
        email: v["user"]["email"].as_str().unwrap_or("").to_string(),
        user_id: v["user"]["id"].as_str().unwrap_or("").to_string(),
    })
}

pub fn sign_in(cfg: &SupabaseConfig, email: &str, password: &str) -> Result<AuthSession, String> {
    let r = agent()
        .post(&format!("{}/auth/v1/token?grant_type=password", cfg.base()))
        .set("apikey", cfg.key.trim())
        .send_json(json!({ "email": email.trim(), "password": password }))
        .map_err(err)?;
    parse_auth(r.into_json().map_err(|e| e.to_string())?)
}

pub fn refresh(cfg: &SupabaseConfig, s: &AuthSession) -> Result<AuthSession, String> {
    let r = agent()
        .post(&format!(
            "{}/auth/v1/token?grant_type=refresh_token",
            cfg.base()
        ))
        .set("apikey", cfg.key.trim())
        .send_json(json!({ "refresh_token": s.refresh_token }))
        .map_err(err)?;
    parse_auth(r.into_json().map_err(|e| e.to_string())?)
}

pub fn sign_out(cfg: &SupabaseConfig, s: &AuthSession) {
    let _ = agent()
        .post(&format!("{}/auth/v1/logout", cfg.base()))
        .set("apikey", cfg.key.trim())
        .set("Authorization", &format!("Bearer {}", s.access_token))
        .call();
}

/// Returns a session that is valid for at least a minute, refreshing if needed.
pub fn ensure_fresh(cfg: &SupabaseConfig, s: &AuthSession) -> Result<Option<AuthSession>, String> {
    if s.expires_at - now() > 60 {
        Ok(None)
    } else {
        refresh(cfg, s).map(Some)
    }
}

fn tool_str(t: Tool) -> &'static str {
    match t {
        Tool::ClaudeCode => "claude-code",
        Tool::Codex => "codex",
    }
}

fn tool_from(s: &str) -> Option<Tool> {
    match s {
        "claude-code" => Some(Tool::ClaudeCode),
        "codex" => Some(Tool::Codex),
        _ => None,
    }
}

fn record_key(r: &Record) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}",
        r.machine,
        tool_str(r.tool),
        r.account,
        r.profile,
        r.session_id,
        r.project,
        r.model,
        r.subagent,
        r.hour
    )
}

fn session_key(s: &Session) -> String {
    format!(
        "{}|{}|{}|{}",
        s.machine,
        tool_str(s.tool),
        s.account,
        s.session_id
    )
}

fn record_row(r: &Record) -> Value {
    json!({
        "machine": r.machine, "tool": tool_str(r.tool), "account": r.account, "profile": r.profile,
        "project": r.project, "model": r.model, "session_id": r.session_id,
        "subagent": r.subagent, "hour": r.hour,
        "input": r.tokens.input, "output": r.tokens.output,
        "cache_read": r.tokens.cache_read, "cache_write_5m": r.tokens.cache_write_5m,
        "cache_write_1h": r.tokens.cache_write_1h, "reasoning": r.tokens.reasoning,
        "requests": r.requests,
    })
}

fn session_row(s: &Session) -> Value {
    json!({
        "machine": s.machine, "tool": tool_str(s.tool), "account": s.account, "profile": s.profile,
        "session_id": s.session_id, "project": s.project,
        "started_at": s.start, "ended_at": s.end, "tool_calls": s.tool_calls,
        "git_branch": s.git_branch, "features": s.features,
    })
}

/// Columns added by migration 0003 (ADR 0023).
const NEW_SESSION_COLUMNS: [&str; 2] = ["git_branch", "features"];

/// A session row for a project whose schema predates migration 0003.
fn without_new_columns(mut row: Value) -> Value {
    if let Some(o) = row.as_object_mut() {
        for c in NEW_SESSION_COLUMNS {
            o.remove(c);
        }
    }
    row
}

/// PostgREST's answer when a row names a column the table doesn't have.
fn is_missing_column(e: &str) -> bool {
    (e.contains("PGRST204") || e.contains("column"))
        && NEW_SESSION_COLUMNS.iter().any(|c| e.contains(c))
}

/// Column added to the limits table by migration 0004 (usage resets).
const NEW_LIMIT_COLUMN: &str = "started_at";

/// A limit row for a project whose schema predates migration 0004.
fn limit_without_start(mut row: Value) -> Value {
    if let Some(o) = row.as_object_mut() {
        o.remove(NEW_LIMIT_COLUMN);
    }
    row
}

fn is_missing_limit_column(e: &str) -> bool {
    (e.contains("PGRST204") || e.contains("column")) && e.contains(NEW_LIMIT_COLUMN)
}

fn kind_str(k: LimitKind) -> &'static str {
    match k {
        LimitKind::Session => "session",
        LimitKind::Week => "week",
    }
}

fn kind_from(s: &str) -> Option<LimitKind> {
    match s {
        "session" => Some(LimitKind::Session),
        "week" => Some(LimitKind::Week),
        _ => None,
    }
}

fn limit_key(machine: &str, w: &LimitWindow) -> String {
    format!(
        "{}|{}|{}|{}|{}",
        machine,
        tool_str(w.tool),
        w.account,
        kind_str(w.kind),
        w.resets_at
    )
}

fn limit_row(machine: &str, w: &LimitWindow) -> Value {
    json!({
        "machine": machine, "tool": tool_str(w.tool), "account": w.account, "kind": kind_str(w.kind),
        "resets_at": w.resets_at, "used_percent": w.used_percent.clamp(0.0, 100.0), "seen_at": w.seen_at,
        "started_at": w.started_at,
    })
}

fn hash_of(v: &Value) -> u64 {
    let mut h = DefaultHasher::new();
    v.to_string().hash(&mut h);
    h.finish()
}

/// Table name prefix. Projects set up before the rename to Token Usage (ADR 0025) have
/// [`OLD_PREFIX`] tables until their schema is updated; after that the old names stay as views,
/// so older versions of the app on other machines keep syncing.
pub const PREFIX: &str = "tokenusage_";
pub const OLD_PREFIX: &str = "mycode_";

fn is_missing_table(e: &str) -> bool {
    e.contains("PGRST205") || e.contains("42P01") || e.contains("Could not find the table")
}

struct Api<'a> {
    cfg: &'a SupabaseConfig,
    token: &'a str,
    prefix: &'static str,
}

impl<'a> Api<'a> {
    /// Connects and finds which table names the project has (one request that asks for no rows).
    fn connect(cfg: &'a SupabaseConfig, token: &'a str) -> Result<Self, String> {
        let api = Api {
            cfg,
            token,
            prefix: PREFIX,
        };
        let url = format!(
            "{}/rest/v1/{PREFIX}machines?select=machine&limit=0",
            cfg.base()
        );
        match agent()
            .get(&url)
            .set("apikey", cfg.key.trim())
            .set("Authorization", &format!("Bearer {token}"))
            .call()
        {
            Ok(_) => Ok(api),
            Err(e) => {
                let e = err(e);
                if is_missing_table(&e) {
                    Ok(Api {
                        prefix: OLD_PREFIX,
                        ..api
                    })
                } else {
                    Err(e)
                }
            }
        }
    }

    /// The full name of one of the app's tables, e.g. `t("sessions")`.
    fn t(&self, name: &str) -> String {
        format!("{}{name}", self.prefix)
    }

    fn upsert(&self, table: &str, conflict: &str, rows: &[Value]) -> Result<(), String> {
        for chunk in rows.chunks(500) {
            agent()
                .post(&format!(
                    "{}/rest/v1/{table}?on_conflict={conflict}",
                    self.cfg.base()
                ))
                .set("apikey", self.cfg.key.trim())
                .set("Authorization", &format!("Bearer {}", self.token))
                .set("Prefer", "resolution=merge-duplicates,return=minimal")
                .send_json(Value::Array(chunk.to_vec()))
                .map_err(err)?;
        }
        Ok(())
    }

    /// Whether the sessions table has the ADR 0023 columns. Asks for no rows.
    fn has_new_session_columns(&self) -> Result<bool, String> {
        Ok(
            self.has_columns(&self.t("sessions"), &NEW_SESSION_COLUMNS.join(","))?
                && self.has_columns(&self.t("limits"), NEW_LIMIT_COLUMN)?,
        )
    }

    /// Whether `table` has these columns (comma-separated). Asks for no rows.
    fn has_columns(&self, table: &str, columns: &str) -> Result<bool, String> {
        let url = format!(
            "{}/rest/v1/{table}?select={columns}&limit=0",
            self.cfg.base()
        );
        match agent()
            .get(&url)
            .set("apikey", self.cfg.key.trim())
            .set("Authorization", &format!("Bearer {}", self.token))
            .call()
        {
            Ok(_) => Ok(true),
            Err(e) => {
                let e = err(e);
                if is_missing_column(&e) || is_missing_limit_column(&e) || e.contains("42703") {
                    Ok(false)
                } else {
                    Err(e)
                }
            }
        }
    }

    fn select_all(&self, table: &str, filter: &str) -> Result<Vec<Value>, String> {
        let mut out = Vec::new();
        let page = 1000;
        loop {
            let url = format!(
                "{}/rest/v1/{table}?select=*&{filter}&order=updated_at.asc&limit={page}&offset={}",
                self.cfg.base(),
                out.len()
            );
            let rows: Vec<Value> = agent()
                .get(&url)
                .set("apikey", self.cfg.key.trim())
                .set("Authorization", &format!("Bearer {}", self.token))
                .call()
                .map_err(err)?
                .into_json()
                .map_err(|e| e.to_string())?;
            let n = rows.len();
            out.extend(rows);
            if n < page {
                break;
            }
        }
        Ok(out)
    }
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn i(v: &Value) -> i64 {
    v.as_i64().unwrap_or(0)
}
fn u(v: &Value) -> u64 {
    v.as_u64().unwrap_or(0)
}
fn st(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

/// This machine's usage to upload. Passing `None` to `sync` only pulls.
pub struct Upload<'a> {
    pub machine: &'a str,
    pub os: &'a str,
    pub records: &'a [Record],
    pub sessions: &'a [Session],
    pub limits: &'a [LimitWindow],
}

/// Pushes this machine's changed rows (if `upload` is given), then pulls the
/// other machines' rows (all machines when there is no upload).
/// Returns the number of rows pushed.
pub fn sync(
    cfg: &SupabaseConfig,
    auth: &AuthSession,
    cache: &mut SyncCache,
    upload: Option<Upload>,
) -> Result<usize, String> {
    if cache.user_id != auth.user_id {
        *cache = SyncCache {
            user_id: auth.user_id.clone(),
            ..Default::default()
        };
    }
    let api = Api::connect(cfg, &auth.access_token)?;

    let mut pushed = 0;
    let machine = upload.as_ref().map(|u| u.machine.to_string());
    if let Some(up) = &upload {
        // This machine was removed from the project (Settings → Devices → Remove on another
        // device): its rows are gone, so push everything again, not only what changed.
        let mine = format!("machine=eq.{}", enc(up.machine));
        if !cache.pushed.is_empty() && api.select_all(&api.t("machines"), &mine)?.is_empty() {
            cache.pushed.clear();
        }
        // List the machine before its rows, so others never pull rows of an unlisted machine.
        api.upsert(
            &api.t("machines"),
            "user_id,machine",
            &[json!({ "machine": up.machine, "os": up.os, "last_sync": now() })],
        )?;
        // After the project's schema is updated, push every session again with the new columns.
        if cache.schema_outdated && api.has_new_session_columns()? {
            cache.schema_outdated = false;
            cache
                .pushed
                .retain(|k, _| !k.starts_with("s:") && !k.starts_with("l:"));
        }
        // Push only rows that changed since the last push.
        let mut changed_records = Vec::new();
        let mut new_hashes = Vec::new();
        for r in up.records {
            let row = record_row(r);
            let (k, h) = (record_key(r), hash_of(&row));
            if cache.pushed.get(&k) != Some(&h) {
                changed_records.push(row);
                new_hashes.push((k, h));
            }
        }
        let mut changed_sessions = Vec::new();
        for s in up.sessions {
            let row = session_row(s);
            let (k, h) = (format!("s:{}", session_key(s)), hash_of(&row));
            if cache.pushed.get(&k) != Some(&h) {
                changed_sessions.push(row);
                new_hashes.push((k, h));
            }
        }
        api.upsert(
            &api.t("usage_hourly"),
            "user_id,machine,tool,account,profile,session_id,project,model,subagent,hour",
            &changed_records,
        )?;
        let conflict = "user_id,machine,tool,account,session_id";
        let legacy = |rows: &[Value]| -> Vec<Value> {
            rows.iter().cloned().map(without_new_columns).collect()
        };
        if cache.schema_outdated {
            api.upsert(&api.t("sessions"), conflict, &legacy(&changed_sessions))?;
        } else if let Err(e) = api.upsert(&api.t("sessions"), conflict, &changed_sessions) {
            if !is_missing_column(&e) {
                return Err(e);
            }
            cache.schema_outdated = true;
            api.upsert(&api.t("sessions"), conflict, &legacy(&changed_sessions))?;
        }
        let mut changed_limits = Vec::new();
        for w in up.limits {
            let row = limit_row(up.machine, w);
            let (k, h) = (format!("l:{}", limit_key(up.machine, w)), hash_of(&row));
            if cache.pushed.get(&k) != Some(&h) {
                changed_limits.push(row);
                new_hashes.push((k, h));
            }
        }
        let conflict = "user_id,machine,tool,account,kind,resets_at";
        let legacy = |rows: &[Value]| -> Vec<Value> {
            rows.iter().cloned().map(limit_without_start).collect()
        };
        if cache.schema_outdated {
            api.upsert(&api.t("limits"), conflict, &legacy(&changed_limits))?;
        } else if let Err(e) = api.upsert(&api.t("limits"), conflict, &changed_limits) {
            if !is_missing_limit_column(&e) {
                return Err(e);
            }
            cache.schema_outdated = true;
            api.upsert(&api.t("limits"), conflict, &legacy(&changed_limits))?;
        }
        pushed = changed_records.len() + changed_sessions.len();
        cache.pushed.extend(new_hashes);
    }

    // Pull rows changed since the last pull (other machines only, when uploading).
    let mut parts = Vec::new();
    if let Some(m) = &machine {
        parts.push(format!("machine=neq.{}", enc(m)));
    }
    if !cache.last_updated.is_empty() {
        parts.push(format!("updated_at=gt.{}", enc(&cache.last_updated)));
    }
    if parts.is_empty() {
        parts.push("machine=not.is.null".to_string());
    }
    let filter = parts.join("&");
    let mut latest = cache.last_updated.clone();
    for row in api.select_all(&api.t("usage_hourly"), &filter)? {
        let Some(tool) = tool_from(row["tool"].as_str().unwrap_or("")) else {
            continue;
        };
        let r = Record {
            machine: st(&row["machine"]),
            tool,
            account: st(&row["account"]),
            profile: st(&row["profile"]),
            project: st(&row["project"]),
            model: st(&row["model"]),
            session_id: st(&row["session_id"]),
            subagent: row["subagent"].as_bool().unwrap_or(false),
            hour: i(&row["hour"]),
            tokens: Tokens {
                input: u(&row["input"]),
                output: u(&row["output"]),
                cache_read: u(&row["cache_read"]),
                cache_write_5m: u(&row["cache_write_5m"]),
                cache_write_1h: u(&row["cache_write_1h"]),
                reasoning: u(&row["reasoning"]),
            },
            requests: u(&row["requests"]),
            cost: 0.0,
        };
        latest = latest.max(st(&row["updated_at"]));
        cache.records.insert(record_key(&r), r);
    }
    for row in api.select_all(&api.t("sessions"), &filter)? {
        let Some(tool) = tool_from(row["tool"].as_str().unwrap_or("")) else {
            continue;
        };
        let s = Session {
            machine: st(&row["machine"]),
            tool,
            account: st(&row["account"]),
            profile: st(&row["profile"]),
            project: st(&row["project"]),
            project_path: st(&row["project_path"]),
            session_id: st(&row["session_id"]),
            name: String::new(), // titles never sync (ADR 0026)
            start: i(&row["started_at"]),
            end: i(&row["ended_at"]),
            tool_calls: serde_json::from_value(row["tool_calls"].clone()).unwrap_or_default(),
            git_branch: st(&row["git_branch"]),
            features: serde_json::from_value(row["features"].clone()).unwrap_or_default(),
        };
        latest = latest.max(st(&row["updated_at"]));
        cache.sessions.insert(session_key(&s), s);
    }
    cache.last_updated = latest;

    let mut parts = Vec::new();
    if let Some(m) = &machine {
        parts.push(format!("machine=neq.{}", enc(m)));
    }
    if !cache.limits_updated.is_empty() {
        parts.push(format!("updated_at=gt.{}", enc(&cache.limits_updated)));
    }
    if parts.is_empty() {
        parts.push("machine=not.is.null".to_string());
    }
    let mut latest = cache.limits_updated.clone();
    for row in api.select_all(&api.t("limits"), &parts.join("&"))? {
        let (Some(tool), Some(kind)) = (tool_from(&st(&row["tool"])), kind_from(&st(&row["kind"])))
        else {
            continue;
        };
        let w = LimitWindow {
            tool,
            account: st(&row["account"]),
            kind,
            resets_at: i(&row["resets_at"]),
            used_percent: row["used_percent"]
                .as_f64()
                .unwrap_or(0.0)
                .clamp(0.0, 100.0),
            seen_at: i(&row["seen_at"]),
            started_at: row["started_at"].as_i64().unwrap_or(0),
        };
        latest = latest.max(st(&row["updated_at"]));
        cache.limits.insert(limit_key(&st(&row["machine"]), &w), w);
    }
    cache.limits_updated = latest;
    let known: HashSet<String> = cache.machines.keys().cloned().collect();
    let mut listed = HashSet::new();
    for row in api.select_all(&api.t("machines"), "machine=not.is.null")? {
        let name = st(&row["machine"]);
        listed.insert(name.clone());
        cache.machines.insert(
            name.clone(),
            MachineInfo {
                local: machine.as_deref() == Some(name.as_str()),
                name,
                os: st(&row["os"]),
                last_sync: i(&row["last_sync"]),
            },
        );
    }
    drop_removed_machines(cache, &known, &listed, machine.as_deref());
    Ok(pushed)
}

/// Forgets devices that are no longer in the project (removed in Settings, from any machine),
/// with everything pulled from them. Pulls only fetch changed rows, so without this a removed
/// device would stay in every machine's cache. Only devices this cache saw listed before are
/// dropped, so rows of a device that is still being added are kept. This machine is always kept.
fn drop_removed_machines(
    cache: &mut SyncCache,
    known: &HashSet<String>,
    listed: &HashSet<String>,
    local: Option<&str>,
) {
    let gone: HashSet<&str> = known
        .iter()
        .map(String::as_str)
        .filter(|m| !listed.contains(*m) && local != Some(*m))
        .collect();
    if gone.is_empty() {
        return;
    }
    cache
        .machines
        .retain(|name, _| !gone.contains(name.as_str()));
    cache
        .records
        .retain(|_, r| !gone.contains(r.machine.as_str()));
    cache
        .sessions
        .retain(|_, s| !gone.contains(s.machine.as_str()));
    // Limit keys start with "<machine>|" (limit_key).
    cache
        .limits
        .retain(|key, _| !gone.iter().any(|m| key.starts_with(&format!("{m}|"))));
}

/// Removes every row `machine` pushed: this machine's ("Delete this machine's data") or another
/// device's (Settings → Devices → Remove). Row-level security limits it to the user's own rows.
pub fn delete_machine(
    cfg: &SupabaseConfig,
    auth: &AuthSession,
    machine: &str,
) -> Result<(), String> {
    let api = Api::connect(cfg, &auth.access_token)?;
    for table in ["usage_hourly", "sessions", "limits", "machines"] {
        let table = api.t(table);
        agent()
            .delete(&format!(
                "{}/rest/v1/{table}?machine=eq.{}",
                cfg.base(),
                enc(machine)
            ))
            .set("apikey", cfg.key.trim())
            .set("Authorization", &format!("Bearer {}", auth.access_token))
            .call()
            .map_err(err)?;
    }
    Ok(())
}

/// One shared setting as stored in the settings table.
#[derive(Clone, Debug, PartialEq)]
pub struct SharedSetting {
    pub key: String,
    pub value: Value,
    /// Unix seconds when a device last edited it.
    pub changed_at: i64,
}

/// Reads the shared settings (profiles, folders) of the signed-in user.
pub fn pull_settings(
    cfg: &SupabaseConfig,
    auth: &AuthSession,
) -> Result<Vec<SharedSetting>, String> {
    let api = Api::connect(cfg, &auth.access_token)?;
    Ok(api
        .select_all(&api.t("settings"), "key=not.is.null")?
        .into_iter()
        .map(|row| SharedSetting {
            key: st(&row["key"]),
            value: row["value"].clone(),
            changed_at: i(&row["changed_at"]),
        })
        .collect())
}

/// Saves shared settings, replacing what is stored for their keys.
pub fn push_settings(
    cfg: &SupabaseConfig,
    auth: &AuthSession,
    settings: &[SharedSetting],
) -> Result<(), String> {
    let api = Api::connect(cfg, &auth.access_token)?;
    let rows: Vec<Value> = settings
        .iter()
        .map(|s| json!({ "key": s.key, "value": s.value, "changed_at": s.changed_at }))
        .collect();
    api.upsert(&api.t("settings"), "user_id,key", &rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removed_devices_leave_the_cache() {
        let mut cache = SyncCache::default();
        for m in ["Mac", "Win Gaming PC", "Gaming Win PC"] {
            cache.machines.insert(
                m.into(),
                MachineInfo {
                    name: m.into(),
                    ..Default::default()
                },
            );
            let r = Record {
                machine: m.into(),
                tool: Tool::ClaudeCode,
                account: "me".into(),
                profile: String::new(),
                project: "app".into(),
                model: "opus".into(),
                session_id: "s".into(),
                subagent: false,
                hour: 0,
                tokens: Tokens::default(),
                requests: 1,
                cost: 0.0,
            };
            cache.records.insert(record_key(&r), r);
            let s = Session {
                machine: m.into(),
                tool: Tool::ClaudeCode,
                account: "me".into(),
                profile: String::new(),
                project: "app".into(),
                project_path: String::new(),
                session_id: "s".into(),
                name: "Secret plan".into(),
                start: 0,
                end: 0,
                tool_calls: Default::default(),
                git_branch: String::new(),
                features: Default::default(),
            };
            assert!(
                !session_row(&s).to_string().contains("Secret plan"),
                "titles never sync"
            );
            cache.sessions.insert(session_key(&s), s);
            cache.limits.insert(
                format!("{m}|claude-code|me|week|1"),
                LimitWindow {
                    tool: Tool::ClaudeCode,
                    account: "me".into(),
                    kind: LimitKind::Week,
                    resets_at: 1,
                    used_percent: 10.0,
                    seen_at: 0,
                    started_at: 0,
                },
            );
        }
        // "Gaming Win PC" was removed; "Mac" is this machine and not listed yet; "New PC" is
        // still uploading its first rows and isn't listed or known yet.
        let known: HashSet<String> = cache.machines.keys().cloned().collect();
        let r = Record {
            machine: "New PC".into(),
            tool: Tool::ClaudeCode,
            account: "me".into(),
            profile: String::new(),
            project: "app".into(),
            model: "opus".into(),
            session_id: "s".into(),
            subagent: false,
            hour: 0,
            tokens: Tokens::default(),
            requests: 1,
            cost: 0.0,
        };
        cache.records.insert(record_key(&r), r);
        let listed: HashSet<String> = ["Win Gaming PC".to_string()].into();
        drop_removed_machines(&mut cache, &known, &listed, Some("Mac"));
        let mut left: Vec<_> = cache.machines.keys().cloned().collect();
        left.sort();
        assert_eq!(left, ["Mac", "Win Gaming PC"]);
        assert!(cache.records.values().all(|r| r.machine != "Gaming Win PC"));
        assert!(cache
            .sessions
            .values()
            .all(|s| s.machine != "Gaming Win PC"));
        assert_eq!(cache.records.len(), 3);
        assert!(cache.records.values().any(|r| r.machine == "New PC"));
        assert_eq!(cache.limits.len(), 2);
        assert!(!cache.limits.keys().any(|k| k.starts_with("Gaming Win PC|")));
    }

    #[test]
    fn a_project_from_before_the_rename_is_detected() {
        assert!(is_missing_table(
            "Supabase error 404: {\"code\":\"PGRST205\",\"message\":\"Could not find the table 'public.tokenusage_machines' in the schema cache\"}"
        ));
        assert!(!is_missing_table("Supabase error 401: JWT expired"));
        assert!(!is_missing_table("Network error: timed out"));
    }

    #[test]
    fn old_schema_is_detected_and_rows_drop_the_new_columns() {
        let missing = "Supabase error 400: Could not find the 'features' column of 'mycode_sessions' in the schema cache";
        assert!(is_missing_column(missing));
        assert!(is_missing_column(
            "Supabase error 400: column mycode_sessions.git_branch does not exist"
        ));
        assert!(!is_missing_column("Supabase error 401: JWT expired"));
        assert!(!is_missing_column("Network error: timed out"));

        let row =
            json!({ "session_id": "s", "tool_calls": {}, "git_branch": "main", "features": {} });
        let old = without_new_columns(row);
        assert_eq!(old, json!({ "session_id": "s", "tool_calls": {} }));
    }
}
