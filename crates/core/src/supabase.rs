//! Optional sync through your own Supabase project.
//! Only counts are sent: tokens, model, project folder name (not the full path), session id and times.
//! Prompts, replies and code never leave the machine. Row-level security limits
//! every row to the signed-in user.

use crate::model::{LimitKind, LimitWindow, MachineInfo, Record, Session, Tokens, Tool};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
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
    chrono::Utc::now().timestamp()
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
    })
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
    })
}

fn hash_of(v: &Value) -> u64 {
    let mut h = DefaultHasher::new();
    v.to_string().hash(&mut h);
    h.finish()
}

struct Api<'a> {
    cfg: &'a SupabaseConfig,
    token: &'a str,
}

impl Api<'_> {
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

/// This machine's usage to upload. `None` for view-only devices such as the phone app.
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
    let api = Api {
        cfg,
        token: &auth.access_token,
    };

    let mut pushed = 0;
    let machine = upload.as_ref().map(|u| u.machine.to_string());
    if let Some(up) = &upload {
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
            "mycode_usage_hourly",
            "user_id,machine,tool,account,profile,session_id,project,model,subagent,hour",
            &changed_records,
        )?;
        api.upsert(
            "mycode_sessions",
            "user_id,machine,tool,account,session_id",
            &changed_sessions,
        )?;
        let mut changed_limits = Vec::new();
        for w in up.limits {
            let row = limit_row(up.machine, w);
            let (k, h) = (format!("l:{}", limit_key(up.machine, w)), hash_of(&row));
            if cache.pushed.get(&k) != Some(&h) {
                changed_limits.push(row);
                new_hashes.push((k, h));
            }
        }
        api.upsert(
            "mycode_limits",
            "user_id,machine,tool,account,kind,resets_at",
            &changed_limits,
        )?;
        api.upsert(
            "mycode_machines",
            "user_id,machine",
            &[json!({ "machine": up.machine, "os": up.os, "last_sync": now() })],
        )?;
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
    for row in api.select_all("mycode_usage_hourly", &filter)? {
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
    for row in api.select_all("mycode_sessions", &filter)? {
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
            start: i(&row["started_at"]),
            end: i(&row["ended_at"]),
            tool_calls: serde_json::from_value(row["tool_calls"].clone()).unwrap_or_default(),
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
    for row in api.select_all("mycode_limits", &parts.join("&"))? {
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
        };
        latest = latest.max(st(&row["updated_at"]));
        cache.limits.insert(limit_key(&st(&row["machine"]), &w), w);
    }
    cache.limits_updated = latest;
    for row in api.select_all("mycode_machines", "machine=not.is.null")? {
        let name = st(&row["machine"]);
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
    Ok(pushed)
}

/// Removes every row this machine pushed (used by "Delete this machine's data").
pub fn delete_machine(
    cfg: &SupabaseConfig,
    auth: &AuthSession,
    machine: &str,
) -> Result<(), String> {
    for table in [
        "mycode_usage_hourly",
        "mycode_sessions",
        "mycode_limits",
        "mycode_machines",
    ] {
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

/// One shared setting as stored in `mycode_settings`.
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
    let api = Api {
        cfg,
        token: &auth.access_token,
    };
    Ok(api
        .select_all("mycode_settings", "key=not.is.null")?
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
    let api = Api {
        cfg,
        token: &auth.access_token,
    };
    let rows: Vec<Value> = settings
        .iter()
        .map(|s| json!({ "key": s.key, "value": s.value, "changed_at": s.changed_at }))
        .collect();
    api.upsert("mycode_settings", "user_id,key", &rows)
}
