use mycode_core::model::Tool;
use mycode_core::profiles::{LoginEvent, ProfileSettings, Rule, RuleKind};
use mycode_core::{sources::discover, DirSetting, Resolver, Scanner};
use std::fs;
use std::path::PathBuf;

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("mycode-test-{name}-{}", std::process::id()));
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

fn scan_codex(root: &std::path::Path) -> mycode_core::Local {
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
    use mycode_core::model::LimitKind;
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
    use mycode_core::limits::{read_claude_snapshot, SNAPSHOT_FILE};
    use mycode_core::model::LimitKind;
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
    use mycode_core::limits::{hook_state, set_hook, HookState};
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
fn history_keeps_deleted_logs_without_double_counting() {
    use mycode_core::history;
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
