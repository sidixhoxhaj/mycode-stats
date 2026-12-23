pub mod history;
pub mod insights;
pub mod limits;
pub mod model;
pub mod origins;
pub mod parse;
pub mod pricing;
pub mod profiles;
pub mod provision;
pub mod shared;
pub mod sources;
pub mod supabase;
pub mod update;

use model::*;
use parse::{FileParse, LimitSample};
use pricing::{Match, Pricing};
pub use profiles::Resolver;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::SystemTime;

/// The current time as UTC unix seconds.
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

pub use sources::{DirSetting, Source};

/// Keeps parsed files between refreshes so only changed files are re-read.
#[derive(Default)]
pub struct Scanner {
    cache: HashMap<PathBuf, (u64, Option<SystemTime>, Arc<FileParse>)>,
    origins: origins::Origins,
}

pub fn machine_name() -> String {
    gethostname::gethostname()
        .to_string_lossy()
        .trim_end_matches(".local")
        .to_string()
}

pub fn os_name() -> String {
    match std::env::consts::OS {
        "macos" => "macOS".into(),
        "windows" => "Windows".into(),
        "linux" => "Linux".into(),
        o => o.into(),
    }
}

/// Folder name of a path, for Unix or Windows style paths.
pub fn project_name(cwd: &str) -> String {
    let name = cwd
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("");
    if name.is_empty() {
        "(unknown)".into()
    } else {
        name.into()
    }
}

fn hour_of(ts: i64) -> i64 {
    ts - ts.rem_euclid(3600)
}

/// Local usage for this machine. Costs are filled in later by [`apply_pricing`].
pub struct Local {
    pub records: Vec<Record>,
    pub sessions: Vec<Session>,
    pub sources: Vec<SourceInfo>,
    pub limits: Vec<LimitWindow>,
}

impl Scanner {
    fn parse(&mut self, src: &Source, path: &PathBuf) -> Arc<FileParse> {
        let meta = std::fs::metadata(path).ok();
        let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime = meta.and_then(|m| m.modified().ok());
        if let Some((l, t, p)) = self.cache.get(path) {
            if *l == len && *t == mtime {
                return p.clone();
            }
        }
        let parsed = Arc::new(parse::parse_file(src.tool, path));
        self.cache
            .insert(path.clone(), (len, mtime, parsed.clone()));
        parsed
    }

    /// Parsed files for the insights, in the same order as `scan`, from the same cache: call it
    /// right after `scan` and nothing is read twice. Steps are in memory only.
    pub fn steps(&mut self, sources: &[Source]) -> Vec<insights::LogFile> {
        let mut out = Vec::new();
        for src in sources {
            let root = src.root.to_string_lossy().to_string();
            for f in src.files() {
                let parse = self.parse(src, &f);
                if parse.steps.is_empty() {
                    continue;
                }
                out.push(insights::LogFile {
                    tool: src.tool,
                    root: root.clone(),
                    parse,
                });
            }
        }
        out
    }

