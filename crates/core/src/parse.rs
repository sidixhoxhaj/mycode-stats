//! Parsers for Claude Code and Codex JSONL session logs.

use crate::model::{LimitKind, Tokens, Tool};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

#[derive(Clone, Debug)]
pub struct Event {
    pub ts: i64,
    pub session_id: String,
    pub cwd: String,
    pub model: String,
    pub subagent: bool,
    pub tokens: Tokens,
    /// Key used to drop duplicates (Claude Code repeats usage per content block
    /// and copies history into new files on resume).
    pub dedupe: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Call {
    pub session_id: String,
    pub name: String,
    pub id: Option<String>,
}

/// One use of a feature in a session (ADR 0023). `name` is a plain name, never text from the log.
#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub session_id: String,
    pub kind: MarkKind,
    pub name: String,
    pub count: u64,
    /// Same key twice (resumed copies, a reply split over lines) counts once.
    pub dedupe: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MarkKind {
    Skill,
    Command,
    Agent,
    Hook,
    HookFailed,
    Effort,
    Speed,
    /// Git branch of one request; the session keeps the branch with most requests.
    Branch,
}

#[derive(Clone, Debug)]
pub struct Span {
    pub start: i64,
    pub end: i64,
    pub cwd: String,
}

/// One reading of a plan usage limit.
#[derive(Clone, Debug, PartialEq)]
pub struct LimitSample {
    pub ts: i64,
    pub kind: LimitKind,
    /// 0–100.
    pub used_percent: f64,
    /// Unix seconds when the window resets.
    pub resets_at: i64,
}

/// One thing that happened in a log, in file order, for the insights (docs/INSIGHTS.md).
/// In memory only: never saved, synced or logged.
#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub ts: i64,
    /// None = main session. Some(id) = subagent.
    pub agent: Option<String>,
    pub kind: StepKind,
}

#[derive(Clone, Debug, PartialEq)]
pub enum StepKind {
    /// One API request. `key` is the same dedupe key `Event` uses.
    Request {
        key: String,
        model: String,
        tokens: Tokens,
    },
    Read {
        id: String,
        path: String,
        range: Option<(u64, u64)>,
    },
    Edit {
        id: String,
        path: String,
        lines: u32,
    },
    /// `label` is the program and first argument, e.g. "npm test". `hash` is the whole command.
    Command {
        id: String,
        label: String,
        hash: u64,
    },
    AgentStart {
        id: String,
        agent_type: String,
    },
    OtherTool {
        id: String,
        name: String,
    },
    /// `error` is a hash of the normalized error text, only when the tool failed.
    Result {
        id: String,
        chars: u64,
        error: Option<u64>,
    },
    Prompt {
        hash: u64,
        words: u32,
    },
    Compact,
}

/// Steps older than this are dropped while parsing, so memory stays small.
pub const STEP_DAYS: i64 = 31;

#[derive(Clone, Debug, Default)]
pub struct FileParse {
    pub events: Vec<Event>,
    pub calls: Vec<Call>,
    pub marks: Vec<Mark>,
    pub spans: HashMap<String, Span>,
    pub limits: Vec<LimitSample>,
    /// Ordered steps from the last [`STEP_DAYS`] days. In memory only.
    pub steps: Vec<Step>,
    /// First session id and working folder seen in the file.
    pub session: String,
    pub cwd: String,
    /// Subagent id → agent type, from `agent-<id>.meta.json` sidecars.
    pub agent_types: HashMap<String, String>,
    /// Session id → its title. In memory only (ADR 0026).
    pub names: HashMap<String, SessionName>,
}

/// A session's title. One the user typed wins over one the tool made up; else the latest wins.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SessionName {
    pub typed: bool,
    pub text: String,
}

impl SessionName {
    pub fn update(&mut self, new: &SessionName) {
        if !new.text.is_empty() && (new.typed || !self.typed) {
            *self = new.clone();
        }
    }
}

/// A title on one line, cut to a sane length.
fn clean_name(s: &str) -> String {
    let one: Vec<&str> = s.split_whitespace().collect();
    one.join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect()
}

