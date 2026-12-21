//! Where a skill, command, subagent, MCP server or hook comes from (ADR 0023).
//!
//! The answer is a short label for a kind of place, never a full path: `boosq/.claude/skills`,
//! `~/.claude/skills`, `Plugin · impeccable`, `Built-in`, or `AI Connector` for anything that
//! comes with the claude.ai account (its connectors and synced plugins and skills).
//! Claude Code only; read-only; missing or odd files are skipped.

use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    Skill,
    Command,
    Agent,
    Mcp,
    Hook,
}

impl Kind {
    /// Prefix of the key in `Features::sources`, e.g. `skill:check`.
    pub fn key(self) -> &'static str {
        match self {
            Kind::Skill => "skill",
            Kind::Command => "command",
            Kind::Agent => "agent",
            Kind::Mcp => "mcp",
            Kind::Hook => "hook",
        }
    }
}

pub const AI_CONNECTOR: &str = "AI Connector";
pub const BUILT_IN: &str = "Built-in";
pub const NOT_FOUND: &str = "Not found on this device";

/// Commands and skills that come with Claude Code.
const BUILT_IN_COMMANDS: &[&str] = &[
    "add-dir",
    "agents",
    "bug",
    "clear",
    "compact",
    "config",
    "context",
    "cost",
    "doctor",
    "effort",
    "exit",
    "export",
    "fast",
    "feedback",
    "help",
    "hooks",
    "ide",
    "init",
    "install-github-app",
    "keybindings",
    "login",
    "logout",
    "loop",
    "mcp",
    "memory",
    "model",
    "output-style",
    "permissions",
    "plan",
    "plugin",
    "pr-comments",
    "privacy-settings",
    "release-notes",
    "remote-control",
    "remote-env",
    "rename",
    "resume",
    "review",
    "rewind",
    "sandbox",
    "schedule",
    "security-review",
    "simplify",
    "status",
    "statusline",
    "tasks",
    "terminal-setup",
    "theme",
    "todos",
    "upgrade",
    "usage",
    "vim",
    "code-review",
    "claude-api",
    "update-config",
    "keybindings-help",
    "fewer-permission-prompts",
    "run",
    "plugin-authoring",
    "dataviz",
    "claude-in-chrome",
    "computer-use",
    "steward",
    "ship",
    "ship-local",
    "eval-builder",
    "claude-approvals",
];

/// Subagent types that come with Claude Code.
const BUILT_IN_AGENTS: &[&str] = &[
    "general-purpose",
    "Explore",
    "Plan",
    "claude-code-guide",
    "statusline-setup",
    "output-style-setup",
    "web-fetch",
    "fork",
    "claude",
];

const INDEX_TTL: Duration = Duration::from_secs(600);

/// Plugins found under `<root>/plugins`, and the root's own config files.
#[derive(Default)]
struct RootIndex {
    /// Plugin name → label (`Plugin · name`, or `AI Connector` when synced from the account).
    plugins: HashMap<String, String>,
    /// (kind, item name) → plugin name, for items named without their plugin prefix.
    items: HashMap<(Kind, String), String>,
    /// Hook event → plugins that define it.
    hooks: HashMap<String, BTreeSet<String>>,
    /// MCP server name → plugin.
    mcp: HashMap<String, String>,
    /// `mcpServers` of the root's `.claude.json`: (label, top-level servers, servers per project path).
    config: Option<(String, Value)>,
    /// The root's `settings.json`.
    settings: Option<Value>,
    /// Skills synced from the account (`<root>/skills/synced`).
    synced_skills: BTreeSet<String>,
}

#[derive(Default)]
pub struct Origins {
    roots: HashMap<PathBuf, (Instant, RootIndex)>,
    memo: HashMap<(PathBuf, String, Kind, String), String>,
}

fn read_json(p: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()
}

/// `~/…` for a folder inside the home folder, else its last part.
fn tilde(p: &Path) -> String {
    if let Some(home) = dirs::home_dir() {
        if let Ok(rest) = p.strip_prefix(&home) {
            let parts: Vec<String> = rest
                .components()
                .map(|c| c.as_os_str().to_string_lossy().to_string())
                .collect();
            return format!("~/{}", parts.join("/"));
        }
    }
    p.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default()
}

/// A folder name like `4.5.2`, a hash or a uuid: not a plugin name.
fn looks_like_version(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_digit())
        || (name.len() >= 20
            && name
                .chars()
                .all(|c| c.is_ascii_hexdigit() || c == '-' || c == '_'))
}

