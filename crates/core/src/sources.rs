//! Finds Claude Code and Codex data folders and works out which account each belongs to.

use crate::model::Tool;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct DirSetting {
    pub path: String,
    /// Optional account label; detected from the folder's login when empty.
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Source {
    pub tool: Tool,
    pub root: PathBuf,
    pub account: String,
    pub auto_detected: bool,
    /// The user named this folder's account in settings.
    pub manual_label: bool,
}

impl Source {
    /// Folders inside `root` that hold session logs.
    pub fn log_dirs(&self) -> Vec<PathBuf> {
        match self.tool {
            Tool::ClaudeCode => vec![self.root.join("projects")],
            Tool::Codex => vec![
                self.root.join("sessions"),
                self.root.join("archived_sessions"),
            ],
        }
    }

    pub fn files(&self) -> Vec<PathBuf> {
        let mut out = Vec::new();
        for dir in self.log_dirs() {
            if !dir.is_dir() {
                continue;
            }
            for e in WalkDir::new(&dir).follow_links(true).into_iter().flatten() {
                if e.file_type().is_file()
                    && e.path().extension().map(|x| x == "jsonl").unwrap_or(false)
                {
                    out.push(e.into_path());
                }
            }
        }
        out.sort();
        out
    }
}

fn expand(p: &str) -> PathBuf {
    if let Some(rest) = p.strip_prefix("~") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest.trim_start_matches(['/', '\\']));
        }
    }
    PathBuf::from(p)
}

fn read_json(p: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()
}

fn claude_email(root: &Path) -> Option<String> {
    let mut candidates = vec![root.join(".claude.json")];
    if let (Some(home), Some(name)) = (dirs::home_dir(), root.file_name()) {
        // The default ~/.claude keeps its login in ~/.claude.json.
        if name == ".claude" || root == home.join(".config").join("claude") {
            candidates.push(home.join(".claude.json"));
        }
    }
    candidates.iter().find_map(|c| {
        read_json(c)?["oauthAccount"]["emailAddress"]
            .as_str()
            .map(String::from)
    })
}

fn codex_email(root: &Path) -> Option<String> {
    let auth = read_json(&root.join("auth.json"))?;
    let jwt = auth["tokens"]["id_token"].as_str()?;
    let payload = jwt.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    let claims: Value = serde_json::from_slice(&bytes).ok()?;
    claims["email"].as_str().map(String::from)
}

fn folder_label(tool: Tool, root: &Path) -> String {
    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let base = match tool {
        Tool::ClaudeCode => "claude",
        Tool::Codex => "codex",
    };
    let trimmed = name.trim_start_matches('.');
    if trimmed == base || name.is_empty() {
        base.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Email of the account currently logged in to this config folder.
pub fn current_email(tool: Tool, root: &Path) -> Option<String> {
    match tool {
        Tool::ClaudeCode => claude_email(root),
        Tool::Codex => codex_email(root),
    }
}

pub fn account_for(tool: Tool, root: &Path) -> String {
    current_email(tool, root).unwrap_or_else(|| folder_label(tool, root))
}

fn auto_roots(tool: Tool) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Some(home) = dirs::home_dir() else {
        return out;
    };
    let (env, default, prefix, marker) = match tool {
        Tool::ClaudeCode => ("CLAUDE_CONFIG_DIR", ".claude", ".claude", "projects"),
        Tool::Codex => ("CODEX_HOME", ".codex", ".codex", "sessions"),
    };
    if let Ok(v) = std::env::var(env) {
        out.push(PathBuf::from(v));
    }
    out.push(home.join(default));
    if tool == Tool::ClaudeCode {
        out.push(home.join(".config").join("claude"));
    }
    // Extra account folders such as ~/.claude-work or ~/.codex_personal.
    if let Ok(rd) = std::fs::read_dir(&home) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.len() > prefix.len()
                && name.starts_with(prefix)
                && matches!(name.as_bytes()[prefix.len()], b'-' | b'_' | b'.')
                && e.path().join(marker).is_dir()
            {
                out.push(e.path());
            }
        }
    }
    out.into_iter()
        .filter(|p| p.join(marker).is_dir())
        .collect()
}

fn same(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

/// All sources: auto-detected ones plus folders added in settings.
pub fn discover(auto_detect: bool, claude: &[DirSetting], codex: &[DirSetting]) -> Vec<Source> {
    let mut out: Vec<Source> = Vec::new();
    let mut push = |tool: Tool, root: PathBuf, label: Option<String>, auto: bool| {
        if out.iter().any(|s| s.tool == tool && same(&s.root, &root)) {
            // A manual label overrides the detected one.
            if let Some(l) = label {
                if !l.trim().is_empty() {
                    if let Some(s) = out
                        .iter_mut()
                        .find(|s| s.tool == tool && same(&s.root, &root))
                    {
                        s.account = l;
                        s.auto_detected = false;
                        s.manual_label = true;
                    }
                }
            }
            return;
        }
        let label = label.filter(|l| !l.trim().is_empty());
        let manual_label = label.is_some();
        let account = label.unwrap_or_else(|| account_for(tool, &root));
        out.push(Source {
            tool,
            root,
            account,
            auto_detected: auto,
            manual_label,
        });
    };
    if auto_detect {
        for t in [Tool::ClaudeCode, Tool::Codex] {
            for r in auto_roots(t) {
                push(t, r, None, true);
            }
        }
    }
    for d in claude {
        push(Tool::ClaudeCode, expand(&d.path), d.label.clone(), false);
    }
    for d in codex {
        push(Tool::Codex, expand(&d.path), d.label.clone(), false);
    }
    out
}
