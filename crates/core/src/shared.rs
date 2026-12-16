//! Settings shared between devices through sync (ADR 0014): the profiles (names, default, rules)
//! and the config folders added in settings.
//!
//! Folders are shared only when they are inside the home folder, written as `~/name`, so every
//! device finds them under its own home folder (`/Users/me`, `C:\Users\me`, `/home/me`). Folders
//! elsewhere stay on the device, as full paths never leave it.

use crate::model::Tool;
use crate::profiles::{ProfileSettings, RuleKind};
use crate::sources::DirSetting;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

pub const PROFILES: &str = "profiles";
pub const FOLDERS: &str = "folders";

/// When this device last changed each shared setting, or adopted another device's change
/// (unix seconds; 0 = never).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Changed {
    pub profiles: i64,
    pub folders: i64,
}

/// A folder as shared: `~/`-relative path with `/`, plus the tool and optional account label.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SharedFolder {
    pub tool: Tool,
    pub path: String,
    #[serde(default)]
    pub label: Option<String>,
}

/// This device's home folder (empty if unknown, which shares nothing).
pub fn home() -> std::path::PathBuf {
    dirs::home_dir().unwrap_or_default()
}

/// `~/rest` for a path inside `home` (given as `~/…` or absolute), `None` for anything else.
pub fn home_relative(path: &str, home: &Path) -> Option<String> {
    let p = path.trim().replace('\\', "/");
    let rest = if let Some(r) = p.strip_prefix('~') {
        r.to_string()
    } else {
        let h = home.to_string_lossy().replace('\\', "/");
        let h = h.trim_end_matches('/');
        if h.is_empty() {
            return None;
        }
        // Windows paths are case-insensitive; compare without case there and on macOS alike.
        if p.len() <= h.len() || !p[..h.len()].eq_ignore_ascii_case(h) {
            return None;
        }
        p[h.len()..].to_string()
    };
    if !rest.starts_with('/') {
        return None;
    }
    let rest = rest.trim_end_matches('/');
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    // Plain folder names only: no `..`, `.`, empty parts (`//server`) or drive letters (`C:`),
    // which would let `~/…` point outside the home folder once joined on Windows.
    if rest.is_empty()
        || rest
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == ".." || seg.contains(':'))
    {
        return None;
    }
    Some(format!("~/{rest}"))
}

/// A profile rule pattern as shared: a folder pattern inside home becomes `~/…`, so no user name
/// leaves the device and the rule works on the others. Anything else is kept as typed.
pub fn share_pattern(pattern: &str, home: &Path) -> String {
    let p = pattern.trim();
    let h = home.to_string_lossy().replace('\\', "/");
    let h = h.trim_end_matches('/');
    let n = p.replace('\\', "/");
    if !h.is_empty()
        && n.len() > h.len()
        && n[..h.len()].eq_ignore_ascii_case(h)
        && n[h.len()..].starts_with('/')
    {
        return format!("~{}", &n[h.len()..]);
    }
    if !h.is_empty() && n.eq_ignore_ascii_case(h) {
        return "~".into();
    }
    p.to_string()
}

/// Profiles as shared: folder rules rewritten with [`share_pattern`].
pub fn shared_profiles(p: &ProfileSettings, home: &Path) -> ProfileSettings {
    let mut out = p.clone();
    for r in &mut out.rules {
        if matches!(r.kind, RuleKind::ConfigFolder | RuleKind::ProjectPath) {
            r.pattern = share_pattern(&r.pattern, home);
        }
    }
    out
}

/// The folders from settings that can be shared.
pub fn shared_folders(
    claude: &[DirSetting],
    codex: &[DirSetting],
    home: &Path,
) -> Vec<SharedFolder> {
    let mut out = Vec::new();
    for (tool, dirs) in [(Tool::ClaudeCode, claude), (Tool::Codex, codex)] {
        for d in dirs {
            if let Some(path) = home_relative(&d.path, home) {
                let f = SharedFolder {
                    tool,
                    path,
                    label: d.label.clone().filter(|l| !l.trim().is_empty()),
                };
                if !out.contains(&f) {
                    out.push(f);
                }
            }
        }
    }
    out
}