/// The plugin a `skills`/`agents`/`commands`/`hooks` folder belongs to.
fn plugin_of(dir: &Path) -> Option<(String, PathBuf)> {
    let mut p = dir.parent()?;
    while let Some(name) = p.file_name().map(|n| n.to_string_lossy().to_string()) {
        if !looks_like_version(&name) {
            let from_manifest = read_json(&p.join(".claude-plugin").join("plugin.json"))
                .and_then(|v| v["name"].as_str().map(String::from));
            // Synced copies may end in `~g2`.
            let name = from_manifest.unwrap_or_else(|| name.split('~').next().unwrap_or("").into());
            return (!name.is_empty()).then(|| (name, p.to_path_buf()));
        }
        p = p.parent()?;
    }
    None
}

fn stems(dir: &Path, ext: &str) -> Vec<String> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let keep = if ext.is_empty() {
                p.is_dir()
            } else {
                p.extension().and_then(|x| x.to_str()) == Some(ext)
            };
            if !keep {
                return None;
            }
            let name = if ext.is_empty() {
                p.file_name()
            } else {
                p.file_stem()
            };
            name.map(|n| n.to_string_lossy().to_string())
        })
        .collect()
}

fn hook_events(v: &Value) -> Vec<String> {
    v["hooks"]
        .as_object()
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default()
}

fn build(root: &Path) -> RootIndex {
    let mut ix = RootIndex::default();
    let plugins = root.join("plugins");
    let synced_root = plugins.join("synced");
    let mut stack = vec![(plugins, 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let path = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if name == ".mcp.json" {
                if let (Some(v), Some((plugin, base))) = (read_json(&path), plugin_of(&path)) {
                    let servers = v["mcpServers"].as_object().or(v.as_object());
                    for s in servers.into_iter().flat_map(|o| o.keys()) {
                        ix.mcp.insert(s.clone(), plugin.clone());
                    }
                    add_plugin(&mut ix, &plugin, &base, &synced_root);
                }
                continue;
            }
            if !path.is_dir() || name.starts_with('.') || name == "node_modules" {
                continue;
            }
            let found = match name.as_str() {
                "skills" => Some((Kind::Skill, stems(&path, ""))),
                "agents" => Some((Kind::Agent, stems(&path, "md"))),
                "commands" => Some((Kind::Command, stems(&path, "md"))),
                "hooks" => {
                    if let (Some(v), Some((plugin, base))) =
                        (read_json(&path.join("hooks.json")), plugin_of(&path))
                    {
                        for ev in hook_events(&v) {
                            ix.hooks.entry(ev).or_default().insert(plugin.clone());
                        }
                        add_plugin(&mut ix, &plugin, &base, &synced_root);
                    }
                    None
                }
                _ => None,
            };
            if let Some((kind, names)) = found {
                if let Some((plugin, base)) = plugin_of(&path) {
                    for n in names {
                        ix.items.insert((kind, n), plugin.clone());
                    }
                    add_plugin(&mut ix, &plugin, &base, &synced_root);
                }
                continue;
            }
            if depth < 6 {
                stack.push((path, depth + 1));
            }
        }
    }

    // The default ~/.claude keeps its config in ~/.claude.json, others inside the folder.
    let mut configs = vec![root.join(".claude.json")];
    if let Some(home) = dirs::home_dir() {
        if root.file_name().is_some_and(|n| n == ".claude") {
            configs.push(home.join(".claude.json"));
        }
    }
    ix.config = configs
        .into_iter()
        .find_map(|c| read_json(&c).map(|v| (tilde(&c), v)));
    ix.settings = read_json(&root.join("settings.json"));
    ix.synced_skills = stems(&root.join("skills").join("synced"), "")
        .into_iter()
        .collect();
    ix
}

fn add_plugin(ix: &mut RootIndex, plugin: &str, base: &Path, synced_root: &Path) {
    let label = if base.starts_with(synced_root) {
        AI_CONNECTOR.to_string()
    } else {
        format!("Plugin · {plugin}")
    };
    ix.plugins.entry(plugin.to_string()).or_insert(label);
}

impl Origins {
    fn index(&mut self, root: &Path) -> &RootIndex {
        let stale = self
            .roots
            .get(root)
            .map_or(true, |(t, _)| t.elapsed() > INDEX_TTL);
        if stale {
            self.roots
                .insert(root.to_path_buf(), (Instant::now(), build(root)));
            self.memo.retain(|k, _| k.0 != root);
        }
        &self.roots[root].1
    }