/// Codex keeps thread titles in `session_index.jsonl` in its folder; a rename adds a line.
pub fn read_codex_names(root: &Path) -> HashMap<String, SessionName> {
    let mut out = HashMap::new();
    for v in lines(&root.join("session_index.jsonl")) {
        if let (Some(id), Some(name)) = (v["id"].as_str(), v["thread_name"].as_str()) {
            let text = clean_name(name);
            if !text.is_empty() {
                out.insert(id.to_string(), SessionName { typed: false, text });
            }
        }
    }
    out
}

impl FileParse {
    fn touch(&mut self, session: &str, ts: i64, cwd: &str) {
        if self.session.is_empty() {
            self.session = session.to_string();
        }
        if self.cwd.is_empty() && !cwd.is_empty() {
            self.cwd = cwd.to_string();
        }
        let s = self.spans.entry(session.to_string()).or_insert(Span {
            start: ts,
            end: ts,
            cwd: String::new(),
        });
        s.start = s.start.min(ts);
        s.end = s.end.max(ts);
        if s.cwd.is_empty() && !cwd.is_empty() {
            s.cwd = cwd.to_string();
        }
    }
}

fn parse_ts(v: &Value) -> Option<i64> {
    let s = v.as_str()?;
    // RFC 3339 with an offset (`Z` or `+02:00`); a time without one is skipped.
    s.parse::<jiff::Timestamp>().ok().map(|t| t.as_second())
}

fn u(v: &Value) -> u64 {
    v.as_u64().unwrap_or(0)
}

fn lines(path: &Path) -> impl Iterator<Item = Value> {
    let reader = File::open(path).ok().map(BufReader::new);
    reader
        .into_iter()
        .flat_map(|r| r.lines())
        .map_while(Result::ok)
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str::<Value>(&l).ok())
}

pub fn parse_file(tool: Tool, path: &Path) -> FileParse {
    match tool {
        Tool::ClaudeCode => parse_claude(path),
        Tool::Codex => parse_codex(path),
    }
}

// ---------- helpers for steps: keep hashes, sizes and names, never text ----------

/// FNV-1a, 64 bit. Stable between runs; hashes never leave memory.
pub fn hash_str(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

/// Lowercase, digits and hex runs as `#`, first 300 characters, then hashed.
pub fn error_hash(text: &str) -> u64 {
    let lower = text.to_lowercase();
    let mut out = String::new();
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut String| {
        if word.is_empty() {
            return;
        }
        let hexish = word.chars().all(|c| c.is_ascii_hexdigit())
            && (word.len() >= 8 || word.chars().any(|c| c.is_ascii_digit()));
        if hexish {
            out.push('#');
        } else {
            out.extend(
                word.chars()
                    .map(|c| if c.is_ascii_digit() { '#' } else { c }),
            );
        }
        word.clear();
    };
    for c in lower.chars() {
        if c.is_alphanumeric() {
            word.push(c);
        } else {
            flush(&mut word, &mut out);
            out.push(c);
        }
        if out.chars().count() >= 300 {
            break;
        }
    }
    flush(&mut word, &mut out);
    let cut: String = out.chars().take(300).collect();
    hash_str(&cut)
}

/// Lowercase, spaces collapsed, digits as `#`. Returns (hash, words).
pub fn prompt_hash(text: &str) -> (u64, u32) {
    let norm: Vec<String> = text
        .split_whitespace()
        .map(|w| {
            w.to_lowercase()
                .chars()
                .map(|c| if c.is_ascii_digit() { '#' } else { c })
                .collect()
        })
        .collect();
    (hash_str(&norm.join(" ")), norm.len() as u32)
}

pub(crate) fn plain_word(w: &str) -> bool {
    !w.is_empty()
        && w.len() <= 40
        && w.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

/// A git branch name as git allows it, without spaces or control characters.
/// Rejects what git rejects too (a leading `/`, `..`, a trailing `/` or `.lock`), so a value that
/// looks like a path is never kept.
fn branch_name(v: &Value) -> Option<&str> {
    v.as_str().filter(|b| {
        !b.is_empty()
            && b.len() <= 100
            && !b.starts_with('/')
            && !b.ends_with('/')
            && !b.ends_with(".lock")
            && !b.contains("..")
            && b.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | '+'))
    })
}

