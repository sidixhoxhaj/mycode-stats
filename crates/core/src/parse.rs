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

#[derive(Clone, Debug, Default)]
pub struct FileParse {
    pub events: Vec<Event>,
    pub calls: Vec<Call>,
    pub spans: HashMap<String, Span>,
    pub limits: Vec<LimitSample>,
}

impl FileParse {
    fn touch(&mut self, session: &str, ts: i64, cwd: &str) {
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

pub fn parse_claude(path: &Path) -> FileParse {
    let mut out = FileParse::default();
    let fallback_session = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    for v in lines(path) {
        let Some(ts) = parse_ts(&v["timestamp"]) else {
            continue;
        };
        let session = v["sessionId"]
            .as_str()
            .unwrap_or(&fallback_session)
            .to_string();
        let cwd = v["cwd"].as_str().unwrap_or("");
        out.touch(&session, ts, cwd);

        if v["type"].as_str() != Some("assistant") {
            continue;
        }
        let msg = &v["message"];
        let subagent = v["isSidechain"].as_bool().unwrap_or(false);

        if let Some(content) = msg["content"].as_array() {
            for block in content {
                if block["type"].as_str() == Some("tool_use") {
                    if let Some(name) = block["name"].as_str() {
                        out.calls.push(Call {
                            session_id: session.clone(),
                            name: name.to_string(),
                            id: block["id"].as_str().map(String::from),
                        });
                    }
                }
            }
        }

        let usage = &msg["usage"];
        if !usage.is_object() {
            continue;
        }
        let model = msg["model"].as_str().unwrap_or("unknown");
        if model == "<synthetic>" {
            continue;
        }
        let cc = &usage["cache_creation"];
        let (w5, w1) = if cc.is_object() {
            (
                u(&cc["ephemeral_5m_input_tokens"]),
                u(&cc["ephemeral_1h_input_tokens"]),
            )
        } else {
            (u(&usage["cache_creation_input_tokens"]), 0)
        };
        let tokens = Tokens {
            input: u(&usage["input_tokens"]),
            output: u(&usage["output_tokens"]),
            cache_read: u(&usage["cache_read_input_tokens"]),
            cache_write_5m: w5,
            cache_write_1h: w1,
            reasoning: 0,
        };
        if tokens.is_zero() {
            continue;
        }
        let dedupe = match (msg["id"].as_str(), v["requestId"].as_str()) {
            (Some(m), Some(r)) => Some(format!("{m}:{r}")),
            (Some(m), None) => Some(m.to_string()),
            _ => None,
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

    for v in lines(path) {
        let Some(ts) = parse_ts(&v["timestamp"]) else {
            continue;
        };
        let p = &v["payload"];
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
                    out.calls.push(Call {
                        session_id: session.clone(),
                        name,
                        id: p["call_id"].as_str().map(String::from),
                    });
                }
            }
            _ => {}
        }
        out.touch(&session, ts, &cwd);
    }
    out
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
