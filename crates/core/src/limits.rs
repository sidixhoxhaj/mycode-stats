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
pub const SNAPSHOT_FILE: &str = "tokenusage-limits.json";
/// The same file before the app was renamed to Token Usage (ADR 0025). Status lines set up by an
/// older version still write it until [`migrate_hook`] moves them to [`SNAPSHOT_FILE`].
pub const OLD_SNAPSHOT_FILE: &str = "mycode-stats-limits.json";

/// Readings of one window can differ by a few seconds in their reset time.
fn same_window(a: i64, b: i64) -> bool {
    (a - b).abs() < 15 * 60
}

/// Length of a window that runs its full course.
pub fn window_secs(kind: LimitKind) -> i64 {
    match kind {
        LimitKind::Session => 5 * 3600,
        LimitKind::Week => 7 * 86400,
    }
}

/// When a window started: its own start if it has one, else its end minus its length.
pub fn start_of(w: &LimitWindow) -> i64 {
    if w.started_at > 0 {
        w.started_at
    } else {
        w.resets_at - window_secs(w.kind)
    }
}

/// A newer reading this much lower than the window's peak (and at most half of it) means the
/// provider reset the usage early. Inside one window the percentage only goes up.
const RESET_DROP: f64 = 15.0;

fn is_reset(peak: f64, now: f64) -> bool {
    now <= peak - RESET_DROP && now <= peak / 2.0
}

fn same_key(a: &LimitWindow, b: &LimitWindow) -> bool {
    a.tool == b.tool && a.account == b.account && a.kind == b.kind
}

/// Ends `w` at `at`: the part before a usage reset keeps its start and its peak.
fn cut(w: &mut LimitWindow, at: i64) {
    w.started_at = start_of(w);
    w.resets_at = at;
}

/// Adds readings to `windows`, one entry per tool/account/kind/window, keeping each window's peak.
///
/// A usage reset (the provider sets use back to 0 before the window ends) splits a window in two:
/// the part before ends at the reset and keeps its peak; the part after starts there. Both the
/// "same reset time" and the "new window" kind of reset are handled, readings may come in any
/// order, and merging the same windows again changes nothing.
pub fn merge(windows: &mut Vec<LimitWindow>, new: impl IntoIterator<Item = LimitWindow>) {
    let mut new: Vec<LimitWindow> = new.into_iter().collect();
    new.sort_by_key(|n| (n.seen_at, n.started_at));
    for n in new {
        // A part must end after it starts; anything else is a broken (e.g. synced) row.
        if n.started_at > 0 && n.started_at >= n.resets_at {
            continue;
        }
        merge_one(windows, n, 0);
    }
    // Cutting can leave two copies of one part (e.g. from another device): keep one.
    let mut out: Vec<LimitWindow> = Vec::with_capacity(windows.len());
    for w in windows.drain(..) {
        match out.iter_mut().find(|o| {
            same_key(o, &w)
                && same_window(o.resets_at, w.resets_at)
                && same_window(start_of(o), start_of(&w))
        }) {
            Some(o) => {
                o.used_percent = o.used_percent.max(w.used_percent);
                o.seen_at = o.seen_at.max(w.seen_at);
            }
            None => out.push(w),
        }
    }
    *windows = out;
}