/// The name in a command line, `<command-name>/name</command-name>`, and whether it had the slash.
/// Only a line that starts with a `<command-…>` tag counts, so a tag pasted into a prompt doesn't.
fn command_name(content: &Value) -> Option<(String, bool)> {
    let text = match content {
        Value::String(s) => s.as_str(),
        Value::Array(a) => {
            a.iter().find(|b| b["type"].as_str() == Some("text"))?["text"].as_str()?
        }
        _ => return None,
    };
    if !text.trim_start().starts_with("<command-") {
        return None;
    }
    let rest = &text[text.find("<command-name>")? + "<command-name>".len()..];
    let raw = rest[..rest.find("</command-name>")?].trim();
    let name = raw.strip_prefix('/').unwrap_or(raw);
    plain_word(name).then(|| (name.to_string(), raw.starts_with('/')))
}

/// "npm test" from `cd app && FOO=1 npm test -- --watch`. Leading `KEY=value` parts and `cd … &&`
/// are dropped, a program path becomes its file name, and only plain words are kept (two at most),
/// so the label can't carry secrets or paths.
pub fn command_label(cmd: &str) -> String {
    let mut rest = cmd.trim();
    while let Some((head, tail)) = rest.split_once("&&") {
        if head.trim_start().starts_with("cd ") || head.trim() == "cd" {
            rest = tail.trim();
        } else {
            break;
        }
    }
    let mut words = rest
        .split_whitespace()
        .skip_while(|w| w.contains('=') && !w.starts_with('-'));
    let Some(first) = words.next() else {
        return "command".into();
    };
    let prog = first
        .trim_matches(['"', '\''])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("");
    if !plain_word(prog) {
        return "command".into();
    }
    // The second word only when it looks like a subcommand (`test`, `run`, `build-all`): lowercase
    // letters, `-` and `_`, no digits, dots or colons, so a password, token or host can't pass.
    match words.next() {
        Some(w) if subcommand(w) => format!("{prog} {w}"),
        _ => prog.to_string(),
    }
}

fn subcommand(w: &str) -> bool {
    (2..=20).contains(&w.len())
        && w.starts_with(|c: char| c.is_ascii_lowercase())
        && w.chars()
            .all(|c| c.is_ascii_lowercase() || c == '-' || c == '_')
}

fn count_lines(v: &Value) -> u32 {
    v.as_str()
        .map(|s| s.lines().count().max(1) as u32)
        .unwrap_or(0)
}

