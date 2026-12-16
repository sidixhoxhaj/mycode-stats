//! Plan usage limits: the 5-hour session limit and the weekly limit.
//!
//! - **Codex** writes them into its session logs (`rate_limits` on `token_count` events), so the
//!   whole history is available. See `parse::parse_codex`.
//! - **Claude Code** does not log them. It passes them to the status line command instead. When the
//!   user turns this on, the status line also saves its input to [`SNAPSHOT_FILE`] in the config
//!   folder, and we read `rate_limits` from it. History builds up from then on (the app keeps it).
//!
//! Only percentages and reset times are read. Nothing here leaves the machine.

use crate::model::{LimitKind, LimitWindow};
use crate::parse::LimitSample;
use serde_json::{Map, Value};
use std::path::Path;

/// Written by the Claude Code status line, inside the Claude config folder.
pub const SNAPSHOT_FILE: &str = "mycode-stats-limits.json";

/// Readings of one window can differ by a few seconds in their reset time.
fn same_window(a: i64, b: i64) -> bool {
    (a - b).abs() < 15 * 60
}

/// Adds readings to `windows`, one entry per tool/account/kind/reset time, keeping the peak.
pub fn merge(windows: &mut Vec<LimitWindow>, new: impl IntoIterator<Item = LimitWindow>) {
    for n in new {
        let found = windows.iter_mut().find(|w| {
            w.tool == n.tool
                && w.account == n.account
                && w.kind == n.kind
                && same_window(w.resets_at, n.resets_at)
        });
        match found {
            Some(w) => {
                w.used_percent = w.used_percent.max(n.used_percent);
                if n.seen_at >= w.seen_at {
                    w.seen_at = n.seen_at;
                    w.resets_at = n.resets_at;
                }
            }
            None => windows.push(n),
        }
    }
}

/// Reads the latest Claude Code status line input saved in `root`. The reading time is the
/// file's modification time. Returns nothing if the file is missing or half-written.
pub fn read_claude_snapshot(root: &Path) -> Vec<LimitSample> {
    let path = root.join(SNAPSHOT_FILE);
    let Some(ts) = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
    else {
        return vec![];
    };
    let Some(v) = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
    else {
        return vec![];
    };
    let mut out = Vec::new();
    for (key, kind) in [
        ("five_hour", LimitKind::Session),
        ("seven_day", LimitKind::Week),
    ] {
        let w = &v["rate_limits"][key];
        let (Some(used), Some(resets_at)) =
            (w["used_percentage"].as_f64(), w["resets_at"].as_i64())
        else {
            continue;
        };
        out.push(LimitSample {
            ts,
            kind,
            used_percent: used.clamp(0.0, 100.0),
            resets_at,
        });
    }
    out
}

// ---- Claude Code status line hook ----

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum HookState {
    Off,
    On,
    /// Settings file exists but can't be read as JSON: we don't touch it.
    Unreadable,
}

fn quote(path: &Path) -> String {
    // Claude Code runs the command in a POSIX shell (Git Bash on Windows): forward slashes work.
    let p = path.to_string_lossy().replace('\\', "/");
    format!("'{}'", p.replace('\'', r"'\''"))
}

fn commands(root: &Path) -> (String, String) {
    let snap = quote(&root.join(SNAPSHOT_FILE));
    (format!("cat > {snap}"), format!("tee {snap} | ("))
}

fn read_settings(root: &Path) -> Result<Map<String, Value>, ()> {
    match std::fs::read_to_string(root.join("settings.json")) {
        Err(_) => Ok(Map::new()),
        Ok(s) if s.trim().is_empty() => Ok(Map::new()),
        Ok(s) => match serde_json::from_str::<Value>(&s) {
            Ok(Value::Object(m)) => Ok(m),
            _ => Err(()),
        },
    }
}

fn status_command(m: &Map<String, Value>) -> Option<&str> {
    m.get("statusLine")?.get("command")?.as_str()
}

pub fn hook_state(root: &Path) -> HookState {
    match read_settings(root) {
        Err(()) => HookState::Unreadable,
        Ok(m) => match status_command(&m) {
            Some(c) if c.contains(SNAPSHOT_FILE) => HookState::On,
            _ => HookState::Off,
        },
    }
}

/// Turns the hook on or off in `<root>/settings.json`. An existing status line keeps working:
/// its command is wrapped as `tee <snapshot> | (<command>)` and unwrapped again when turned off.
pub fn set_hook(root: &Path, on: bool) -> Result<(), String> {
    let path = root.join("settings.json");
    let mut m = read_settings(root)
        .map_err(|_| format!("{} is not valid JSON. Fix it first.", path.display()))?;
    let (save_only, wrap) = commands(root);
    let current = status_command(&m).map(String::from);
    let installed = current
        .as_deref()
        .is_some_and(|c| c.contains(SNAPSHOT_FILE));
    if on == installed {
        return Ok(());
    }
    if on {
        match current {
            Some(c) => {
                let sl = m["statusLine"]
                    .as_object_mut()
                    .ok_or("statusLine is not an object")?;
                sl.insert("command".into(), Value::String(format!("{wrap}{c})")));
            }
            None => {
                let mut sl = Map::new();
                sl.insert("type".into(), "command".into());
                sl.insert("command".into(), Value::String(save_only));
                m.insert("statusLine".into(), Value::Object(sl));
            }
        }
    } else {
        let c = current.unwrap_or_default();
        if c == save_only {
            m.remove("statusLine");
        } else if let Some(inner) = c.strip_prefix(&wrap).and_then(|r| r.strip_suffix(')')) {
            let sl = m["statusLine"]
                .as_object_mut()
                .ok_or("statusLine is not an object")?;
            sl.insert("command".into(), Value::String(inner.to_string()));
        } else {
            return Err(format!(
                "The status line in {} was changed by hand. Remove {SNAPSHOT_FILE} from it there.",
                path.display()
            ));
        }
        let _ = std::fs::remove_file(root.join(SNAPSHOT_FILE));
    }
    let mut text = serde_json::to_string_pretty(&Value::Object(m)).map_err(|e| e.to_string())?;
    text.push('\n');
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    // Follow a symlinked settings.json (dotfile managers) instead of replacing the link.
    let path = std::fs::canonicalize(&path).unwrap_or(path);
    // Write a temp file and rename it, so Claude Code never reads a half-written file.
    let tmp = path.with_extension("json.mycode-stats.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}