/// Replaces this device's home folders with the shared ones; folders outside home are kept.
/// An empty shared list changes nothing: removing the last added folder on one device shouldn't
/// wipe the folders of every other device.
pub fn apply_folders(
    claude: &[DirSetting],
    codex: &[DirSetting],
    shared: &[SharedFolder],
    home: &Path,
) -> (Vec<DirSetting>, Vec<DirSetting>) {
    if shared.is_empty() {
        return (claude.to_vec(), codex.to_vec());
    }
    let pick = |tool: Tool, local: &[DirSetting]| {
        let mut v: Vec<DirSetting> = local
            .iter()
            .filter(|d| home_relative(&d.path, home).is_none())
            .cloned()
            .collect();
        v.extend(
            shared
                .iter()
                .filter(|f| f.tool == tool)
                .map(|f| DirSetting {
                    path: f.path.clone(),
                    label: f.label.clone(),
                }),
        );
        v
    };
    (pick(Tool::ClaudeCode, claude), pick(Tool::Codex, codex))
}

/// Reads shared profiles, refusing ones that would leave the device without a usable default.
pub fn parse_profiles(v: &Value) -> Option<ProfileSettings> {
    let p: ProfileSettings = serde_json::from_value(v.clone()).ok()?;
    let ok = !p.profiles.is_empty()
        && p.profiles.contains(&p.default_profile)
        && p.rules.iter().all(|r| p.profiles.contains(&r.profile));
    ok.then_some(p)
}

pub fn parse_folders(v: &Value) -> Option<Vec<SharedFolder>> {
    let list: Vec<SharedFolder> = serde_json::from_value(v.clone()).ok()?;
    // Only accept `~/` paths, and keep the cleaned form: a full path from another device means
    // nothing here.
    Some(
        list.into_iter()
            .filter_map(|f| {
                let path = f
                    .path
                    .trim()
                    .starts_with('~')
                    .then(|| home_relative(&f.path, Path::new("")))??;
                Some(SharedFolder { path, ..f })
            })
            .collect(),
    )
}

/// What to do with one shared setting, given this device's and the stored change times.
#[derive(Debug, PartialEq)]
pub enum Step {
    /// Take the stored value.
    Adopt,
    /// Upload this device's value.
    Push,
    Nothing,
}

/// A stored change more than a day in the future is wrong (bad clock or bad data): ignore it, or it
/// would win over every edit made here.
pub const MAX_SKEW: i64 = 86400;