/// Text length of a `tool_result` content: a string or an array of blocks.
fn result_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a
            .iter()
            .filter_map(|b| b["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// A user's own typed prompt, not a command, tool output or reminder.
fn prompt_text(content: &Value) -> Option<String> {
    let text = match content {
        Value::String(s) => s.clone(),
        Value::Array(a) => {
            if a.iter().any(|b| b["type"].as_str() == Some("tool_result")) {
                return None;
            }
            a.iter()
                .filter(|b| b["type"].as_str() == Some("text"))
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        }
        _ => return None,
    };
    let t = text.trim_start();
    // `<command-name>`, `<local-command-stdout>`, `<system-reminder>` and the like.
    if t.is_empty() || t.starts_with('<') || t.starts_with("Caveat:") {
        return None;
    }
    Some(text)
}

fn claude_tool_step(block: &Value) -> Option<StepKind> {
    let id = block["id"].as_str().unwrap_or("").to_string();
    let name = block["name"].as_str()?;
    let input = &block["input"];
    let path = || input["file_path"].as_str().map(String::from);
    Some(match name {
        "Read" => {
            let (o, l) = (input["offset"].as_u64(), input["limit"].as_u64());
            StepKind::Read {
                id,
                path: path()?,
                range: (o.is_some() || l.is_some()).then(|| (o.unwrap_or(0), l.unwrap_or(0))),
            }
        }
        "Edit" => StepKind::Edit {
            id,
            path: path()?,
            lines: count_lines(&input["old_string"]).max(count_lines(&input["new_string"])),
        },
        "MultiEdit" => StepKind::Edit {
            id,
            path: path()?,
            lines: input["edits"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|e| count_lines(&e["old_string"]).max(count_lines(&e["new_string"])))
                        .sum()
                })
                .unwrap_or(0),
        },
        "Write" => StepKind::Edit {
            id,
            path: path()?,
            lines: count_lines(&input["content"]),
        },
        "NotebookEdit" => StepKind::Edit {
            id,
            path: input["notebook_path"].as_str()?.to_string(),
            lines: count_lines(&input["new_source"]),
        },
        "Bash" => {
            let cmd = input["command"].as_str().unwrap_or("");
            StepKind::Command {
                id,
                label: command_label(cmd),
                hash: hash_str(cmd),
            }
        }
        "Task" | "Agent" => StepKind::AgentStart {
            id,
            agent_type: input["subagent_type"]
                .as_str()
                .filter(|s| plain_word(s))
                .unwrap_or("general-purpose")
                .to_string(),
        },
        other => StepKind::OtherTool {
            id,
            name: other.to_string(),
        },
    })
}