fn merge_one(windows: &mut Vec<LimitWindow>, mut n: LimitWindow, depth: u8) {
    let n_start = start_of(&n);

    // A reset that started a new window: the window still running then ends where this one starts.
    for w in windows.iter_mut() {
        if same_key(w, &n)
            && !same_window(w.resets_at, n.resets_at)
            && n_start > start_of(w) + SLACK
            && n_start < w.resets_at - SLACK
            && w.seen_at <= n_start + SLACK
        {
            cut(w, n_start);
        }
    }

    // The part of this window that is running latest, if we have it.
    let Some(i) = windows
        .iter()
        .enumerate()
        .filter(|(_, w)| same_key(w, &n) && same_window(w.resets_at, n.resets_at))
        .max_by_key(|(_, w)| start_of(w))
        .map(|(i, _)| i)
    else {
        windows.push(n);
        return;
    };
    let w_start = start_of(&windows[i]);
    // A plain reading (no start of its own) belongs to the part running when it was taken.
    let later = n.started_at > 0 && n_start > w_start + SLACK;
    let earlier = if n.started_at > 0 {
        n_start + SLACK < w_start
    } else {
        n.seen_at + SLACK < w_start
    };

    if later {
        // `n` is the part after a reset we hadn't seen yet: end the earlier part there.
        cut(&mut windows[i], n_start);
        windows.push(n);
    } else if earlier {
        // `n` holds the part before a reset we already split at `w_start`: end it there too.
        // If that changes nothing (it already ends there), keep it as it is: the clean-up pass
        // joins it with its twin. The depth cap is a second guard against looping.
        if same_window(n.resets_at, w_start) || depth >= 4 {
            windows.push(n);
            return;
        }
        cut(&mut n, w_start);
        merge_one(windows, n, depth + 1);
    } else if n.seen_at > windows[i].seen_at && is_reset(windows[i].used_percent, n.used_percent) {
        // Use fell back: the provider reset it. The reset happened by this reading.
        let at = n.seen_at;
        cut(&mut windows[i], at);
        n.started_at = at;
        windows.push(n);
    } else {
        let w = &mut windows[i];
        w.used_percent = w.used_percent.max(n.used_percent);
        if n.seen_at >= w.seen_at {
            w.seen_at = n.seen_at;
            w.resets_at = n.resets_at;
        }
    }
}

/// Readings of one window can be this far apart in time and still mean the same moment.
const SLACK: i64 = 15 * 60;