    pub fn scan(&mut self, machine: &str, sources: &[Source], resolver: &Resolver) -> Local {
        type Key = (Tool, String, String, String, String, String, bool, i64);
        let mut agg: HashMap<Key, (Tokens, u64)> = HashMap::new();
        let mut sessions: HashMap<(Tool, String, String), Session> = HashMap::new();
        let mut infos = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut seen_calls: HashSet<String> = HashSet::new();
        let mut seen_marks: HashSet<String> = HashSet::new();
        let mut branches: HashMap<(Tool, String, String), BTreeMap<String, u64>> = HashMap::new();
        let mut live: HashSet<PathBuf> = HashSet::new();
        let mut limit_windows: Vec<LimitWindow> = Vec::new();

        for src in sources {
            let root_key = src.root.to_string_lossy().to_string();
            let files = src.files();
            infos.push(SourceInfo {
                tool: src.tool,
                path: root_key.clone(),
                account: src.account.clone(),
                files: files.len(),
                exists: src.root.is_dir(),
                auto_detected: src.auto_detected,
            });
            let parsed: Vec<Arc<FileParse>> = files
                .iter()
                .map(|f| {
                    live.insert(f.clone());
                    self.parse(src, f)
                })
                .collect();

            // Plan limits: from Codex logs, or from the Claude Code status line snapshot.
            let samples: Vec<LimitSample> = match src.tool {
                Tool::Codex => parsed
                    .iter()
                    .flat_map(|p| p.limits.iter().cloned())
                    .collect(),
                Tool::ClaudeCode => limits::read_claude_snapshot(&src.root),
            };
            limits::merge(
                &mut limit_windows,
                samples.into_iter().map(|s| LimitWindow {
                    tool: src.tool,
                    account: if src.manual_label {
                        src.account.clone()
                    } else {
                        resolver
                            .account_at(src.tool, &src.root, s.ts)
                            .unwrap_or_else(|| src.account.clone())
                    },
                    kind: s.kind,
                    resets_at: s.resets_at,
                    used_percent: s.used_percent,
                    seen_at: s.ts,
                    started_at: 0,
                }),
            );

            // Pass 1: session spans, so each session gets one account and profile.
            let mut spans: HashMap<String, (i64, i64, String)> = HashMap::new();
            for p in &parsed {
                for (sid, span) in &p.spans {
                    let e =
                        spans
                            .entry(sid.clone())
                            .or_insert((span.start, span.end, String::new()));
                    e.0 = e.0.min(span.start);
                    e.1 = e.1.max(span.end);
                    if e.2.is_empty() {
                        e.2 = span.cwd.clone();
                    }
                }
            }
            let mut names = match src.tool {
                Tool::Codex => parse::read_codex_names(&src.root),
                Tool::ClaudeCode => HashMap::new(),
            };
            for p in &parsed {
                for (sid, n) in &p.names {
                    names.entry(sid.clone()).or_default().update(n);
                }
            }
            let mut who: HashMap<String, (String, String)> = HashMap::new();
            for (sid, (start, end, cwd)) in &spans {
                let tracked = if src.manual_label {
                    None
                } else {
                    resolver.account_at(src.tool, &src.root, *start)
                };
                let account = if src.manual_label {
                    src.account.clone()
                } else if let Some(a) = &tracked {
                    a.clone()
                } else if resolver.has_logins(src.tool, &src.root) {
                    "unknown account".to_string()
                } else {
                    src.account.clone()
                };
                let login = if src.manual_label
                    || tracked.is_some()
                    || !resolver.has_logins(src.tool, &src.root)
                {
                    Some(account.as_str())
                } else {
                    None
                };
                let profile = resolver.profile(&src.root, cwd, login);
                sessions.insert(
                    (src.tool, root_key.clone(), sid.clone()),
                    Session {
                        machine: machine.to_string(),
                        tool: src.tool,
                        account: account.clone(),
                        profile: profile.clone(),
                        project: if cwd.is_empty() {
                            String::new()
                        } else {
                            project_name(cwd)
                        },
                        project_path: cwd.clone(),
                        session_id: sid.clone(),
                        name: names.remove(sid).unwrap_or_default().text,
                        start: *start,
                        end: *end,
                        tool_calls: Default::default(),
                        git_branch: String::new(),
                        features: Default::default(),
                    },
                );
                who.insert(sid.clone(), (account, profile));
            }

            // Pass 2: usage and tool calls.
            for p in &parsed {
                for e in &p.events {
                    if let Some(k) = &e.dedupe {
                        if !seen.insert(format!("{root_key}:{k}")) {
                            continue;
                        }
                    }
                    let (account, profile) = who.get(&e.session_id).cloned().unwrap_or_else(|| {
                        (
                            src.account.clone(),
                            resolver.profile(&src.root, &e.cwd, Some(&src.account)),
                        )
                    });
                    let key = (
                        src.tool,
                        account,
                        profile,
                        project_name(&e.cwd),
                        e.model.clone(),
                        e.session_id.clone(),
                        e.subagent,
                        hour_of(e.ts),
                    );
                    let v = agg.entry(key).or_default();
                    v.0.add(&e.tokens);
                    v.1 += 1;
                }
                for c in &p.calls {
                    if let Some(id) = &c.id {
                        if !seen_calls.insert(format!("{root_key}:{id}")) {
                            continue;
                        }
                    }
                    if let Some(s) =
                        sessions.get_mut(&(src.tool, root_key.clone(), c.session_id.clone()))
                    {
                        *s.tool_calls.entry(c.name.clone()).or_default() += 1;
                    }
                }
                for m in &p.marks {
                    if let Some(k) = &m.dedupe {
                        if !seen_marks.insert(format!("{root_key}:{:?}:{k}", m.kind)) {
                            continue;
                        }
                    }
                    let sk = (src.tool, root_key.clone(), m.session_id.clone());
                    if m.kind == parse::MarkKind::Branch {
                        *branches
                            .entry(sk)
                            .or_default()
                            .entry(m.name.clone())
                            .or_default() += m.count;
                        continue;
                    }
                    if let Some(s) = sessions.get_mut(&sk) {
                        add_mark(&mut s.features, m);
                    }
                }
            }
        }
        self.cache.retain(|k, _| live.contains(k));
        for (k, s) in sessions.iter_mut() {
            // The branch most requests ran on; ties go to the first name.
            if let Some(b) = branches.get(k) {
                let best = b.values().copied().max().unwrap_or(0);
                if let Some((name, _)) = b.iter().find(|(_, n)| **n == best) {
                    s.git_branch = name.clone();
                }
            }
            s.features.mcp = mcp_servers(&s.tool_calls);
            if k.0 == Tool::ClaudeCode {
                let root = PathBuf::from(&k.1);
                s.features.sources =
                    feature_sources(&mut self.origins, &root, &s.project_path, &s.features);
            }
        }

        let records = agg
            .into_iter()
            .map(
                |(
                    (tool, account, profile, project, model, session_id, subagent, hour),
                    (tokens, requests),
                )| Record {
                    machine: machine.to_string(),
                    tool,
                    account,
                    profile,
                    project,
                    model,
                    session_id,
                    subagent,
                    hour,
                    tokens,
                    requests,
                    cost: 0.0,
                },
            )
            .collect::<Vec<_>>();
        // Keep only sessions that used tokens.
        let used: HashSet<(Tool, &str, &str)> = records
            .iter()
            .map(|r| (r.tool, r.account.as_str(), r.session_id.as_str()))
            .collect();
        let sessions = sessions
            .into_values()
            .filter(|s| used.contains(&(s.tool, s.account.as_str(), s.session_id.as_str())))
            .collect();
        Local {
            records,
            sessions,
            sources: infos,
            limits: limit_windows,
        }
    }
}