pub fn parse_claude(path: &Path) -> FileParse {
    let mut out = FileParse::default();
    let fallback_session = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let step_since = crate::now() - STEP_DAYS * 86400;
    // Subagent logs: `<session>/subagents/agent-<id>.jsonl`, with an optional `.meta.json` beside.
    let in_subagents = path
        .parent()
        .and_then(|p| p.file_name())
        .map(|n| n == "subagents")
        .unwrap_or(false);
    if in_subagents {
        let meta = path.with_extension("meta.json");
        if let Some(t) = std::fs::read_to_string(&meta)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|m| m["agentType"].as_str().map(String::from))
            .filter(|t| plain_word(t))
        {
            let id = fallback_session
                .strip_prefix("agent-")
                .unwrap_or(&fallback_session);
            out.agent_types.insert(id.to_string(), t);
        }
    }
    let mut keys_seen: std::collections::HashSet<String> = Default::default();

    for (line_no, v) in lines(path).enumerate() {
        // Titles come on lines of their own, without a time.
        let title = match v["type"].as_str() {
            Some("custom-title") => v["customTitle"].as_str().map(|t| (true, t)),
            Some("ai-title") => v["aiTitle"].as_str().map(|t| (false, t)),
            _ => None,
        };
        if let Some((typed, text)) = title {
            let id = v["sessionId"].as_str().unwrap_or(&fallback_session);
            out.names
                .entry(id.to_string())
                .or_default()
                .update(&SessionName {
                    typed,
                    text: clean_name(text),
                });
            continue;
        }
        let Some(ts) = parse_ts(&v["timestamp"]) else {
            continue;
        };
        let session = v["sessionId"]
            .as_str()
            .unwrap_or(&fallback_session)
            .to_string();
        let cwd = v["cwd"].as_str().unwrap_or("");
        out.touch(&session, ts, cwd);

        let sidechain = v["isSidechain"].as_bool().unwrap_or(false);
        let agent = if sidechain || in_subagents {
            Some(v["agentId"].as_str().map(String::from).unwrap_or_else(|| {
                fallback_session
                    .strip_prefix("agent-")
                    .unwrap_or(&fallback_session)
                    .to_string()
            }))
        } else {
            None
        };
        let keep_steps = ts >= step_since;
        macro_rules! step {
            ($kind:expr) => {
                if keep_steps {
                    out.steps.push(Step {
                        ts,
                        agent: agent.clone(),
                        kind: $kind,
                    });
                }
            };
        }
        // Feature uses (ADR 0023). Lines are keyed by their uuid, so resumed copies count once.
        let line_key = v["uuid"].as_str();
        macro_rules! mark {
            ($kind:expr, $name:expr, $count:expr, $key:expr) => {
                out.marks.push(Mark {
                    session_id: session.clone(),
                    kind: $kind,
                    name: $name,
                    count: $count,
                    dedupe: $key,
                })
            };
        }
        let content = &v["message"]["content"];
        match v["type"].as_str() {
            Some("system") => {
                match v["subtype"].as_str() {
                    Some("compact_boundary") => step!(StepKind::Compact),
                    Some("stop_hook_summary") => {
                        let key = line_key.map(String::from);
                        let runs = u(&v["hookCount"]);
                        let failed = ["hookErrors", "failedHookErrorIndexes"]
                            .iter()
                            .map(|k| v[*k].as_array().map_or(0, |a| a.len() as u64))
                            .max()
                            .unwrap_or(0);
                        if runs > 0 {
                            mark!(MarkKind::Hook, "Stop".into(), runs, key.clone());
                        }
                        if failed > 0 {
                            mark!(MarkKind::HookFailed, "Stop".into(), failed, key);
                        }
                    }
                    _ => {}
                }
                continue;
            }
            Some("attachment") => {
                let a = &v["attachment"];
                let kind = a["type"].as_str().unwrap_or("");
                // `hook_success` or an error kind; Stop hooks come from `stop_hook_summary`.
                let failed = kind.contains("error") || kind == "hook_cancelled";
                let event = a["hookEvent"].as_str().filter(|e| plain_word(e));
                if let Some(event) = event.filter(|e| !e.ends_with("Stop")) {
                    if kind == "hook_success" || (kind.starts_with("hook_") && failed) {
                        let key = line_key.map(String::from);
                        mark!(MarkKind::Hook, event.to_string(), 1, key.clone());
                        if failed || a["exitCode"].as_i64().is_some_and(|c| c != 0) {
                            mark!(MarkKind::HookFailed, event.to_string(), 1, key);
                        }
                    }
                }
                continue;
            }
            Some("user") => {
                if let Some((name, slash)) = command_name(content) {
                    let meta = v["isMeta"].as_bool().unwrap_or(false);
                    let skill_load = content.to_string().contains("<skill-format>");
                    // A skill loaded into a subagent arrives as a hidden command; a typed command
                    // is the user's own line in the main session.
                    if meta && skill_load {
                        mark!(MarkKind::Skill, name, 1, line_key.map(String::from));
                    } else if !meta && slash && agent.is_none() {
                        mark!(MarkKind::Command, name, 1, line_key.map(String::from));
                    }
                }
                if v["isCompactSummary"].as_bool() == Some(true) {
                    step!(StepKind::Compact);
                    continue;
                }
                if let Some(blocks) = content.as_array() {
                    for b in blocks {
                        if b["type"].as_str() != Some("tool_result") {
                            continue;
                        }
                        let text = result_text(&b["content"]);
                        let failed = b["is_error"].as_bool().unwrap_or(false);
                        step!(StepKind::Result {
                            id: b["tool_use_id"].as_str().unwrap_or("").to_string(),
                            chars: text.chars().count() as u64,
                            error: failed.then(|| error_hash(&text)),
                        });
                    }
                }
                let meta = v["isMeta"].as_bool().unwrap_or(false);
                if !meta && agent.is_none() {
                    if let Some(text) = prompt_text(content) {
                        let (hash, words) = prompt_hash(&text);
                        step!(StepKind::Prompt { hash, words });
                    }
                }
                continue;
            }
            Some("assistant") => {}
            _ => continue,
        }
        let msg = &v["message"];
        let subagent = sidechain || in_subagents;

        // The request first, then the tool calls it made.
        let usage = &msg["usage"];
        let model = msg["model"].as_str().unwrap_or("unknown");
        let tokens = if usage.is_object() && model != "<synthetic>" {
            let cc = &usage["cache_creation"];
            let (w5, w1) = if cc.is_object() {
                (
                    u(&cc["ephemeral_5m_input_tokens"]),
                    u(&cc["ephemeral_1h_input_tokens"]),
                )
            } else {
                (u(&usage["cache_creation_input_tokens"]), 0)
            };
            Some(Tokens {
                input: u(&usage["input_tokens"]),
                output: u(&usage["output_tokens"]),
                cache_read: u(&usage["cache_read_input_tokens"]),
                cache_write_5m: w5,
                cache_write_1h: w1,
                reasoning: 0,
            })
            .filter(|t| !t.is_zero())
        } else {
            None
        };
        let dedupe = match (msg["id"].as_str(), v["requestId"].as_str()) {
            (Some(m), Some(r)) => Some(format!("{m}:{r}")),
            (Some(m), None) => Some(m.to_string()),
            _ => None,
        };
        if tokens.is_some() {
            if let Some(e) = v["effort"].as_str().filter(|e| plain_word(e)) {
                mark!(MarkKind::Effort, e.to_string(), 1, dedupe.clone());
            }
            if let Some(s) = usage["speed"].as_str().filter(|s| plain_word(s)) {
                if s != "standard" {
                    mark!(MarkKind::Speed, s.to_string(), 1, dedupe.clone());
                }
            }
            if let Some(b) = branch_name(&v["gitBranch"]) {
                mark!(MarkKind::Branch, b.to_string(), 1, dedupe.clone());
            }
        }
        if let Some(t) = tokens {
            let key = dedupe
                .clone()
                .unwrap_or_else(|| format!("{}#{line_no}", path.display()));
            if keys_seen.insert(key.clone()) {
                step!(StepKind::Request {
                    key,
                    model: model.to_string(),
                    tokens: t,
                });
            }
        }

        if let Some(blocks) = content.as_array() {
            for block in blocks {
                if block["type"].as_str() == Some("tool_use") {
                    if let Some(name) = block["name"].as_str() {
                        let id = block["id"].as_str().map(String::from);
                        let input = &block["input"];
                        match name {
                            "Skill" => {
                                if let Some(s) = input["skill"].as_str().filter(|s| plain_word(s)) {
                                    mark!(MarkKind::Skill, s.to_string(), 1, id.clone());
                                }
                            }
                            "Task" | "Agent" => {
                                // No type means the default agent; an odd one is "other".
                                let t = match input["subagent_type"].as_str() {
                                    None | Some("") => "general-purpose",
                                    Some(s) if plain_word(s) => s,
                                    Some(_) => "other",
                                };
                                mark!(MarkKind::Agent, t.to_string(), 1, id.clone());
                            }
                            _ => {}
                        }
                        out.calls.push(Call {
                            session_id: session.clone(),
                            name: name.to_string(),
                            id,
                        });
                    }
                    if let Some(k) = claude_tool_step(block) {
                        step!(k);
                    }
                }
            }
        }

        let Some(tokens) = tokens else {
            continue;
        };
        out.events.push(Event {
            ts,
            session_id: session,
            cwd: cwd.to_string(),
            model: model.to_string(),
            subagent,
            tokens,
            dedupe,
        });
    }
    out
}