/// Reads the latest Claude Code status line input saved in `root`. The reading time is the
/// file's modification time. Returns nothing if the file is missing or half-written.
pub fn read_claude_snapshot(root: &Path) -> Vec<LimitSample> {
    // Until the status line is moved to the new name, only the old file is written.
    let path = [SNAPSHOT_FILE, OLD_SNAPSHOT_FILE]
        .iter()
        .map(|f| root.join(f))
        .find(|p| p.exists())
        .unwrap_or_else(|| root.join(SNAPSHOT_FILE));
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

/// Moves a status line set up before the rename (ADR 0025) to the new snapshot file name:
/// the old file name in the command becomes the new one, and the old file is removed.
/// Returns whether the settings were changed. Leaves an unreadable settings file alone.
pub fn migrate_hook(root: &Path) -> Result<bool, String> {
    let Ok(mut m) = read_settings(root) else {
        return Ok(false);
    };
    let Some(c) = status_command(&m).map(String::from) else {
        return Ok(false);
    };
    if !c.contains(OLD_SNAPSHOT_FILE) || c.contains(SNAPSHOT_FILE) {
        return Ok(false);
    }
    let new = c.replace(OLD_SNAPSHOT_FILE, SNAPSHOT_FILE);
    m["statusLine"]
        .as_object_mut()
        .ok_or("statusLine is not an object")?
        .insert("command".into(), Value::String(new));
    write_settings(root, m)?;
    let _ = std::fs::remove_file(root.join(OLD_SNAPSHOT_FILE));
    Ok(true)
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
    write_settings(root, m)
}

/// Writes `<root>/settings.json` safely: through a symlink, via a temp file and a rename.
fn write_settings(root: &Path, m: Map<String, Value>) -> Result<(), String> {
    let path = root.join("settings.json");
    let mut text = serde_json::to_string_pretty(&Value::Object(m)).map_err(|e| e.to_string())?;
    text.push('\n');
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    // Follow a symlinked settings.json (dotfile managers) instead of replacing the link.
    let path = std::fs::canonicalize(&path).unwrap_or(path);
    // Write a temp file and rename it, so Claude Code never reads a half-written file.
    let tmp = path.with_extension("json.tokenusage.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Tool;

    const H: i64 = 3600;
    const D: i64 = 86400;
    /// A week that runs from day 0 to day 7.
    const END: i64 = 100 * D + 7 * D;

    fn read(resets_at: i64, used: f64, seen: i64) -> LimitWindow {
        LimitWindow {
            tool: Tool::ClaudeCode,
            account: "a".into(),
            kind: LimitKind::Week,
            resets_at,
            used_percent: used,
            seen_at: seen,
            started_at: 0,
        }
    }
    fn day(d: i64) -> i64 {
        100 * D + d * D
    }
    /// (start, end, peak) of each window, oldest first.
    fn parts(ws: &[LimitWindow]) -> Vec<(i64, i64, f64)> {
        let mut v: Vec<_> = ws
            .iter()
            .map(|w| (start_of(w), w.resets_at, w.used_percent))
            .collect();
        v.sort_by_key(|p| p.0);
        v
    }

    #[test]
    fn an_ordinary_week_keeps_its_peak() {
        let mut ws = vec![];
        merge(
            &mut ws,
            [
                read(END, 10.0, day(1)),
                read(END, 40.0, day(3)),
                read(END + 30, 38.0, day(4)),
            ],
        );
        assert_eq!(parts(&ws), vec![(END + 30 - 7 * D, END + 30, 40.0)]);
    }

    #[test]
    fn a_reset_with_the_same_reset_time_splits_the_week() {
        let mut ws = vec![];
        // 85% by day 3, then the provider resets use; it climbs again to 30%.
        merge(
            &mut ws,
            [
                read(END, 85.0, day(3)),
                read(END, 2.0, day(4)),
                read(END, 30.0, day(6)),
            ],
        );
        assert_eq!(
            parts(&ws),
            vec![(END - 7 * D, day(4), 85.0), (day(4), END, 30.0)]
        );
    }

    #[test]
    fn a_reset_that_starts_a_new_week_ends_the_old_one() {
        let mut ws = vec![];
        let new_end = day(4) + 7 * D;
        merge(
            &mut ws,
            [read(END, 85.0, day(3)), read(new_end, 5.0, day(4) + H)],
        );
        assert_eq!(
            parts(&ws),
            vec![(END - 7 * D, day(4), 85.0), (day(4), new_end, 5.0)]
        );
    }

    #[test]
    fn readings_in_any_order_and_merged_again_give_the_same_parts() {
        let all = [
            read(END, 85.0, day(3)),
            read(END, 2.0, day(4)),
            read(END, 30.0, day(6)),
            read(END, 60.0, day(2)),
        ];
        let mut a = vec![];
        merge(&mut a, all.clone());
        // A batch is sorted by reading time first, so its order doesn't matter.
        let mut b = vec![];
        merge(&mut b, all.iter().rev().cloned());
        let want = vec![(END - 7 * D, day(4), 85.0), (day(4), END, 30.0)];
        assert_eq!(parts(&a), want);
        assert_eq!(parts(&b), want);
        // Saved history merged with a fresh scan of the same logs: nothing changes.
        let before = parts(&a);
        let again = a.clone();
        merge(&mut a, again);
        assert_eq!(parts(&a), before);
    }

    #[test]
    fn an_unsplit_copy_from_another_device_joins_the_part_before_the_reset() {
        let mut ws = vec![];
        merge(&mut ws, [read(END, 85.0, day(3)), read(END, 2.0, day(4))]);
        // The other device only saw the week before the reset.
        merge(&mut ws, [read(END, 90.0, day(3) + H)]);
        assert_eq!(
            parts(&ws),
            vec![(END - 7 * D, day(4), 90.0), (day(4), END, 2.0)]
        );
    }

    #[test]
    fn an_old_copy_meeting_a_tiny_part_does_not_loop() {
        // Two resets a second apart leave a part one second long; then an older copy of the
        // week arrives with its own start (from history or a synced row). This used to recurse
        // until the stack overflowed.
        let mut ws = vec![];
        let t = day(3);
        merge(
            &mut ws,
            [
                read(END, 85.0, day(2)),
                read(END, 40.0, t),
                read(END, 10.0, t + 1),
            ],
        );
        let mut old = read(END, 90.0, day(3));
        old.started_at = day(1);
        merge(&mut ws, [old]);
        assert!(!ws.is_empty() && ws.len() <= 4);
    }

    #[test]
    fn a_broken_part_is_ignored() {
        let mut ws = vec![];
        let mut bad = read(END, 50.0, day(1));
        bad.started_at = END + 1;
        merge(&mut ws, [bad]);
        assert!(ws.is_empty());
    }

    #[test]
    fn small_dips_and_the_next_week_are_not_resets() {
        let mut ws = vec![];
        merge(
            &mut ws,
            [
                read(END, 40.0, day(3)),
                read(END, 33.0, day(4)),
                read(END + 7 * D, 3.0, END + H),
            ],
        );
        assert_eq!(
            parts(&ws),
            vec![(END - 7 * D, END, 40.0), (END, END + 7 * D, 3.0)]
        );
    }
}
