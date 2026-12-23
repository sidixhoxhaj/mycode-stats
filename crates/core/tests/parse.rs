use std::fs;
use std::path::PathBuf;
use tokenusage_core::model::Tool;
use tokenusage_core::profiles::{LoginEvent, ProfileSettings, Rule, RuleKind};
use tokenusage_core::{sources::discover, DirSetting, Resolver, Scanner};

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("tokenusage-test-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
}

fn claude_line(msg: &str, req: &str, ts: &str, block: &str) -> String {
    format!(
        r#"{{"type":"assistant","sessionId":"s1","cwd":"/Users/me/code/app","isSidechain":false,"timestamp":"{ts}","requestId":"{req}","message":{{"id":"{msg}","model":"claude-sonnet-4-5-20250929","content":[{block}],"usage":{{"input_tokens":10,"output_tokens":100,"cache_read_input_tokens":1000,"cache_creation_input_tokens":200,"cache_creation":{{"ephemeral_5m_input_tokens":200,"ephemeral_1h_input_tokens":0}}}}}}}}"#
    )
}

#[test]
fn claude_dedupes_and_counts_tools() {
    let root = tmp("claude");
    let proj = root.join("projects").join("-Users-me-code-app");
    fs::create_dir_all(&proj).unwrap();
    let tool = r#"{"type":"tool_use","id":"toolu_1","name":"Bash","input":{}}"#;
    let text = r#"{"type":"text","text":"hi"}"#;
    let user = r#"{"type":"user","sessionId":"s1","cwd":"/Users/me/code/app","timestamp":"2026-01-05T09:00:00Z","message":{"role":"user","content":"hello"}}"#;
    let a = [
        user.to_string(),
        // Same message split over two lines: usage must count once.
        claude_line("msg_1", "req_1", "2026-01-05T09:00:05Z", text),
        claude_line("msg_1", "req_1", "2026-01-05T09:00:06Z", tool),
        claude_line("msg_2", "req_2", "2026-01-05T10:30:00Z", text),
    ]
    .join("\n");
    fs::write(proj.join("s1.jsonl"), &a).unwrap();
    // A resumed session copies earlier lines into a new file.
    fs::write(proj.join("s1-resumed.jsonl"), &a).unwrap();

    let srcs = discover(
        false,
        &[DirSetting {
            path: root.to_string_lossy().into(),
            label: Some("work".into()),
        }],
        &[],
    );
    let local = Scanner::default().scan(
        "mac",
        &srcs,
        &Resolver::new(&ProfileSettings::default(), &[]),
    );
    let out: u64 = local.records.iter().map(|r| r.tokens.output).sum();
    let cw: u64 = local.records.iter().map(|r| r.tokens.cache_write_5m).sum();
    assert_eq!(out, 200, "two unique messages");
    assert_eq!(cw, 400);
    assert_eq!(local.records.len(), 2, "two hours");
    assert!(local
        .records
        .iter()
        .all(|r| r.account == "work" && r.project == "app" && r.tool == Tool::ClaudeCode));
    assert_eq!(local.sessions.len(), 1);
    let s = &local.sessions[0];
    assert_eq!(s.tool_calls.get("Bash"), Some(&1));
    assert_eq!(s.end - s.start, 5400);
}

#[test]
fn codex_uses_deltas() {
    let root = tmp("codex");
    let day = root.join("sessions").join("2026").join("01").join("05");
    fs::create_dir_all(&day).unwrap();
    let tc = |ts: &str, tot: (u64, u64, u64), last: (u64, u64, u64)| {
        format!(
            r#"{{"timestamp":"{ts}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{},"cached_input_tokens":{},"output_tokens":{},"reasoning_output_tokens":5,"total_tokens":{}}},"last_token_usage":{{"input_tokens":{},"cached_input_tokens":{},"output_tokens":{},"reasoning_output_tokens":5,"total_tokens":{}}}}}}}}}"#,
            tot.0,
            tot.1,
            tot.2,
            tot.0 + tot.2,
            last.0,
            last.1,
            last.2,
            last.0 + last.2
        )
    };
    let lines = [
        r#"{"timestamp":"2026-01-05T09:00:00Z","type":"session_meta","payload":{"id":"cx1","cwd":"C:\\code\\api","cli_version":"0.50.0"}}"#.to_string(),
        r#"{"timestamp":"2026-01-05T09:00:01Z","type":"turn_context","payload":{"cwd":"C:\\code\\api","model":"gpt-5.1-codex"}}"#.to_string(),
        tc("2026-01-05T09:00:10Z", (1000, 600, 50), (1000, 600, 50)),
        tc("2026-01-05T09:00:11Z", (1000, 600, 50), (1000, 600, 50)), // repeated
        r#"{"timestamp":"2026-01-05T09:00:12Z","type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{}","call_id":"c1"}}"#.to_string(),
        tc("2026-01-05T09:01:00Z", (3000, 2000, 150), (2000, 1400, 100)),
    ]
    .join("\n");
    fs::write(day.join("rollout-2026-01-05T09-00-00-cx1.jsonl"), lines).unwrap();

    let srcs = discover(
        false,
        &[],
        &[DirSetting {
            path: root.to_string_lossy().into(),
            label: None,
        }],
    );
    let local = Scanner::default().scan(
        "pc",
        &srcs,
        &Resolver::new(&ProfileSettings::default(), &[]),
    );
    assert_eq!(local.records.len(), 1);
    let r = &local.records[0];
    assert_eq!(r.project, "api");
    assert_eq!(r.model, "gpt-5.1-codex");
    assert_eq!(r.tokens.input, 1000, "3000 input - 2000 cached");
    assert_eq!(r.tokens.cache_read, 2000);
    assert_eq!(r.tokens.output, 150);
    assert_eq!(r.requests, 2);
    assert_eq!(local.sessions[0].tool_calls.get("shell"), Some(&1));
}