#[derive(Clone, Copy, Default, PartialEq)]
struct CodexUsage {
    input: u64,
    cached: u64,
    output: u64,
    reasoning: u64,
    total: u64,
}

impl CodexUsage {
    fn from(v: &Value) -> Option<Self> {
        if !v.is_object() {
            return None;
        }
        let input = u(&v["input_tokens"]);
        let output = u(&v["output_tokens"]);
        let total = v["total_tokens"].as_u64().unwrap_or(input + output);
        Some(Self {
            input,
            cached: u(&v["cached_input_tokens"]),
            output,
            reasoning: u(&v["reasoning_output_tokens"]),
            total,
        })
    }
    fn minus(&self, o: &Self) -> Self {
        Self {
            input: self.input.saturating_sub(o.input),
            cached: self.cached.saturating_sub(o.cached),
            output: self.output.saturating_sub(o.output),
            reasoning: self.reasoning.saturating_sub(o.reasoning),
            total: self.total.saturating_sub(o.total),
        }
    }
    fn to_tokens(self) -> Tokens {
        // OpenAI convention: input includes cached input; output includes reasoning.
        Tokens {
            input: self.input.saturating_sub(self.cached),
            output: self.output,
            cache_read: self.cached,
            cache_write_5m: 0,
            cache_write_1h: 0,
            reasoning: self.reasoning,
        }
    }
}