pub fn step(local_changed: i64, remote_changed: Option<i64>, now: i64) -> Step {
    match remote_changed {
        None => Step::Push,
        Some(r) if r > now + MAX_SKEW => Step::Push,
        Some(r) if r > local_changed => Step::Adopt,
        Some(r) if local_changed > r => Step::Push,
        _ => Step::Nothing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::{Rule, RuleKind};
    use std::path::PathBuf;

    fn dir(p: &str) -> DirSetting {
        DirSetting {
            path: p.into(),
            label: None,
        }
    }

    #[test]
    fn home_relative_paths() {
        let mac = PathBuf::from("/Users/me");
        assert_eq!(
            home_relative("~/.claude-work", &mac).as_deref(),
            Some("~/.claude-work")
        );
        assert_eq!(
            home_relative("/Users/me/.codex-2/", &mac).as_deref(),
            Some("~/.codex-2")
        );
        assert_eq!(home_relative("/Users/meg/.claude", &mac), None);
        assert_eq!(home_relative("/Volumes/x/.claude", &mac), None);
        assert_eq!(home_relative("~/../other", &mac), None);
        assert_eq!(home_relative("~", &mac), None);
        assert_eq!(home_relative("~/C:/Windows", &mac), None);
        assert_eq!(home_relative(r"~/C:\Windows", &mac), None);
        assert_eq!(home_relative(r"~/\\server\share", &mac), None);
        assert_eq!(home_relative("~/a/./b", &mac), None);
        let win = PathBuf::from(r"C:\Users\Me");
        assert_eq!(
            home_relative(r"c:\users\me\.claude-client", &win).as_deref(),
            Some("~/.claude-client")
        );
        assert_eq!(home_relative(r"D:\claude", &win), None);
    }

    #[test]
    fn folders_round_trip_between_systems() {
        let mac = PathBuf::from("/Users/me");
        let shared = shared_folders(
            &[dir("/Users/me/.claude-work"), dir("/opt/claude")],
            &[dir("~/.codex-client")],
            &mac,
        );
        assert_eq!(shared.len(), 2);
        let win = PathBuf::from(r"C:\Users\me");
        let (claude, codex) = apply_folders(
            &[dir(r"C:\Users\me\.claude-old"), dir(r"D:\claude")],
            &[],
            &shared,
            &win,
        );
        assert_eq!(
            claude.iter().map(|d| d.path.as_str()).collect::<Vec<_>>(),
            [r"D:\claude", "~/.claude-work"]
        );
        assert_eq!(
            codex.iter().map(|d| d.path.as_str()).collect::<Vec<_>>(),
            ["~/.codex-client"]
        );
    }

    #[test]
    fn empty_shared_list_keeps_local_folders() {
        let home = PathBuf::from("/Users/me");
        let (claude, codex) =
            apply_folders(&[dir("~/.claude-work")], &[dir("~/.codex-2")], &[], &home);
        assert_eq!(claude, [dir("~/.claude-work")]);
        assert_eq!(codex, [dir("~/.codex-2")]);
    }

    #[test]
    fn rejects_bad_shared_values() {
        let v = serde_json::json!([
            { "tool": "codex", "path": "/Users/me/.codex" },
            { "tool": "codex", "path": "~/.codex-2/" },
            { "tool": "codex", "path": "~/C:\\Windows" }
        ]);
        let f = parse_folders(&v).unwrap();
        assert_eq!(
            f.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            ["~/.codex-2"]
        );
        let bad = ProfileSettings {
            profiles: vec!["Work".into()],
            default_profile: "Personal".into(),
            rules: vec![],
        };
        assert!(parse_profiles(&serde_json::to_value(bad).unwrap()).is_none());
        let good = ProfileSettings {
            profiles: vec!["Work".into(), "Personal".into()],
            default_profile: "Personal".into(),
            rules: vec![Rule {
                kind: RuleKind::Account,
                pattern: "*@work.example".into(),
                profile: "Work".into(),
            }],
        };
        assert_eq!(
            parse_profiles(&serde_json::to_value(&good).unwrap()),
            Some(good)
        );
        assert!(parse_profiles(&serde_json::json!("nope")).is_none());
    }

    #[test]
    fn folder_rules_lose_the_home_folder() {
        let win = PathBuf::from(r"C:\Users\me");
        assert_eq!(share_pattern(r"C:\Users\Me\work", &win), "~/work");
        assert_eq!(share_pattern("*/company/*", &win), "*/company/*");
        assert_eq!(
            share_pattern("/Users/me/work", &PathBuf::from("/Users/me")),
            "~/work"
        );
        assert_eq!(
            share_pattern("/Users/meg/work", &PathBuf::from("/Users/me")),
            "/Users/meg/work"
        );
    }

    #[test]
    fn newest_change_wins() {
        assert_eq!(step(0, None, 100), Step::Push);
        assert_eq!(step(0, Some(10), 100), Step::Adopt);
        assert_eq!(step(20, Some(10), 100), Step::Push);
        assert_eq!(step(10, Some(10), 100), Step::Nothing);
        assert_eq!(step(10, Some(100 + MAX_SKEW + 1), 100), Step::Push);
    }
}