#[test]
fn shared_folder_split_by_login_and_path() {
    let root = tmp("shared");
    let proj = root.join("projects").join("x");
    fs::create_dir_all(&proj).unwrap();
    let line = |sid: &str, msg: &str, ts: &str, cwd: &str| {
        format!(
            r#"{{"type":"assistant","sessionId":"{sid}","cwd":"{cwd}","timestamp":"{ts}","requestId":"r{msg}","message":{{"id":"{msg}","model":"claude-sonnet-4-5","content":[],"usage":{{"input_tokens":1,"output_tokens":10}}}}}}"#
        )
    };
    fs::write(
        proj.join("a.jsonl"),
        line("a", "m1", "2026-01-05T09:00:00Z", "/code/blog"),
    )
    .unwrap();
    fs::write(
        proj.join("b.jsonl"),
        line("b", "m2", "2026-01-06T09:00:00Z", "/code/payroll"),
    )
    .unwrap();
    fs::write(
        proj.join("c.jsonl"),
        line("c", "m3", "2026-01-07T09:00:00Z", "/company/api"),
    )
    .unwrap();
    let r = root.to_string_lossy().to_string();
    let t = |s: &str| s.parse::<jiff::Timestamp>().unwrap().as_second();
    let logins = vec![
        LoginEvent {
            ts: t("2026-01-01T00:00:00Z"),
            tool: Tool::ClaudeCode,
            root: r.clone(),
            email: "me@personal.dev".into(),
        },
        LoginEvent {
            ts: t("2026-01-06T08:00:00Z"),
            tool: Tool::ClaudeCode,
            root: r.clone(),
            email: "me@company.com".into(),
        },
        LoginEvent {
            ts: t("2026-01-07T08:00:00Z"),
            tool: Tool::ClaudeCode,
            root: r.clone(),
            email: "me@personal.dev".into(),
        },
    ];
    let settings = ProfileSettings {
        rules: vec![
            Rule {
                kind: RuleKind::Account,
                pattern: "*@company.com".into(),
                profile: "Work".into(),
            },
            Rule {
                kind: RuleKind::ProjectPath,
                pattern: "/company".into(),
                profile: "Work".into(),
            },
        ],
        ..Default::default()
    };
    let srcs = discover(
        false,
        &[DirSetting {
            path: r.clone(),
            label: None,
        }],
        &[],
    );
    let local = Scanner::default().scan("mac", &srcs, &Resolver::new(&settings, &logins));
    let get = |sid: &str| local.records.iter().find(|x| x.session_id == sid).unwrap();
    assert_eq!(
        (get("a").account.as_str(), get("a").profile.as_str()),
        ("me@personal.dev", "Personal")
    );
    assert_eq!(
        (get("b").account.as_str(), get("b").profile.as_str()),
        ("me@company.com", "Work")
    );
    assert_eq!(
        (get("c").account.as_str(), get("c").profile.as_str()),
        ("me@personal.dev", "Work"),
        "path rule"
    );
}

// ---- plan limits ----

fn scan_codex(root: &std::path::Path) -> tokenusage_core::Local {
    let srcs = discover(
        false,
        &[],
        &[DirSetting {
            path: root.to_string_lossy().into(),
            label: Some("me@example.com".into()),
        }],
    );
    Scanner::default().scan(
        "pc",
        &srcs,
        &Resolver::new(&ProfileSettings::default(), &[]),
    )
}