fn add_mark(f: &mut Features, m: &parse::Mark) {
    use parse::MarkKind::*;
    let map = match m.kind {
        Skill => &mut f.skills,
        Command => &mut f.commands,
        Agent => &mut f.agents,
        Hook => &mut f.hooks,
        HookFailed => &mut f.hooks_failed,
        Effort => &mut f.effort,
        Speed => &mut f.speed,
        Branch => return,
    };
    *map.entry(m.name.clone()).or_default() += m.count;
}

/// Where each skill, command, agent, MCP server and hook of a session comes from.
fn feature_sources(
    o: &mut origins::Origins,
    root: &std::path::Path,
    cwd: &str,
    f: &Features,
) -> BTreeMap<String, String> {
    use origins::Kind;
    let mut out = BTreeMap::new();
    for (kind, map) in [
        (Kind::Skill, &f.skills),
        (Kind::Command, &f.commands),
        (Kind::Agent, &f.agents),
        (Kind::Mcp, &f.mcp),
        (Kind::Hook, &f.hooks),
    ] {
        for name in map.keys() {
            out.insert(
                format!("{}:{name}", kind.key()),
                o.of(root, cwd, kind, name),
            );
        }
    }
    out
}

/// MCP server → calls, from tool names like `mcp__<server>__<tool>`.
pub fn mcp_servers(tool_calls: &BTreeMap<String, u64>) -> BTreeMap<String, u64> {
    let mut out = BTreeMap::new();
    for (name, n) in tool_calls {
        if let Some(server) = name
            .strip_prefix("mcp__")
            .and_then(|r| r.split_once("__"))
            .map(|(s, _)| s)
            .filter(|s| parse::plain_word(s))
        {
            *out.entry(server.to_string()).or_default() += n;
        }
    }
    out
}

/// Fills in `cost` and returns (estimated, unpriced) model names.
pub fn apply_pricing(records: &mut [Record], pricing: &Pricing) -> (Vec<String>, Vec<String>) {
    let mut est = BTreeSet::new();
    let mut unk = BTreeSet::new();
    let mut memo: HashMap<String, (Option<pricing::Price>, Match)> = HashMap::new();
    for r in records.iter_mut() {
        let (price, m) = *memo
            .entry(r.model.clone())
            .or_insert_with(|| pricing.lookup(&r.model));
        match m {
            Match::Estimated => {
                est.insert(r.model.clone());
            }
            Match::Unknown => {
                unk.insert(r.model.clone());
            }
            Match::Exact => {}
        }
        r.cost = price.map(|p| p.cost(&r.tokens)).unwrap_or(0.0);
    }
    (est.into_iter().collect(), unk.into_iter().collect())
}