    /// Where `name` of `kind` comes from, for a session in `cwd` of the Claude folder `root`.
    pub fn of(&mut self, root: &Path, cwd: &str, kind: Kind, name: &str) -> String {
        self.index(root);
        let key = (root.to_path_buf(), cwd.to_string(), kind, name.to_string());
        if let Some(l) = self.memo.get(&key) {
            return l.clone();
        }
        let label = self.find(root, cwd, kind, name);
        self.memo.insert(key, label.clone());
        label
    }

    fn find(&self, root: &Path, cwd: &str, kind: Kind, name: &str) -> String {
        let ix = &self.roots[root].1;
        let project = (!cwd.is_empty()).then(|| (PathBuf::from(cwd), crate::project_name(cwd)));
        let user = tilde(root);
        let plugin_label = |p: &str| {
            ix.plugins
                .get(p)
                .cloned()
                .unwrap_or_else(|| format!("Plugin · {p}"))
        };
        match kind {
            Kind::Skill | Kind::Command | Kind::Agent => {
                // `plugin:item` names its plugin; `anthropic-skills:` come with the account.
                if let Some((plugin, _)) = name.split_once(':') {
                    return if plugin == "anthropic-skills" {
                        AI_CONNECTOR.into()
                    } else {
                        plugin_label(plugin)
                    };
                }
                let places: &[(&str, bool)] = match kind {
                    Kind::Agent => &[("agents", true)],
                    _ => &[("skills", false), ("commands", true)],
                };
                for (folder, is_file) in places {
                    let item = |base: &Path| {
                        let d = base.join(folder);
                        if *is_file {
                            d.join(format!("{name}.md")).is_file()
                        } else {
                            d.join(name).is_dir()
                        }
                    };
                    if let Some((p, pname)) = &project {
                        if item(&p.join(".claude")) {
                            return format!("{pname}/.claude/{folder}");
                        }
                    }
                    if item(root) {
                        return format!("{user}/{folder}");
                    }
                }
                if kind != Kind::Agent && ix.synced_skills.contains(name) {
                    return AI_CONNECTOR.into();
                }
                let lookup = match kind {
                    Kind::Agent => vec![Kind::Agent],
                    _ => vec![Kind::Skill, Kind::Command],
                };
                if let Some(p) = lookup
                    .iter()
                    .find_map(|k| ix.items.get(&(*k, name.to_string())))
                {
                    return plugin_label(p);
                }
                let built_in = match kind {
                    Kind::Agent => BUILT_IN_AGENTS.contains(&name),
                    _ => BUILT_IN_COMMANDS.contains(&name),
                };
                if built_in { BUILT_IN } else { NOT_FOUND }.into()
            }
            Kind::Mcp => {
                if name.starts_with("claude_ai_") {
                    return AI_CONNECTOR.into();
                }
                if let Some((p, pname)) = &project {
                    let v = read_json(&p.join(".mcp.json"));
                    if v.as_ref()
                        .is_some_and(|v| v["mcpServers"].get(name).is_some())
                    {
                        return format!("{pname}/.mcp.json");
                    }
                }
                if let Some((label, cfg)) = &ix.config {
                    let in_project = cfg["projects"][cwd]["mcpServers"].get(name).is_some();
                    if in_project || cfg["mcpServers"].get(name).is_some() {
                        return label.clone();
                    }
                }
                if let Some(p) = ix.mcp.get(name) {
                    return plugin_label(p);
                }
                // `plugin_<plugin>_<server>`: the longest known plugin name wins.
                if let Some(rest) = name.strip_prefix("plugin_") {
                    let best = ix
                        .plugins
                        .keys()
                        .filter(|p| rest.starts_with(&format!("{p}_")))
                        .max_by_key(|p| p.len());
                    return match best {
                        Some(p) => plugin_label(p),
                        None => format!("Plugin · {}", rest.split('_').next().unwrap_or(rest)),
                    };
                }
                if name.starts_with("claude-") {
                    return BUILT_IN.into();
                }
                NOT_FOUND.into()
            }
            Kind::Hook => {
                let mut found: Vec<String> = Vec::new();
                if let Some((p, pname)) = &project {
                    for f in ["settings.json", "settings.local.json"] {
                        if read_json(&p.join(".claude").join(f))
                            .is_some_and(|v| hook_events(&v).iter().any(|e| e == name))
                        {
                            found.push(format!("{pname}/.claude/{f}"));
                        }
                    }
                }
                if ix
                    .settings
                    .as_ref()
                    .is_some_and(|v| hook_events(v).iter().any(|e| e == name))
                {
                    found.push(format!("{user}/settings.json"));
                }
                for p in ix.hooks.get(name).into_iter().flatten() {
                    let l = plugin_label(p);
                    if !found.contains(&l) {
                        found.push(l);
                    }
                }
                if found.is_empty() {
                    NOT_FOUND.into()
                } else {
                    found.join(", ")
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn finds_project_user_plugin_account_and_built_in_items() {
        let base = std::env::temp_dir().join(format!("tokenusage-origins-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let root = base.join(".claude-work");
        let proj = base.join("code").join("app");
        let mk = |p: PathBuf| fs::create_dir_all(p).unwrap();
        mk(proj.join(".claude").join("skills").join("check"));
        mk(proj.join(".claude").join("agents"));
        fs::write(proj.join(".claude").join("agents").join("ios-dev.md"), "x").unwrap();
        fs::write(
            proj.join(".claude").join("settings.json"),
            r#"{"hooks":{"PostToolUse":[]}}"#,
        )
        .unwrap();
        fs::write(proj.join(".mcp.json"), r#"{"mcpServers":{"xcode":{}}}"#).unwrap();
        mk(root.join("skills").join("ripwire-orient"));
        mk(root.join("skills").join("synced").join("team-skill"));
        fs::write(root.join("settings.json"), r#"{"hooks":{"Stop":[]}}"#).unwrap();
        fs::write(root.join(".claude.json"), r#"{"mcpServers":{"pihole":{}}}"#).unwrap();
        let plugin = root
            .join("plugins")
            .join("cache")
            .join("mk")
            .join("impeccable")
            .join("4.5.2");
        mk(plugin.join("skills").join("impeccable"));
        mk(plugin.join("hooks"));
        fs::write(
            plugin.join("hooks").join("hooks.json"),
            r#"{"hooks":{"Stop":[]}}"#,
        )
        .unwrap();
        let synced = root
            .join("plugins")
            .join("synced")
            .join("0f3c9a2b-1d4e-4f6a-9b8c-7d6e5f4a3b2c_x");
        mk(synced
            .join("engineering~g2")
            .join("skills")
            .join("architecture"));
        fs::write(
            synced.join("engineering~g2").join(".mcp.json"),
            r#"{"mcpServers":{"slack":{}}}"#,
        )
        .unwrap();

        let cwd = proj.to_string_lossy().to_string();
        let mut o = Origins::default();
        let mut of = |k, n: &str| o.of(&root, &cwd, k, n);
        assert_eq!(of(Kind::Skill, "check"), "app/.claude/skills");
        assert!(of(Kind::Skill, "ripwire-orient").ends_with(".claude-work/skills"));
        assert_eq!(of(Kind::Skill, "team-skill"), AI_CONNECTOR);
        assert_eq!(of(Kind::Skill, "impeccable"), "Plugin · impeccable");
        assert_eq!(of(Kind::Skill, "engineering:architecture"), AI_CONNECTOR);
        assert_eq!(of(Kind::Skill, "anthropic-skills:docs"), AI_CONNECTOR);
        assert_eq!(of(Kind::Skill, "simplify"), BUILT_IN);
        assert_eq!(of(Kind::Skill, "nowhere"), NOT_FOUND);
        assert_eq!(of(Kind::Command, "model"), BUILT_IN);
        assert_eq!(of(Kind::Agent, "ios-dev"), "app/.claude/agents");
        assert_eq!(of(Kind::Agent, "Explore"), BUILT_IN);
        assert_eq!(of(Kind::Mcp, "claude_ai_Supabase"), AI_CONNECTOR);
        assert_eq!(of(Kind::Mcp, "xcode"), "app/.mcp.json");
        assert!(of(Kind::Mcp, "pihole").ends_with(".claude.json"));
        assert_eq!(of(Kind::Mcp, "slack"), AI_CONNECTOR);
        assert_eq!(of(Kind::Mcp, "plugin_engineering_slack"), AI_CONNECTOR);
        assert_eq!(of(Kind::Mcp, "claude-in-chrome"), BUILT_IN);
        assert_eq!(of(Kind::Hook, "PostToolUse"), "app/.claude/settings.json");
        let stop = of(Kind::Hook, "Stop");
        assert!(
            stop.contains(".claude-work/settings.json") && stop.contains("Plugin · impeccable"),
            "{stop}"
        );
        let _ = fs::remove_dir_all(&base);
    }
}