#[test]
fn codex_rate_limits_become_windows() {
    use tokenusage_core::model::LimitKind;
    let root = tmp("codex-limits");
    let day = root.join("sessions").join("2026").join("01").join("05");
    fs::create_dir_all(&day).unwrap();
    // 2026-01-05T09:00:00Z = 1767603600
    let lines = [
        // Older format: resets_in_seconds, and info null (rate-limit-only event).
        r#"{"timestamp":"2026-01-05T09:00:00Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":10.0,"window_minutes":300,"resets_in_seconds":3600},"secondary":{"used_percent":40.0,"window_minutes":10080,"resets_in_seconds":86400}}}}"#,
        // Same windows a minute later, higher use.
        r#"{"timestamp":"2026-01-05T09:01:00Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":25.0,"window_minutes":300,"resets_in_seconds":3540},"secondary":{"used_percent":41.0,"window_minutes":10080,"resets_in_seconds":86340}}}}"#,
        // Newer format: resets_at. A new 5-hour window.
        r#"{"timestamp":"2026-01-05T11:00:00Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":5.0,"window_minutes":300,"resets_at":1767628800}}}}"#,
        // Unknown window length and garbage are ignored.
        r#"{"timestamp":"2026-01-05T11:01:00Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":5.0,"window_minutes":2000,"resets_at":1767628800},"secondary":"x"}}}"#,
    ]
    .join("\n");
    fs::write(day.join("rollout-2026-01-05T09-00-00-cx2.jsonl"), lines).unwrap();

    let mut w = scan_codex(&root).limits;
    w.sort_by_key(|w| (w.kind, w.resets_at));
    assert_eq!(w.len(), 3, "{w:?}");
    assert_eq!(w[0].kind, LimitKind::Session);
    assert_eq!(w[0].used_percent, 25.0, "peak of the first 5-hour window");
    assert_eq!(w[0].resets_at, 1767603600 + 60 + 3540);
    assert_eq!(w[0].account, "me@example.com");
    assert_eq!(w[1].kind, LimitKind::Session);
    assert_eq!(w[1].resets_at, 1767628800);
    assert_eq!(w[2].kind, LimitKind::Week);
    assert_eq!(w[2].used_percent, 41.0);
}