/// A Codex `rate_limits.primary|secondary` entry. The window length tells which limit it is:
/// 5 hours is the session limit, 7 days the weekly one. Older versions send `resets_in_seconds`
/// (relative to the event), newer ones `resets_at` (unix seconds).
fn codex_limit(v: &Value, ts: i64) -> Option<LimitSample> {
    let used = v["used_percent"].as_f64()?;
    let minutes = v["window_minutes"].as_i64()?;
    let kind = match minutes {
        1..=720 => LimitKind::Session,
        5000..=20000 => LimitKind::Week,
        _ => return None,
    };
    let resets_at = match v["resets_at"].as_i64() {
        Some(t) if t > 0 => t,
        _ => ts + v["resets_in_seconds"].as_i64()?,
    };
    Some(LimitSample {
        ts,
        kind,
        used_percent: used.clamp(0.0, 100.0),
        resets_at,
    })
}

pub fn parse_codex(path: &Path) -> FileParse {
    let mut out = FileParse::default();
    let mut session = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut cwd = String::new();
    let mut model = String::from("unknown-codex");
    let mut prev: Option<CodexUsage> = None;
    let step_since = crate::now() - STEP_DAYS * 86400;

    for (line_no, v) in lines(path).enumerate() {
        let Some(ts) = parse_ts(&v["timestamp"]) else {
            continue;
        };
        let p = &v["payload"];
        let keep_steps = ts >= step_since;
        macro_rules! step {
            ($kind:expr) => {
                if keep_steps {
                    out.steps.push(Step {
                        ts,
                        agent: None,
                        kind: $kind,
                    });
                }
            };
        }
        match v["type"].as_str() {
            Some("session_meta") => {
                if let Some(id) = p["id"].as_str() {
                    session = id.to_string();
                }
                if let Some(c) = p["cwd"].as_str() {
                    cwd = c.to_string();
                }
            }
            Some("turn_context") => {
                if let Some(m) = p["model"].as_str() {
                    model = m.to_string();
                }
                if let Some(c) = p["cwd"].as_str() {
                    cwd = c.to_string();
                }
            }
            Some("event_msg") if p["type"].as_str() == Some("token_count") => {
                for w in ["primary", "secondary"] {
                    if let Some(l) = codex_limit(&p["rate_limits"][w], ts) {
                        out.limits.push(l);
                    }
                }
                let info = &p["info"];
                let total = CodexUsage::from(&info["total_token_usage"]);
                let last = CodexUsage::from(&info["last_token_usage"]);
                let delta = match (total, prev) {
                    (Some(t), Some(pv)) if t.total == pv.total => None, // repeated event
                    (Some(t), Some(pv)) if t.total > pv.total => Some(t.minus(&pv)),
                    (_, _) => last.or(total),
                };
                if total.is_some() {
                    prev = total;
                }
                if let Some(d) = delta {
                    let tokens = d.to_tokens();
                    if !tokens.is_zero() {
                        step!(StepKind::Request {
                            key: format!("{}#{line_no}", path.display()),
                            model: model.clone(),
                            tokens,
                        });
                        out.events.push(Event {
                            ts,
                            session_id: session.clone(),
                            cwd: cwd.clone(),
                            model: model.clone(),
                            subagent: false,
                            tokens,
                            dedupe: None,
                        });
                    }
                }
            }
            Some("response_item") => {
                let kind = p["type"].as_str().unwrap_or("");
                if matches!(
                    kind,
                    "function_call" | "custom_tool_call" | "local_shell_call"
                ) {
                    let name = p["name"].as_str().unwrap_or("shell").to_string();
                    let id = p["call_id"].as_str().unwrap_or("").to_string();
                    step!(codex_tool_step(&name, id.clone(), p));
                    out.calls.push(Call {
                        session_id: session.clone(),
                        name,
                        id: (!id.is_empty()).then_some(id),
                    });
                } else if matches!(kind, "function_call_output" | "custom_tool_call_output") {
                    // Output is a string, sometimes JSON with "output" and "metadata.exit_code".
                    let raw = match &p["output"] {
                        Value::String(s) => s.clone(),
                        o => o.to_string(),
                    };
                    let parsed = serde_json::from_str::<Value>(&raw).ok();
                    let (text, code) = match &parsed {
                        Some(j) if j.is_object() => (
                            j["output"].as_str().unwrap_or(&raw).to_string(),
                            j["metadata"]["exit_code"].as_i64(),
                        ),
                        _ => (raw.clone(), None),
                    };
                    step!(StepKind::Result {
                        id: p["call_id"].as_str().unwrap_or("").to_string(),
                        chars: text.chars().count() as u64,
                        error: code.filter(|c| *c != 0).map(|_| error_hash(&text)),
                    });
                } else if kind == "compaction" || kind == "compacted" {
                    step!(StepKind::Compact);
                }
            }
            Some("compacted") => step!(StepKind::Compact),
            Some("event_msg") if p["type"].as_str() == Some("user_message") => {
                if let Some(text) = p["message"].as_str() {
                    let t = text.trim_start();
                    if !t.is_empty() && !t.starts_with('<') {
                        let (hash, words) = prompt_hash(text);
                        step!(StepKind::Prompt { hash, words });
                    }
                }
            }
            _ => {}
        }
        out.touch(&session, ts, &cwd);
    }
    out
}

