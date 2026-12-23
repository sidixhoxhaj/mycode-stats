//! Local history (ADR 0020): this machine's usage, kept after the tools delete old logs.
//!
//! The logs stay the source of truth. Saved history only fills project-hours that have nothing left
//! in the logs: Claude Code copies earlier lines into a new file on resume, with their old times,
//! so a deleted session and its resumed copy land in the same project-hour and are never both
//! counted. Only the fields sync sends are kept: no full paths, and cost is computed, never stored.

use crate::model::{Record, Session, Tool};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// The saved history file.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct History {
    #[serde(default)]
    pub records: Vec<Record>,
    #[serde(default)]
    pub sessions: Vec<Session>,
}

/// What the logs and the saved history give together.
pub struct Merged {
    pub records: Vec<Record>,
    pub sessions: Vec<Session>,
    /// Records that came only from saved history (their logs are gone).
    pub from_history: usize,
    /// Start of the earliest hour in the result (0 if empty).
    pub since: i64,
}

/// Merges a fresh scan of this machine with its saved history. `machine` is the current name;
/// kept rows take it, so renaming the machine doesn't split its history.
pub fn merge(
    saved: &History,
    records: Vec<Record>,
    sessions: Vec<Session>,
    machine: &str,
) -> Merged {
    let covered: HashSet<(Tool, &str, i64)> = records
        .iter()
        .map(|r| (r.tool, r.project.as_str(), r.hour))
        .collect();
    let kept: Vec<Record> = saved
        .records
        .iter()
        .filter(|r| !covered.contains(&(r.tool, r.project.as_str(), r.hour)))
        .cloned()
        .collect();
    let from_history = kept.len();

    let live_sessions: HashSet<(Tool, &str)> = sessions
        .iter()
        .map(|s| (s.tool, s.session_id.as_str()))
        .collect();
    let kept_ids: HashSet<(Tool, &str)> = kept
        .iter()
        .map(|r| (r.tool, r.session_id.as_str()))
        .collect();
    let kept_sessions: Vec<Session> = saved
        .sessions
        .iter()
        .filter(|s| {
            let k = (s.tool, s.session_id.as_str());
            !live_sessions.contains(&k) && kept_ids.contains(&k)
        })
        .cloned()
        .collect();

    let mut all_records = records;
    all_records.extend(kept.into_iter().map(|mut r| {
        r.machine = machine.to_string();
        r
    }));
    let mut all_sessions = sessions;
    all_sessions.extend(kept_sessions.into_iter().map(|mut s| {
        s.machine = machine.to_string();
        s
    }));
    let since = all_records.iter().map(|r| r.hour).min().unwrap_or(0);
    Merged {
        records: all_records,
        sessions: all_sessions,
        from_history,
        since,
    }
}

/// The history to save after a merge: everything, with cost cleared.
pub fn to_save(records: &[Record], sessions: &[Session]) -> History {
    History {
        records: records
            .iter()
            .map(|r| Record {
                cost: 0.0,
                ..r.clone()
            })
            .collect(),
        // Full paths and session titles never leave the logs; the folder name is enough.
        sessions: sessions
            .iter()
            .map(|s| Session {
                project_path: String::new(),
                name: String::new(),
                ..s.clone()
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Tokens;

    fn rec(session: &str, project: &str, hour: i64, input: u64) -> Record {
        Record {
            machine: "old-name".into(),
            tool: Tool::ClaudeCode,
            account: "a@example.com".into(),
            profile: String::new(),
            project: project.into(),
            model: "claude-x".into(),
            session_id: session.into(),
            subagent: false,
            hour,
            tokens: Tokens {
                input,
                ..Default::default()
            },
            requests: 1,
            cost: 1.5,
        }
    }

    fn ses(id: &str) -> Session {
        Session {
            machine: "old-name".into(),
            tool: Tool::ClaudeCode,
            account: "a@example.com".into(),
            profile: String::new(),
            project: "p".into(),
            project_path: "/x/p".into(),
            session_id: id.into(),
            name: "Secret plan".into(),
            start: 0,
            end: 0,
            tool_calls: Default::default(),
            git_branch: String::new(),
            features: Default::default(),
        }
    }

    fn total(m: &Merged) -> u64 {
        m.records.iter().map(|r| r.tokens.input).sum()
    }

    #[test]
    fn keeps_sessions_whose_logs_are_gone() {
        let saved = to_save(
            &[rec("old", "p", 0, 10), rec("new", "p", 7200, 5)],
            &[ses("old"), ses("new")],
        );
        let m = merge(
            &saved,
            vec![rec("new", "p", 7200, 5)],
            vec![ses("new")],
            "mac",
        );
        assert_eq!(total(&m), 15);
        assert_eq!(m.from_history, 1);
        assert_eq!(m.sessions.len(), 2);
        assert_eq!(m.since, 0);
        assert!(m
            .records
            .iter()
            .all(|r| r.machine != "old-name" || r.session_id == "new"));
    }

    #[test]
    fn logs_win_where_they_still_exist() {
        // A parser fix changed the count: the logs, not the saved number, are used.
        let saved = to_save(&[rec("s", "p", 0, 10)], &[ses("s")]);
        let m = merge(&saved, vec![rec("s", "p", 0, 12)], vec![ses("s")], "mac");
        assert_eq!(total(&m), 12);
        assert_eq!(m.from_history, 0);
        assert_eq!(m.sessions.len(), 1);
    }

    #[test]
    fn resumed_copy_is_not_counted_twice() {
        // Session "a" was deleted; "b" resumed it and holds a copy of its lines at the same hour.
        let saved = to_save(&[rec("a", "p", 0, 10)], &[ses("a")]);
        let m = merge(
            &saved,
            vec![rec("b", "p", 0, 10), rec("b", "p", 3600, 4)],
            vec![ses("b")],
            "mac",
        );
        assert_eq!(total(&m), 14);
        assert_eq!(m.sessions.len(), 1);
    }

    #[test]
    fn other_projects_in_the_same_hour_are_kept() {
        let saved = to_save(&[rec("a", "p", 0, 10)], &[ses("a")]);
        let m = merge(&saved, vec![rec("b", "q", 0, 3)], vec![], "mac");
        assert_eq!(total(&m), 13);
    }

    #[test]
    fn cost_full_paths_and_titles_are_never_saved() {
        let saved = to_save(&[rec("a", "p", 0, 10)], &[ses("a")]);
        assert!(saved.records.iter().all(|r| r.cost == 0.0));
        assert!(saved.sessions.iter().all(|s| s.project_path.is_empty()));
        assert!(saved.sessions.iter().all(|s| s.name.is_empty()));
    }

    #[test]
    fn empty_history_changes_nothing() {
        let m = merge(
            &History::default(),
            vec![rec("a", "p", 3600, 1)],
            vec![ses("a")],
            "mac",
        );
        assert_eq!(m.records.len(), 1);
        assert_eq!(m.from_history, 0);
        assert_eq!(m.since, 3600);
    }
}