#[test]
fn claude_snapshot_is_read() {
    use tokenusage_core::limits::{read_claude_snapshot, SNAPSHOT_FILE};
    use tokenusage_core::model::LimitKind;
    let root = tmp("claude-snap");
    assert!(read_claude_snapshot(&root).is_empty(), "no file");
    fs::write(root.join(SNAPSHOT_FILE), r#"{"cwd":"/x","rate_limits":{"five_hour":{"used_percentage":23.5,"resets_at":1738425600},"seven_day":{"used_percentage":41.2,"resets_at":1738857600}}}"#).unwrap();
    let s = read_claude_snapshot(&root);
    assert_eq!(s.len(), 2);
    assert_eq!(s[0].kind, LimitKind::Session);
    assert_eq!(s[0].used_percent, 23.5);
    assert_eq!(s[1].resets_at, 1738857600);
    // Half-written or without limits: nothing, no panic.
    fs::write(root.join(SNAPSHOT_FILE), r#"{"rate_limits":{"five_h"#).unwrap();
    assert!(read_claude_snapshot(&root).is_empty());
    fs::write(root.join(SNAPSHOT_FILE), r#"{"model":{}}"#).unwrap();
    assert!(read_claude_snapshot(&root).is_empty());
}

#[test]
fn status_line_hook_round_trip() {
    use tokenusage_core::limits::{hook_state, set_hook, HookState};
    let read = |p: &std::path::Path| fs::read_to_string(p.join("settings.json")).unwrap();

    // No settings file: hook added, then removed entirely.
    let root = tmp("hook-new");
    assert_eq!(hook_state(&root), HookState::Off);
    set_hook(&root, true).unwrap();
    assert_eq!(hook_state(&root), HookState::On);
    set_hook(&root, true).unwrap(); // idempotent
    set_hook(&root, false).unwrap();
    assert_eq!(hook_state(&root), HookState::Off);
    assert!(!read(&root).contains("statusLine"));

    // Existing status line and other keys: wrapped, then restored exactly, key order kept.
    let root = tmp("hook-wrap");
    let before = r#"{"model":"opus","statusLine":{"type":"command","command":"~/.claude/statusline.sh","padding":2},"env":{"A":"1"}}"#;
    fs::write(root.join("settings.json"), before).unwrap();
    set_hook(&root, true).unwrap();
    let on = read(&root);
    assert!(
        on.contains("tee '") && on.contains("| (~/.claude/statusline.sh)"),
        "{on}"
    );
    set_hook(&root, false).unwrap();
    let v: serde_json::Value = serde_json::from_str(&read(&root)).unwrap();
    assert_eq!(
        v,
        serde_json::from_str::<serde_json::Value>(before).unwrap()
    );
    let keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
    assert_eq!(keys, ["model", "statusLine", "env"]);

    // Invalid JSON is never overwritten.
    let root = tmp("hook-bad");
    fs::write(root.join("settings.json"), "{ not json").unwrap();
    assert_eq!(hook_state(&root), HookState::Unreadable);
    assert!(set_hook(&root, true).is_err());
    assert_eq!(read(&root), "{ not json");
}

#[test]
fn status_line_moves_to_the_new_snapshot_name() {
    use tokenusage_core::limits::{
        hook_state, migrate_hook, read_claude_snapshot, set_hook, HookState, OLD_SNAPSHOT_FILE,
        SNAPSHOT_FILE,
    };
    let read = |p: &std::path::Path| fs::read_to_string(p.join("settings.json")).unwrap();
    let snapshot = r#"{"rate_limits":{"five_hour":{"used_percentage":12,"resets_at":1900000000}}}"#;

    // Set up by an older version (save only): the old file is still read until it's moved.
    let root = tmp("hook-rename");
    let old = root.join(OLD_SNAPSHOT_FILE);
    let cmd = format!("cat > '{}'", old.display().to_string().replace('\\', "/"));
    fs::write(
        root.join("settings.json"),
        serde_json::json!({"statusLine": {"type": "command", "command": cmd}}).to_string(),
    )
    .unwrap();
    fs::write(&old, snapshot).unwrap();
    assert_eq!(read_claude_snapshot(&root).len(), 1);

    assert!(migrate_hook(&root).unwrap());
    let after = read(&root);
    assert!(
        after.contains(SNAPSHOT_FILE) && !after.contains(OLD_SNAPSHOT_FILE),
        "{after}"
    );
    assert!(!old.exists());
    assert_eq!(hook_state(&root), HookState::On);
    assert!(!migrate_hook(&root).unwrap()); // only once
                                            // Turning it off still restores a clean settings file.
    set_hook(&root, false).unwrap();
    assert!(!read(&root).contains("statusLine"));

    // Wrapping another status line: only the file name changes, the user's command stays.
    let root = tmp("hook-rename-wrap");
    let old = root
        .join(OLD_SNAPSHOT_FILE)
        .display()
        .to_string()
        .replace('\\', "/");
    let cmd = format!("tee '{old}' | (~/.claude/statusline.sh)");
    fs::write(
        root.join("settings.json"),
        serde_json::json!({"statusLine": {"type": "command", "command": cmd}}).to_string(),
    )
    .unwrap();
    assert!(migrate_hook(&root).unwrap());
    assert!(read(&root).contains("| (~/.claude/statusline.sh)"));
    set_hook(&root, false).unwrap();
    assert!(
        read(&root).contains(r#""command": "~/.claude/statusline.sh""#),
        "{}",
        read(&root)
    );

    // Nothing set up: nothing changes.
    let root = tmp("hook-rename-none");
    assert!(!migrate_hook(&root).unwrap());
}

#[test]
fn history_keeps_deleted_logs_without_double_counting() {
    use tokenusage_core::history;
    let root = tmp("history");
    let proj = root.join("projects").join("-Users-me-code-app");
    fs::create_dir_all(&proj).unwrap();
    let text = r#"{"type":"text","text":"hi"}"#;
    let line = |sid: &str, msg: &str, ts: &str| {
        claude_line(msg, &format!("req_{msg}"), ts, text)
            .replace(r#""sessionId":"s1""#, &format!(r#""sessionId":"{sid}""#))
    };
    fs::write(
        proj.join("s1.jsonl"),
        line("s1", "m1", "2026-01-05T09:00:05Z"),
    )
    .unwrap();
    fs::write(
        proj.join("s2.jsonl"),
        line("s2", "m2", "2026-01-06T09:00:05Z"),
    )
    .unwrap();
    // s3 resumed s1: a copy of its line (same id and time), then new work.
    let s3 = [
        line("s3", "m1", "2026-01-05T09:00:05Z"),
        line("s3", "m3", "2026-01-07T09:00:05Z"),
    ]
    .join("\n");
    fs::write(proj.join("s3.jsonl"), s3).unwrap();

    let srcs = || {
        discover(
            false,
            &[DirSetting {
                path: root.to_string_lossy().into(),
                label: Some("work".into()),
            }],
            &[],
        )
    };
    let profiles = ProfileSettings::default();
    let resolver = Resolver::new(&profiles, &[]);
    let out = |m: &history::Merged| m.records.iter().map(|r| r.tokens.output).sum::<u64>();

    let first = Scanner::default().scan("mac", &srcs(), &resolver);
    let none = history::History::default();
    let m1 = history::merge(&none, first.records, first.sessions, "mac");
    assert_eq!(out(&m1), 300, "three unique messages");
    let saved = history::to_save(&m1.records, &m1.sessions);
    // Round trip through the file format.
    let saved: history::History =
        serde_json::from_str(&serde_json::to_string(&saved).unwrap()).unwrap();

    // The tool cleans up old logs.
    fs::remove_file(proj.join("s1.jsonl")).unwrap();
    fs::remove_file(proj.join("s2.jsonl")).unwrap();
    let second = Scanner::default().scan("mac", &srcs(), &resolver);
    assert_eq!(
        second.records.iter().map(|r| r.tokens.output).sum::<u64>(),
        200
    );
    let m2 = history::merge(&saved, second.records, second.sessions, "mac");
    assert_eq!(
        out(&m2),
        300,
        "s2 comes back from history, s1 isn't counted twice"
    );
    assert!(m2.from_history >= 1);
    let _ = fs::remove_dir_all(&root);
}

// ---------- steps for the insights (docs/INSIGHTS.md). All lines are synthetic. ----------

/// An RFC 3339 time `ago` seconds before now, so steps stay inside the 31-day window.
fn ago(secs: i64) -> String {
    jiff::Timestamp::from_second(tokenusage_core::now() - secs)
        .unwrap()
        .to_string()
}

#[test]
fn claude_steps_from_tool_use_and_results() {
    use tokenusage_core::parse::{parse_claude, StepKind};
    let root = tmp("steps");
    let file = root.join("s9.jsonl");
    let t = ago(3600);
    let usage = r#""usage":{"input_tokens":5,"output_tokens":50,"cache_read_input_tokens":9000,"cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":800}}"#;
    let lines = [
        // A real prompt, then a slash command and a meta line that are not prompts.
        format!(r#"{{"type":"user","sessionId":"s9","cwd":"/code/app","timestamp":"{t}","message":{{"role":"user","content":"please fix the failing test in the parser module"}}}}"#),
        format!(r#"{{"type":"user","sessionId":"s9","timestamp":"{t}","message":{{"content":"<command-name>/clear</command-name>"}}}}"#),
        format!(r#"{{"type":"user","sessionId":"s9","timestamp":"{t}","isMeta":true,"message":{{"content":"meta text"}}}}"#),
        // One reply over two lines with the same usage: one request step.
        format!(r#"{{"type":"assistant","sessionId":"s9","timestamp":"{t}","requestId":"r1","message":{{"id":"m1","model":"claude-sonnet-4-5","content":[{{"type":"tool_use","id":"tu1","name":"Read","input":{{"file_path":"/code/app/src/a.rs","offset":10,"limit":20}}}}],{usage}}}}}"#),
        format!(r#"{{"type":"assistant","sessionId":"s9","timestamp":"{t}","requestId":"r1","message":{{"id":"m1","model":"claude-sonnet-4-5","content":[{{"type":"tool_use","id":"tu2","name":"Bash","input":{{"command":"cd /code/app && API_KEY=secret npm test -- --watch"}}}}],{usage}}}}}"#),
        // Results: content as a string, and as an array; toolUseResult as a string.
        format!(r#"{{"type":"user","sessionId":"s9","timestamp":"{t}","toolUseResult":"Error: boom","message":{{"content":[{{"type":"tool_result","tool_use_id":"tu1","content":"0123456789"}}]}}}}"#),
        format!(r#"{{"type":"user","sessionId":"s9","timestamp":"{t}","toolUseResult":{{"stdout":""}},"message":{{"content":[{{"type":"tool_result","tool_use_id":"tu2","is_error":true,"content":[{{"type":"text","text":"Error at 0x1f2e3d4c line 42"}}]}}]}}}}"#),
        format!(r#"{{"type":"system","subtype":"compact_boundary","sessionId":"s9","timestamp":"{t}"}}"#),
        // Bad lines: missing fields, wrong types, not JSON.
        format!(r#"{{"type":"assistant","timestamp":"{t}","message":{{"content":"oops"}}}}"#),
        format!(r#"{{"type":"user","timestamp":"{t}","message":{{"content":[{{"type":"tool_result"}}]}}}}"#),
        "not json at all".to_string(),
    ]
    .join("\n");
    fs::write(&file, lines).unwrap();
    let p = parse_claude(&file);
    let kinds: Vec<&StepKind> = p.steps.iter().map(|s| &s.kind).collect();
    let requests = kinds
        .iter()
        .filter(|k| matches!(k, StepKind::Request { .. }))
        .count();
    assert_eq!(requests, 1, "one reply split over two lines");
    let prompts = kinds
        .iter()
        .filter(|k| matches!(k, StepKind::Prompt { .. }))
        .count();
    assert_eq!(prompts, 1, "commands and meta lines are not prompts");
    assert!(kinds.contains(&&StepKind::Read {
        id: "tu1".into(),
        path: "/code/app/src/a.rs".into(),
        range: Some((10, 20)),
    }));
    let label = kinds.iter().find_map(|k| match k {
        StepKind::Command { label, .. } => Some(label.clone()),
        _ => None,
    });
    assert_eq!(label.as_deref(), Some("npm test"), "no cd, no secrets");
    let results: Vec<(u64, bool)> = kinds
        .iter()
        .filter_map(|k| match k {
            StepKind::Result { chars, error, .. } => Some((*chars, error.is_some())),
            _ => None,
        })
        .collect();
    assert!(results.contains(&(10, false)));
    assert!(results.iter().any(|r| r.1), "is_error with array content");
    assert!(kinds.contains(&&StepKind::Compact));
    assert!(p.steps.iter().all(|s| s.agent.is_none()));
    assert_eq!(
        p.events.len(),
        2,
        "events repeat per line; the scanner dedupes them"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn command_labels_drop_paths_and_secrets() {
    use tokenusage_core::parse::command_label;
    assert_eq!(command_label("npm test"), "npm test");
    assert_eq!(command_label("cd app && cargo test -p core"), "cargo test");
    assert_eq!(command_label("TOKEN=abc /usr/bin/git status"), "git status");
    assert_eq!(command_label("curl https://x.example/?k=secret"), "curl");
    assert_eq!(
        command_label("\"C:\\tools\\node.exe\" build.js"),
        "node.exe"
    );
    assert_eq!(command_label("mysql -pS3cret db"), "mysql");
    assert_eq!(command_label("echo ghp_abcdefghijklmnop0123456789"), "echo");
    assert_eq!(command_label("echo hunter2 | sudo -S ls"), "echo");
    assert_eq!(command_label("ssh db01.prod.example"), "ssh");
    assert_eq!(command_label("npm run build-all"), "npm run");
    assert_eq!(command_label(""), "command");
    assert_eq!(command_label("$(echo hi)"), "command");
}

#[test]
fn error_and_prompt_hashes_ignore_numbers() {
    use tokenusage_core::parse::{error_hash, prompt_hash};
    assert_eq!(
        error_hash("Error at line 42, id deadbeef01"),
        error_hash("error at line 7, id 0badc0de99")
    );
    assert_ne!(
        error_hash("file not found"),
        error_hash("permission denied")
    );
    assert_eq!(prompt_hash("Fix  test 3").0, prompt_hash("fix test 9").0);
    assert_eq!(prompt_hash("one two three").1, 3);
}

#[test]
fn steps_come_from_the_scan_cache_with_resumed_copies() {
    let root = tmp("steps-scan");
    let proj = root.join("projects").join("-code-app");
    fs::create_dir_all(&proj).unwrap();
    let mut lines = Vec::new();
    for i in 0..12 {
        lines.push(format!(
            r#"{{"type":"assistant","sessionId":"s1","cwd":"/nowhere/app","timestamp":"{}","requestId":"r{i}","message":{{"id":"m{i}","model":"claude-opus-4-5","content":[],"usage":{{"input_tokens":1,"output_tokens":10,"cache_read_input_tokens":300000}}}}}}"#,
            ago(7200 - i * 60)
        ));
    }
    fs::write(proj.join("s1.jsonl"), lines.join("\n")).unwrap();
    fs::write(proj.join("s2.jsonl"), lines.join("\n")).unwrap(); // a resumed copy
    let srcs = discover(
        false,
        &[DirSetting {
            path: root.to_string_lossy().into(),
            label: None,
        }],
        &[],
    );
    let mut scanner = Scanner::default();
    scanner.scan(
        "mac",
        &srcs,
        &Resolver::new(&ProfileSettings::default(), &[]),
    );
    let files = scanner.steps(&srcs);
    assert_eq!(files.len(), 2);
    let pricing = tokenusage_core::pricing::Pricing::builtin();
    let found = tokenusage_core::insights::compute(&files, &pricing, "mac", tokenusage_core::now());
    let long: Vec<_> = found
        .iter()
        .filter(|i| i.kind == tokenusage_core::model::InsightKind::LongSession)
        .collect();
    assert_eq!(long.len(), 1);
    assert_eq!(
        long[0].count, 1,
        "the copy adds context, not a second session"
    );
    assert!(found.iter().map(|i| i.share).sum::<f64>() <= 100.0);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn session_features_are_counted_once_and_keep_names_only() {
    let root = tmp("features");
    let proj = root.join("projects").join("-Users-me-code-app");
    fs::create_dir_all(&proj).unwrap();
    let base = r#""sessionId":"s1","cwd":"/Users/me/code/app","isSidechain":false"#;
    let req = |msg: &str, ts: &str, branch: &str, extra: &str, blocks: &str| {
        format!(
            r#"{{"type":"assistant",{base},"uuid":"u-{msg}","timestamp":"{ts}","requestId":"r-{msg}","gitBranch":"{branch}","effort":"medium"{extra},"message":{{"id":"{msg}","model":"claude-sonnet-4-5-20250929","content":[{blocks}],"usage":{{"input_tokens":10,"output_tokens":20,"speed":"standard"}}}}}}"#
        )
    };
    let lines = [
        // Typed command with arguments: only the name is kept.
        format!(
            r#"{{"type":"user",{base},"uuid":"u1","timestamp":"2026-01-05T09:00:00Z","message":{{"role":"user","content":"<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>secret-arg</command-args>"}}}}"#
        ),
        // A skill loaded into a subagent arrives as a hidden command: a skill, not a command.
        format!(
            r#"{{"type":"user","sessionId":"s1","cwd":"/Users/me/code/app","isSidechain":true,"agentId":"a1","isMeta":true,"uuid":"u2","timestamp":"2026-01-05T09:00:01Z","message":{{"role":"user","content":[{{"type":"text","text":"<command-name>ios-hig</command-name><skill-format>true</skill-format> skill body"}}]}}}}"#
        ),
        req(
            "m1",
            "2026-01-05T09:00:02Z",
            "main",
            "",
            r#"{"type":"tool_use","id":"t1","name":"Skill","input":{"skill":"check","args":"secret"}},{"type":"tool_use","id":"t2","name":"Agent","input":{"subagent_type":"ios-dev","prompt":"secret"}},{"type":"tool_use","id":"t3","name":"mcp__claude_ai_Supabase__execute_sql","input":{}}"#,
        ),
        // Same request split over a second line: counts once.
        req("m1", "2026-01-05T09:00:03Z", "main", "", r#"{"type":"text","text":"x"}"#),
        req("m2", "2026-01-05T09:01:00Z", "main", r#","effort":"max""#, r#"{"type":"text","text":"x"}"#),
        req("m3", "2026-01-05T09:02:00Z", "feat/login", "", r#"{"type":"text","text":"x"}"#),
        req("m4", "2026-01-05T09:03:00Z", "bad branch name", "", r#"{"type":"text","text":"x"}"#),
        req("m5", "2026-01-05T09:03:10Z", "/Users/me/secret", "", r#"{"type":"tool_use","id":"t4","name":"Agent","input":{"subagent_type":"has spaces"}}"#),
        req("m6", "2026-01-05T09:03:20Z", "a/../b", "", r#"{"type":"text","text":"x"}"#),
        // A command tag pasted into a prompt is not a typed command.
        format!(
            r#"{{"type":"user",{base},"uuid":"u8","timestamp":"2026-01-05T09:03:30Z","message":{{"role":"user","content":"look at <command-name>/pasted</command-name>"}}}}"#
        ),
        format!(
            r#"{{"type":"system",{base},"subtype":"stop_hook_summary","uuid":"u3","timestamp":"2026-01-05T09:04:00Z","hookCount":2,"hookInfos":[{{"command":"/secret/path.sh"}}],"hookErrors":["boom"],"failedHookErrorIndexes":[]}}"#
        ),
        format!(
            r#"{{"type":"attachment",{base},"uuid":"u4","timestamp":"2026-01-05T09:05:00Z","attachment":{{"type":"hook_success","hookEvent":"PostToolUse","exitCode":0,"command":"/secret/path.sh"}}}}"#
        ),
        // Same hook run, its extra context: not a second run.
        format!(
            r#"{{"type":"attachment",{base},"uuid":"u5","timestamp":"2026-01-05T09:05:00Z","attachment":{{"type":"hook_additional_context","hookEvent":"PostToolUse"}}}}"#
        ),
        // Stop hooks come from the summary only.
        format!(
            r#"{{"type":"attachment",{base},"uuid":"u6","timestamp":"2026-01-05T09:05:01Z","attachment":{{"type":"hook_success","hookEvent":"Stop","exitCode":0}}}}"#
        ),
        format!(
            r#"{{"type":"attachment",{base},"uuid":"u7","timestamp":"2026-01-05T09:05:02Z","attachment":{{"type":"hook_non_blocking_error","hookEvent":"PreToolUse","exitCode":1}}}}"#
        ),
        "not json".to_string(),
    ]
    .join("\n");
    fs::write(proj.join("s1.jsonl"), &lines).unwrap();
    // A resumed session copies the lines into a new file.
    fs::write(proj.join("s1-resumed.jsonl"), &lines).unwrap();

    let srcs = discover(
        false,
        &[DirSetting {
            path: root.to_string_lossy().into(),
            label: Some("work".into()),
        }],
        &[],
    );
    let local = Scanner::default().scan(
        "mac",
        &srcs,
        &Resolver::new(&ProfileSettings::default(), &[]),
    );
    assert_eq!(local.sessions.len(), 1);
    let s = &local.sessions[0];
    let f = &s.features;
    let map = |pairs: &[(&str, u64)]| {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), *v))
            .collect::<std::collections::BTreeMap<_, _>>()
    };
    assert_eq!(f.skills, map(&[("check", 1), ("ios-hig", 1)]));
    assert_eq!(f.commands, map(&[("model", 1)]));
    assert_eq!(f.agents, map(&[("ios-dev", 1), ("other", 1)]));
    assert_eq!(f.mcp, map(&[("claude_ai_Supabase", 1)]));
    assert_eq!(
        f.hooks,
        map(&[("PostToolUse", 1), ("PreToolUse", 1), ("Stop", 2)])
    );
    assert_eq!(f.hooks_failed, map(&[("PreToolUse", 1), ("Stop", 1)]));
    assert_eq!(f.effort, map(&[("max", 1), ("medium", 5)]));
    assert!(f.speed.is_empty(), "standard speed is not stored");
    assert_eq!(
        s.git_branch, "main",
        "two requests on main, one on feat/login"
    );

    let json = serde_json::to_string(s).unwrap();
    for secret in [
        "secret",
        "/secret/path.sh",
        "boom",
        "bad branch",
        "pasted",
        "has spaces",
        "..",
    ] {
        assert!(!json.contains(secret), "{secret} leaked");
    }
    // Old sync caches without the new fields still load.
    let old = r#"{"machine":"m","tool":"claude-code","account":"a","project":"p","project_path":"","session_id":"s","start":0,"end":0,"tool_calls":{}}"#;
    let s: tokenusage_core::model::Session = serde_json::from_str(old).unwrap();
    assert!(s.git_branch.is_empty() && s.features == Default::default());
}

#[test]
fn session_titles_are_read_and_a_typed_one_wins() {
    let root = tmp("titles");
    let proj = root.join("projects").join("-Users-me-code-app");
    fs::create_dir_all(&proj).unwrap();
    let text = r#"{"type":"text","text":"hi"}"#;
    let lines = [
        r#"{"type":"ai-title","sessionId":"s1","aiTitle":"First guess"}"#.to_string(),
        claude_line("m1", "r1", "2026-01-05T09:00:05Z", text),
        "{\"type\":\"custom-title\",\"sessionId\":\"s1\",\"customTitle\":\"Fix\\n  the login\"}"
            .to_string(),
        r#"{"type":"ai-title","sessionId":"s1","aiTitle":"Later guess"}"#.to_string(),
        r#"{"type":"ai-title","sessionId":"s1","aiTitle":7}"#.to_string(),
    ];
    fs::write(proj.join("s1.jsonl"), lines.join("\n")).unwrap();
    let srcs = discover(
        false,
        &[DirSetting {
            path: root.to_string_lossy().into(),
            label: Some("me@example.com".into()),
        }],
        &[],
    );
    let local = Scanner::default().scan(
        "pc",
        &srcs,
        &Resolver::new(&ProfileSettings::default(), &[]),
    );
    assert_eq!(local.sessions.len(), 1);
    assert_eq!(local.sessions[0].name, "Fix the login");
}

#[test]
fn codex_titles_come_from_its_index() {
    let root = tmp("codex-titles");
    let dir = root.join("sessions/2026/01/05");
    fs::create_dir_all(&dir).unwrap();
    let log = [
        r#"{"timestamp":"2026-01-05T09:00:00Z","type":"session_meta","payload":{"id":"c1","cwd":"/Users/me/code/app"}}"#,
        r#"{"timestamp":"2026-01-05T09:00:05Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":5,"reasoning_output_tokens":0,"total_tokens":15},"last_token_usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":5,"reasoning_output_tokens":0,"total_tokens":15}}}}"#,
    ];
    fs::write(dir.join("rollout-c1.jsonl"), log.join("\n")).unwrap();
    let index = [
        r#"{"id":"c1","thread_name":"Old name","updated_at":"2026-01-05T09:00:00Z"}"#,
        "not json",
        r#"{"id":"c1","thread_name":"New name","updated_at":"2026-01-05T10:00:00Z"}"#,
    ];
    fs::write(root.join("session_index.jsonl"), index.join("\n")).unwrap();
    let local = scan_codex(&root);
    assert_eq!(local.sessions.len(), 1);
    assert_eq!(local.sessions[0].name, "New name");
}