/// Codex shell calls carry the command as an array or a string in `arguments` (a JSON string).
fn codex_tool_step(name: &str, id: String, p: &Value) -> StepKind {
    let args = match &p["arguments"] {
        Value::String(s) => serde_json::from_str::<Value>(s).unwrap_or(Value::Null),
        v => v.clone(),
    };
    let cmd = match (&args["command"], &p["action"]["command"]) {
        (Value::Array(a), _) | (_, Value::Array(a)) => {
            let parts: Vec<&str> = a.iter().filter_map(|x| x.as_str()).collect();
            // ["bash", "-lc", "npm test"] → the script is the command.
            match parts.as_slice() {
                [sh, flag, script] if flag.starts_with('-') && sh.ends_with("sh") => {
                    Some(script.to_string())
                }
                _ => Some(parts.join(" ")),
            }
        }
        (Value::String(s), _) => Some(s.clone()),
        _ => None,
    };
    match cmd {
        Some(c)
            if matches!(
                name,
                "shell" | "exec_command" | "container.exec" | "local_shell"
            ) || p["type"].as_str() == Some("local_shell_call") =>
        {
            StepKind::Command {
                id,
                label: command_label(&c),
                hash: hash_str(&c),
            }
        }
        _ => StepKind::OtherTool {
            id,
            name: name.to_string(),
        },
    }
}

#[cfg(test)]
mod timestamp_tests {
    use super::parse_ts;
    use serde_json::json;

    #[test]
    fn reads_rfc3339_timestamps_as_utc_seconds() {
        let ok = [
            ("2025-06-01T12:34:56Z", 1748781296),
            ("2025-06-01T12:34:56.789Z", 1748781296),
            ("2025-06-01T12:34:56.123456789Z", 1748781296),
            ("2025-06-01T14:34:56+02:00", 1748781296),
            ("2025-12-31T23:59:59-05:00", 1767243599),
        ];
        for (s, want) in ok {
            assert_eq!(parse_ts(&json!(s)), Some(want), "{s}");
        }
        for bad in [
            "",
            "not a date",
            "2025-06-01",
            "2025-06-01T12:34:56",
            "2025-13-01T00:00:00Z",
        ] {
            assert_eq!(parse_ts(&json!(bad)), None, "{bad}");
        }
        assert_eq!(parse_ts(&json!(1748781296)), None);
    }
}
