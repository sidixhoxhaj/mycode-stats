//! Work/personal profiles, and which account was logged in at a given time.
//!
//! Claude Code and Codex logs don't record the account. When several accounts
//! share one config folder, we tell them apart with, in order:
//!   1. a rule for the config folder,
//!   2. a rule for the project folder,
//!   3. the account that was logged in at that moment (login tracking),
//!   4. the default profile.

use crate::model::Tool;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum RuleKind {
    /// Pattern is a config folder, e.g. `~/.claude-work`.
    ConfigFolder,
    /// Pattern is a project folder, e.g. `~/work` or `*/company/*`.
    ProjectPath,
    /// Pattern is a login email, e.g. `me@company.com` or `*@company.com`.
    Account,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Rule {
    pub kind: RuleKind,
    pub pattern: String,
    pub profile: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct ProfileSettings {
    pub profiles: Vec<String>,
    pub default_profile: String,
    pub rules: Vec<Rule>,
}

impl Default for ProfileSettings {
    fn default() -> Self {
        ProfileSettings {
            profiles: vec!["Personal".into(), "Work".into()],
            default_profile: "Personal".into(),
            rules: vec![],
        }
    }
}

/// One observed login: from `ts` on, `email` was logged in to `root`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LoginEvent {
    pub ts: i64,
    pub tool: Tool,
    pub root: String,
    pub email: String,
}

pub fn norm_path(p: &str) -> String {
    let expanded = if let Some(rest) = p.trim().strip_prefix('~') {
        dirs::home_dir()
            .map(|h| {
                format!(
                    "{}/{}",
                    h.to_string_lossy(),
                    rest.trim_start_matches(['/', '\\'])
                )
            })
            .unwrap_or_else(|| p.to_string())
    } else {
        p.trim().to_string()
    };
    expanded
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

/// `*` matches any run of characters (including `/`), `?` one character.
pub fn glob(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0, 0);
    let (mut star, mut mark) = (None, 0);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ti;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn path_matches(pattern: &str, path: &str) -> bool {
    let pat = norm_path(pattern);
    let path = norm_path(path);
    if pat.is_empty() {
        return false;
    }
    if pat.contains('*') || pat.contains('?') {
        // A folder pattern also covers everything inside it.
        glob(&pat, &path) || glob(&format!("{pat}/*"), &path)
    } else {
        path == pat || path.starts_with(&format!("{pat}/"))
    }
}

fn email_matches(pattern: &str, email: &str) -> bool {
    let p = pattern.trim().to_lowercase();
    !p.is_empty() && glob(&p, &email.trim().to_lowercase())
}

pub struct Resolver<'a> {
    settings: &'a ProfileSettings,
    logins: &'a [LoginEvent],
}

impl<'a> Resolver<'a> {
    pub fn new(settings: &'a ProfileSettings, logins: &'a [LoginEvent]) -> Self {
        Resolver { settings, logins }
    }

    pub fn has_logins(&self, tool: Tool, root: &Path) -> bool {
        let r = norm_path(&root.to_string_lossy());
        self.logins
            .iter()
            .any(|e| e.tool == tool && norm_path(&e.root) == r)
    }

    /// The account logged in to `root` at `ts`, from login tracking.
    /// Before tracking started, the answer is only known if a single
    /// account has ever been seen in that folder.
    pub fn account_at(&self, tool: Tool, root: &Path, ts: i64) -> Option<String> {
        let r = norm_path(&root.to_string_lossy());
        let mut seen: Vec<&LoginEvent> = self
            .logins
            .iter()
            .filter(|e| e.tool == tool && norm_path(&e.root) == r)
            .collect();
        if seen.is_empty() {
            return None;
        }
        seen.sort_by_key(|e| e.ts);
        if let Some(e) = seen.iter().rev().find(|e| e.ts <= ts) {
            return Some(e.email.clone());
        }
        let first = &seen[0].email;
        seen.iter()
            .all(|e| &e.email == first)
            .then(|| first.clone())
    }

    /// Picks the profile for usage from config folder `root`, project `cwd`
    /// and (if known) login `account`.
    pub fn profile(&self, root: &Path, cwd: &str, account: Option<&str>) -> String {
        let root_s = root.to_string_lossy();
        let mut rules: Vec<&Rule> = self.settings.rules.iter().collect();
        rules.sort_by_key(|r| r.kind); // stable: keeps list order within a kind
        for r in rules {
            let hit = match r.kind {
                RuleKind::ConfigFolder => path_matches(&r.pattern, &root_s),
                RuleKind::ProjectPath => !cwd.is_empty() && path_matches(&r.pattern, cwd),
                RuleKind::Account => account
                    .map(|a| email_matches(&r.pattern, a))
                    .unwrap_or(false),
            };
            if hit && !r.profile.trim().is_empty() {
                return r.profile.clone();
            }
        }
        if self.settings.default_profile.trim().is_empty() {
            "Default".into()
        } else {
            self.settings.default_profile.clone()
        }
    }
}

/// Adds a login event if the folder's current account differs from the last one seen.
/// Returns true when `log` changed.
pub fn track_login(
    log: &mut Vec<LoginEvent>,
    tool: Tool,
    root: &Path,
    email: Option<String>,
    now: i64,
) -> bool {
    let Some(email) = email else { return false };
    let r = norm_path(&root.to_string_lossy());
    let last = log
        .iter()
        .filter(|e| e.tool == tool && norm_path(&e.root) == r)
        .max_by_key(|e| e.ts);
    if last.map(|e| e.email == email).unwrap_or(false) {
        return false;
    }
    log.push(LoginEvent {
        ts: now,
        tool,
        root: root.to_string_lossy().to_string(),
        email,
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn globbing() {
        assert!(glob("*@company.com", "me@company.com"));
        assert!(!glob("*@company.com", "me@personal.dev"));
        assert!(path_matches("/users/me/work", "/Users/me/work/api"));
        assert!(!path_matches("/users/me/work", "/Users/me/workshop"));
        assert!(path_matches("*/company/*", "C:\\code\\company\\payroll"));
    }

    #[test]
    fn order_and_timeline() {
        let s = ProfileSettings {
            profiles: vec!["Personal".into(), "Work".into()],
            default_profile: "Personal".into(),
            rules: vec![
                Rule {
                    kind: RuleKind::Account,
                    pattern: "*@company.com".into(),
                    profile: "Work".into(),
                },
                Rule {
                    kind: RuleKind::ProjectPath,
                    pattern: "/code/side".into(),
                    profile: "Personal".into(),
                },
            ],
        };
        let root = PathBuf::from("/home/me/.claude");
        let logins = vec![
            LoginEvent {
                ts: 100,
                tool: Tool::ClaudeCode,
                root: "/home/me/.claude".into(),
                email: "me@personal.dev".into(),
            },
            LoginEvent {
                ts: 200,
                tool: Tool::ClaudeCode,
                root: "/home/me/.claude".into(),
                email: "me@company.com".into(),
            },
        ];
        let r = Resolver::new(&s, &logins);
        assert_eq!(
            r.account_at(Tool::ClaudeCode, &root, 150).as_deref(),
            Some("me@personal.dev")
        );
        assert_eq!(
            r.account_at(Tool::ClaudeCode, &root, 250).as_deref(),
            Some("me@company.com")
        );
        assert_eq!(
            r.account_at(Tool::ClaudeCode, &root, 50),
            None,
            "two accounts seen, before tracking"
        );
        // Project rule wins over the account rule.
        assert_eq!(
            r.profile(&root, "/code/side/app", Some("me@company.com")),
            "Personal"
        );
        assert_eq!(
            r.profile(&root, "/code/api", Some("me@company.com")),
            "Work"
        );
        assert_eq!(r.profile(&root, "/code/api", None), "Personal");
    }
}
