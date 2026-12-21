//! Insights: fixed rules over the parsed steps of local logs that find habits that waste tokens,
//! and how much of this machine's usage they took (docs/INSIGHTS.md, ADR 0022).
//!
//! Everything here lives in memory. Steps and cases never reach disk, logs or Supabase.

use crate::model::{Insight, InsightCase, InsightKind, Tokens, Tool};
use crate::parse::{FileParse, Step, StepKind};
use crate::pricing::{Price, Pricing};
use crate::project_name;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

// ---- limits: starting points, to adjust after looking at real results ----

pub const WINDOW_DAYS: i64 = 30;
/// % of usage. Rows below this are hidden.
pub const MIN_SHARE: f64 = 0.1;
pub const LONG_CONTEXT: u64 = 200_000;
pub const BREAK_SECS: i64 = 3600;
/// A fresh session's own size.
pub const BASE_CONTEXT: u64 = 20_000;
pub const HUGE_OUTPUT_CHARS: u64 = 12_000;
pub const KEPT_OUTPUT_TOKENS: u64 = 1_000;
pub const INSTRUCTIONS_LINES: usize = 200;
pub const CHEAPER_MODEL: &str = "claude-sonnet-5-5";
pub const MIN_REPEATED_READS: u64 = 3;
pub const MIN_HUGE_OUTPUTS: usize = 3;
pub const MIN_FAILS: usize = 3;
pub const MIN_LOOP_RUNS: usize = 5;
pub const BREAK_MIN_WRITE: u64 = 50_000;
pub const MIN_AGENT_RUNS: usize = 3;
pub const MIN_AGENTS: usize = 4;
pub const SMALL_MAX_REQUESTS: usize = 5;
pub const SMALL_MAX_LINES: u32 = 10;
pub const MIN_SMALL_SESSIONS: usize = 5;
pub const PROMPT_MIN_WORDS: u32 = 8;
pub const PROMPT_MIN_TIMES: usize = 5;
pub const PROMPT_MIN_SESSIONS: usize = 3;
pub const PROMPT_KEPT_TOKENS: u64 = 50;
pub const MIN_LONG_REQUESTS: usize = 10;
const MAX_CASES: usize = 5;
const IMPORT_DEPTH: usize = 5;
/// Instruction files bigger than this are skipped.
const MAX_INSTRUCTIONS_BYTES: u64 = 1_000_000;

const BUILD_DIRS: &[&str] = &[
    "node_modules",
    "dist",
    "build",
    "target",
    ".next",
    "out",
    "coverage",
];
const BUILD_FILES: &[&str] = &[
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "Cargo.lock",
];
const AGENT_READ_TOOLS: &[&str] = &["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch"];

/// One parsed log file, as the scanner hands it over.
pub struct LogFile {
    pub tool: Tool,
    /// The config folder it came from. Dedupe keys are per folder.
    pub root: String,
    pub parse: Arc<FileParse>,
}

// ---------- chains ----------

struct Req {
    /// `root|dedupe key`.
    key: String,
    ts: i64,
    model: String,
    tokens: Tokens,
    ctx: u64,
    price: Option<Price>,
    cost: f64,
    /// Owned (first file with this key) and inside the window: only these count as waste.
    counts: bool,
    /// Index into the chain's steps.
    step: usize,
    /// Stretch id: goes up at every compaction.
    stretch: usize,
}

#[derive(Clone, Copy)]
struct ResultInfo {
    tokens: u64,
    chars: u64,
    error: Option<u64>,
    step: usize,
}

/// The requests of one file for one agent, in file order.
struct Chain<'a> {
    tool: Tool,
    project: String,
    cwd: &'a str,
    /// `root|session id`.
    session: String,
    agent: Option<&'a str>,
    agent_types: &'a HashMap<String, String>,
    steps: Vec<&'a Step>,
    reqs: Vec<Req>,
    /// For each step: the first request after it.
    next_req: Vec<Option<usize>>,
    /// For each step: the last request before it.
    prev_req: Vec<Option<usize>>,
    results: HashMap<&'a str, ResultInfo>,
}

impl Chain<'_> {
    fn claude(&self) -> bool {
        self.tool == Tool::ClaudeCode
    }
    fn main(&self) -> bool {
        self.agent.is_none()
    }
}

fn context(t: &Tokens) -> u64 {
    // Codex: cache writes are 0, so this is input + cached input after the conversion.
    t.input + t.cache_read + t.cache_write_5m + t.cache_write_1h
}

fn build<'a>(files: &'a [LogFile], pricing: &Pricing, now: i64) -> Vec<Chain<'a>> {
    let since = now - WINDOW_DAYS * 86400;
    let mut owned: HashSet<String> = HashSet::new();
    let mut prices: HashMap<String, Option<Price>> = HashMap::new();
    let mut chains = Vec::new();
    for f in files {
        let p = &*f.parse;
        let mut order: Vec<Option<&str>> = Vec::new();
        let mut by: HashMap<Option<&str>, Vec<&Step>> = HashMap::new();
        for s in &p.steps {
            let a = s.agent.as_deref();
            by.entry(a)
                .or_insert_with(|| {
                    order.push(a);
                    Vec::new()
                })
                .push(s);
        }
        for agent in order {
            let steps = by.remove(&agent).unwrap_or_default();
            let mut reqs: Vec<Req> = Vec::new();
            let mut stretch = 0;
            let mut compacted = false;
            for (i, s) in steps.iter().enumerate() {
                match &s.kind {
                    StepKind::Compact => compacted = true,
                    StepKind::Request { key, model, tokens } => {
                        let ctx = context(tokens);
                        if let Some(prev) = reqs.last() {
                            // No marker, but the context more than halved: treat it as one.
                            if compacted || ctx * 2 < prev.ctx {
                                stretch += 1;
                            }
                        }
                        compacted = false;
                        let price = *prices
                            .entry(model.clone())
                            .or_insert_with(|| pricing.lookup(model).0);
                        let key = format!("{}|{key}", f.root);
                        let first = owned.insert(key.clone());
                        reqs.push(Req {
                            key,
                            ts: s.ts,
                            model: model.clone(),
                            tokens: *tokens,
                            ctx,
                            price,
                            cost: price.map(|p| p.cost(tokens)).unwrap_or(0.0),
                            counts: first && s.ts >= since,
                            step: i,
                            stretch,
                        });
                    }
                    _ => {}
                }
            }
            let n = steps.len();
            let mut req_at = vec![None; n];
            for (r, q) in reqs.iter().enumerate() {
                req_at[q.step] = Some(r);
            }
            let mut prev_req = vec![None; n];
            let mut last = None;
            for i in 0..n {
                prev_req[i] = last;
                if req_at[i].is_some() {
                    last = req_at[i];
                }
            }
            let mut next_req = vec![None; n];
            let mut nxt = None;
            for i in (0..n).rev() {
                next_req[i] = nxt;
                if req_at[i].is_some() {
                    nxt = req_at[i];
                }
            }
            // Tokens in a tool result: chars / 4, but never more than the context grew between the
            // request before and the one after. Results that arrive together split it by size.
            let mut together: HashMap<(Option<usize>, Option<usize>), u64> = HashMap::new();
            for (i, s) in steps.iter().enumerate() {
                if let StepKind::Result { chars, .. } = &s.kind {
                    *together.entry((prev_req[i], next_req[i])).or_default() += chars;
                }
            }
            let mut results = HashMap::new();
            for (i, s) in steps.iter().enumerate() {
                let StepKind::Result { id, chars, error } = &s.kind else {
                    continue;
                };
                let growth = match (prev_req[i], next_req[i]) {
                    (_, None) => 0,
                    (None, Some(nx)) => reqs[nx].ctx,
                    (Some(pv), Some(nx)) => reqs[nx].ctx.saturating_sub(reqs[pv].ctx),
                };
                let sum = together
                    .get(&(prev_req[i], next_req[i]))
                    .copied()
                    .unwrap_or(0)
                    .max(1);
                let share = (growth as u128 * *chars as u128 / sum as u128) as u64;
                results.insert(
                    id.as_str(),
                    ResultInfo {
                        tokens: (chars / 4).min(share),
                        chars: *chars,
                        error: *error,
                        step: i,
                    },
                );
            }
            chains.push(Chain {
                tool: f.tool,
                project: project_name(&p.cwd),
                cwd: &p.cwd,
                session: format!("{}|{}", f.root, p.session),
                agent,
                agent_types: &p.agent_types,
                steps,
                reqs,
                next_req,
                prev_req,
                results,
            });
        }
    }
    chains
}

// ---------- findings and claims ----------

/// One thing a rule found, with the waste it claims per request.
struct Finding {
    kind: InsightKind,
    tool: Tool,
    project: String,
    label: String,
    tokens: u64,
    /// Adds up to the insight's `count`.
    count: u64,
    /// The case's own number (tries, minutes away…).
    case_count: u64,
    amount: u64,
    at: i64,
    big: Option<&'static str>,
    /// (request key, USD).
    claims: Vec<(String, f64)>,
    granted: f64,
}

impl Finding {
    fn new(kind: InsightKind, c: &Chain, at: i64) -> Self {
        Finding {
            kind,
            tool: c.tool,
            project: c.project.clone(),
            label: String::new(),
            tokens: 0,
            count: 1,
            case_count: 1,
            amount: 0,
            at,
            big: None,
            claims: Vec::new(),
            granted: 0.0,
        }
    }
    fn label(mut self, l: impl Into<String>) -> Self {
        self.label = l.into();
        self
    }
    fn tokens(mut self, t: u64) -> Self {
        self.tokens = t;
        self
    }
}

fn write_price(tool: Tool, r: &Req) -> f64 {
    r.price
        .map(|p| {
            if tool == Tool::Codex {
                p.input
            } else if r.tokens.cache_write_1h > 0 {
                p.cache_write_1h
            } else {
                p.cache_write_5m
            }
        })
        .unwrap_or(0.0)
}

fn read_price(r: &Req) -> f64 {
    r.price.map(|p| p.cache_read).unwrap_or(0.0)
}

/// `n` tokens added just before request `i`: written to the cache once, then read again by every
/// later request in the same stretch.
fn carry(c: &Chain, i: usize, n: u64, out: &mut Vec<(String, f64)>) {
    if n == 0 {
        return;
    }
    let first = &c.reqs[i];
    if first.counts {
        out.push((first.key.clone(), n as f64 * write_price(c.tool, first)));
    }
    for r in c.reqs[i + 1..]
        .iter()
        .take_while(|r| r.stretch == first.stretch)
    {
        if r.counts {
            out.push((r.key.clone(), n as f64 * read_price(r)));
        }
    }
}

fn full_cost(r: &Req, out: &mut Vec<(String, f64)>) {
    if r.counts {
        out.push((r.key.clone(), r.cost));
    }
}

fn big_family(model: &str) -> Option<&'static str> {
    let m = model.to_lowercase();
    if m.contains("fable") {
        Some("Fable")
    } else if m.contains("opus") {
        Some("Opus")
    } else {
        None
    }
}

/// The big model family most requests used, if most did.
fn mostly_big(reqs: &[&Req]) -> Option<&'static str> {
    let mut n: HashMap<&'static str, usize> = HashMap::new();
    for r in reqs {
        if let Some(f) = big_family(&r.model) {
            *n.entry(f).or_default() += 1;
        }
    }
    let (fam, k) = n.into_iter().max_by_key(|(_, k)| *k)?;
    (k * 2 > reqs.len()).then_some(fam)
}

fn cheaper_saving(r: &Req, cheaper: Option<Price>, out: &mut Vec<(String, f64)>) {
    if let (true, Some(p)) = (r.counts, cheaper) {
        let save = r.cost - p.cost(&r.tokens);
        if save > 0.0 {
            out.push((r.key.clone(), save));
        }
    }
}

/// Path relative to the project folder, with `/`, for showing on this device. A file outside the
/// project shows as `…/name`, with its build folder if it has one (`…/node_modules/x.js`), never
/// its full path.
fn rel_path(cwd: &str, path: &str) -> String {
    let p = path.replace('\\', "/");
    let c = cwd.replace('\\', "/");
    let c = c.trim_end_matches('/');
    match p.strip_prefix(c) {
        Some(rest) if !c.is_empty() && rest.starts_with('/') => rest[1..].to_string(),
        _ => {
            let parts: Vec<&str> = p.split('/').filter(|s| !s.is_empty()).collect();
            let name = parts.last().copied().unwrap_or("");
            match parts
                .iter()
                .rev()
                .skip(1)
                .copied()
                .find(|d| BUILD_DIRS.contains(d))
            {
                Some(dir) => format!("…/{dir}/{name}"),
                None => format!("…/{name}"),
            }
        }
    }
}

pub fn is_build_file(path: &str) -> bool {
    let parts: Vec<&str> = path.split(['/', '\\']).filter(|s| !s.is_empty()).collect();
    let Some(name) = parts.last() else {
        return false;
    };
    parts[..parts.len() - 1]
        .iter()
        .any(|d| BUILD_DIRS.contains(d))
        || BUILD_FILES.contains(name)
        || name.ends_with(".min.js")
        || name.ends_with(".map")
}

/// Bash an agent may run and still count as a simple lookup: searches, listings and tests.
fn lookup_command(label: &str) -> bool {
    let mut w = label.split(' ');
    let a = w.next().unwrap_or("");
    let b = w.next().unwrap_or("");
    matches!(
        a,
        "grep"
            | "rg"
            | "find"
            | "fd"
            | "ls"
            | "cat"
            | "head"
            | "tail"
            | "wc"
            | "tree"
            | "pwd"
            | "which"
            | "pytest"
            | "jest"
            | "vitest"
    ) || (a == "git" && matches!(b, "status" | "log" | "diff" | "show" | "grep" | "blame"))
        || b.contains("test")
}

fn short_model(m: &str) -> String {
    let m = m.trim_start_matches("claude-");
    match m.rsplit_once('-') {
        Some((head, date)) if date.len() == 8 && date.chars().all(|c| c.is_ascii_digit()) => {
            head.to_string()
        }
        _ => m.to_string(),
    }
}

// ---------- rules, in claim order (section 6) ----------

/// 1. Generated files read into the session.
fn build_files(chains: &[Chain]) -> Vec<Finding> {
    let mut out = Vec::new();
    for c in chains.iter().filter(|c| c.claude()) {
        for s in &c.steps {
            let StepKind::Read { id, path, .. } = &s.kind else {
                continue;
            };
            if !is_build_file(path) {
                continue;
            }
            let Some(res) = c.results.get(id.as_str()) else {
                continue;
            };
            let Some(i) = c.next_req[res.step] else {
                continue;
            };
            if !c.reqs[i].counts || res.error.is_some() {
                continue;
            }
            let mut f = Finding::new(InsightKind::BuildFiles, c, s.ts)
                .label(rel_path(c.cwd, path))
                .tokens(res.tokens);
            carry(c, i, res.tokens, &mut f.claims);
            out.push(f);
        }
    }
    out
}

/// 2. The same file and range read again in one stretch, with no edit to it in between.
fn repeated_reads(chains: &[Chain]) -> Vec<Finding> {
    let mut out: Vec<Finding> = Vec::new();
    for c in chains.iter().filter(|c| c.claude()) {
        let mut seen: HashSet<(&str, Option<(u64, u64)>)> = HashSet::new();
        let mut stretch = 0;
        for (i, s) in c.steps.iter().enumerate() {
            if let Some(r) = c.prev_req[i] {
                if c.reqs[r].stretch != stretch {
                    stretch = c.reqs[r].stretch;
                    seen.clear();
                }
            }
            match &s.kind {
                StepKind::Compact => seen.clear(),
                StepKind::Edit { path, .. } => seen.retain(|(p, _)| *p != path.as_str()),
                StepKind::Read { id, path, range } => {
                    let Some(res) = c.results.get(id.as_str()) else {
                        continue;
                    };
                    if res.error.is_some() {
                        continue;
                    }
                    if seen.insert((path.as_str(), *range)) {
                        continue;
                    }
                    let Some(n) = c.next_req[res.step] else {
                        continue;
                    };
                    if !c.reqs[n].counts {
                        continue;
                    }
                    let mut f = Finding::new(InsightKind::RepeatedReads, c, s.ts)
                        .label(rel_path(c.cwd, path))
                        .tokens(res.tokens);
                    carry(c, n, res.tokens, &mut f.claims);
                    out.push(f);
                }
                _ => {}
            }
        }
    }
    let mut per: HashMap<(Tool, String), u64> = HashMap::new();
    for f in &out {
        *per.entry((f.tool, f.project.clone())).or_default() += f.count;
    }
    out.retain(|f| per[&(f.tool, f.project.clone())] >= MIN_REPEATED_READS);
    out
}

/// 3. Command output of `HUGE_OUTPUT_CHARS` or more, kept in the session.
fn huge_output(chains: &[Chain]) -> Vec<Finding> {
    let mut out: Vec<Finding> = Vec::new();
    for c in chains.iter().filter(|c| c.claude()) {
        for s in &c.steps {
            let StepKind::Command { id, label, .. } = &s.kind else {
                continue;
            };
            let Some(res) = c.results.get(id.as_str()) else {
                continue;
            };
            if res.chars < HUGE_OUTPUT_CHARS {
                continue;
            }
            let Some(n) = c.next_req[res.step] else {
                continue;
            };
            if !c.reqs[n].counts {
                continue;
            }
            let mut f = Finding::new(InsightKind::HugeOutput, c, s.ts)
                .label(label.clone())
                .tokens(res.tokens);
            carry(
                c,
                n,
                res.tokens.saturating_sub(KEPT_OUTPUT_TOKENS),
                &mut f.claims,
            );
            out.push(f);
        }
    }
    let mut per: HashMap<(Tool, String), usize> = HashMap::new();
    for f in &out {
        *per.entry((f.tool, f.project.clone())).or_default() += 1;
    }
    out.retain(|f| per[&(f.tool, f.project.clone())] >= MIN_HUGE_OUTPUTS);
    out
}

/// 4. The same command failing with the same error 3+ times in a row.
fn failing_command(chains: &[Chain]) -> Vec<Finding> {
    let mut out = Vec::new();
    for c in chains.iter().filter(|c| c.claude()) {
        // (command hash, error hash, label, requests that made each try, first ts)
        let mut streak: Option<(u64, u64, &str, Vec<Option<usize>>, i64)> = None;
        let close = |st: Option<(u64, u64, &str, Vec<Option<usize>>, i64)>,
                     out: &mut Vec<Finding>| {
            let Some((_, _, label, tries, at)) = st else {
                return;
            };
            if tries.len() < MIN_FAILS {
                return;
            }
            let mut f = Finding::new(InsightKind::FailingCommand, c, at).label(label);
            f.count = tries.len() as u64;
            f.case_count = f.count;
            let mut done = HashSet::new();
            for r in tries[MIN_FAILS - 1..].iter().flatten() {
                if done.insert(*r) {
                    f.tokens += c.reqs[*r].tokens.total();
                    full_cost(&c.reqs[*r], &mut f.claims);
                }
            }
            out.push(f);
        };
        for (i, s) in c.steps.iter().enumerate() {
            let StepKind::Command { id, label, hash } = &s.kind else {
                continue;
            };
            let Some(res) = c.results.get(id.as_str()) else {
                continue;
            };
            match res.error {
                Some(e) => {
                    let same = matches!(&streak, Some((h, er, ..)) if h == hash && *er == e);
                    if same {
                        if let Some(st) = streak.as_mut() {
                            st.3.push(c.prev_req[i]);
                        }
                    } else {
                        close(streak.take(), &mut out);
                        streak = Some((*hash, e, label.as_str(), vec![c.prev_req[i]], s.ts));
                    }
                }
                None => {
                    if matches!(&streak, Some((h, ..)) if h == hash) {
                        close(streak.take(), &mut out);
                    }
                }
            }
        }
        close(streak.take(), &mut out);
    }
    out
}

/// 5. The same prompt sent 5+ times at a steady interval: a loop. Runs that changed nothing.
/// Also returns the loop prompts, so rule 12 skips them.
fn loop_while_away(chains: &[Chain]) -> (Vec<Finding>, HashSet<u64>) {
    let mut out = Vec::new();
    let mut loops = HashSet::new();
    for c in chains.iter().filter(|c| c.claude() && c.main()) {
        let prompts: Vec<(usize, u64, i64)> = c
            .steps
            .iter()
            .enumerate()
            .filter_map(|(i, s)| match s.kind {
                StepKind::Prompt { hash, .. } => Some((i, hash, s.ts)),
                _ => None,
            })
            .collect();
        let mut a = 0;
        while a < prompts.len() {
            let mut b = a + 1;
            while b < prompts.len() && prompts[b].1 == prompts[a].1 {
                b += 1;
            }
            let run = &prompts[a..b];
            if run.len() >= MIN_LOOP_RUNS && steady(run) {
                loops.insert(run[0].1);
                let mut f = Finding::new(InsightKind::LoopWhileAway, c, run[0].2);
                f.count = 0;
                for (k, p) in run.iter().enumerate() {
                    let end = prompts.get(a + k + 1).map(|q| q.0).unwrap_or(c.steps.len());
                    let range = p.0..end;
                    let edited = c.steps[range.clone()]
                        .iter()
                        .any(|s| matches!(s.kind, StepKind::Edit { .. }));
                    if edited {
                        continue;
                    }
                    f.count += 1;
                    for r in c.reqs.iter().filter(|r| range.contains(&r.step)) {
                        f.tokens += r.tokens.total();
                        full_cost(r, &mut f.claims);
                    }
                }
                f.case_count = f.count;
                if f.count > 0 {
                    out.push(f);
                }
            }
            a = b;
        }
    }
    (out, loops)
}

/// 80% of the gaps within ±20% of the median gap.
fn steady(run: &[(usize, u64, i64)]) -> bool {
    let mut gaps: Vec<i64> = run.windows(2).map(|w| w[1].2 - w[0].2).collect();
    if gaps.is_empty() {
        return false;
    }
    gaps.sort_unstable();
    let med = gaps[gaps.len() / 2];
    if med <= 0 {
        return false;
    }
    let near = gaps.iter().filter(|g| (**g - med).abs() * 5 <= med).count();
    near * 5 >= gaps.len() * 4
}

/// 6. The model changed mid-session, so the whole session was written to the cache again.
fn model_switch(chains: &[Chain]) -> Vec<Finding> {
    let mut out = Vec::new();
    for c in chains.iter().filter(|c| c.claude()) {
        for w in c.reqs.windows(2) {
            let (p, r) = (&w[0], &w[1]);
            let written = r.tokens.cache_write_5m + r.tokens.cache_write_1h;
            if p.model == r.model
                || r.ts - p.ts >= BREAK_SECS
                || written < BASE_CONTEXT
                || p.stretch != r.stretch
                || !r.counts
            {
                continue;
            }
            let n = written.min(p.ctx);
            let mut f = Finding::new(InsightKind::ModelSwitch, c, r.ts)
                .label(format!(
                    "{} → {}",
                    short_model(&p.model),
                    short_model(&r.model)
                ))
                .tokens(n);
            f.claims
                .push((r.key.clone(), n as f64 * write_price(c.tool, r)));
            out.push(f);
        }
    }
    out
}

/// 7. Back after a break: the cache expired, so the whole session was written again.
fn break_return(chains: &[Chain]) -> Vec<Finding> {
    let mut out = Vec::new();
    for c in chains.iter().filter(|c| c.claude() && c.main()) {
        for w in c.reqs.windows(2) {
            let (p, r) = (&w[0], &w[1]);
            let written = r.tokens.cache_write_5m + r.tokens.cache_write_1h;
            let gap = r.ts - p.ts;
            if gap < BREAK_SECS
                || r.tokens.cache_read * 2 >= p.ctx
                || written < BREAK_MIN_WRITE
                || p.stretch != r.stretch
                || !r.counts
            {
                continue;
            }
            let n = written.min(p.ctx).saturating_sub(BASE_CONTEXT);
            let mut f = Finding::new(InsightKind::BreakReturn, c, r.ts).tokens(written.min(p.ctx));
            f.case_count = (gap / 60) as u64;
            f.claims
                .push((r.key.clone(), n as f64 * write_price(c.tool, r)));
            out.push(f);
        }
    }
    out
}

/// 8. Subagents on a big model that only looked things up.
fn agents_on_big_model(chains: &[Chain], cheaper: Option<Price>) -> Vec<Finding> {
    let mut found: Vec<(String, Finding)> = Vec::new();
    for c in chains.iter().filter(|c| c.claude()) {
        let Some(agent) = c.agent else {
            continue;
        };
        let reqs: Vec<&Req> = c.reqs.iter().collect();
        let Some(big) = mostly_big(&reqs) else {
            continue;
        };
        let simple = c.steps.iter().all(|s| match &s.kind {
            StepKind::Edit { .. } | StepKind::AgentStart { .. } => false,
            StepKind::OtherTool { name, .. } => AGENT_READ_TOOLS.contains(&name.as_str()),
            StepKind::Command { label, .. } => lookup_command(label),
            _ => true,
        });
        if !simple {
            continue;
        }
        let agent_type = c
            .agent_types
            .get(agent)
            .cloned()
            .unwrap_or_else(|| "agent".into());
        let at = reqs.first().map(|r| r.ts).unwrap_or(0);
        let mut f = Finding::new(InsightKind::AgentsOnBigModel, c, at).label(agent_type.clone());
        f.big = Some(big);
        for r in &reqs {
            f.tokens += r.tokens.total();
            cheaper_saving(r, cheaper, &mut f.claims);
        }
        found.push((agent_type, f));
    }
    let mut runs: HashMap<String, usize> = HashMap::new();
    for (t, _) in &found {
        *runs.entry(t.clone()).or_default() += 1;
    }
    found
        .into_iter()
        .filter(|(t, _)| runs[t] >= MIN_AGENT_RUNS)
        .map(|(_, f)| f)
        .collect()
}

/// Chains grouped by session, in first-seen order.
fn sessions<'c, 'a>(chains: &'c [Chain<'a>]) -> Vec<Vec<&'c Chain<'a>>> {
    let mut order: Vec<&str> = Vec::new();
    let mut by: HashMap<&str, Vec<&Chain>> = HashMap::new();
    for c in chains {
        by.entry(c.session.as_str())
            .or_insert_with(|| {
                order.push(c.session.as_str());
                Vec::new()
            })
            .push(c);
    }
    order.into_iter().filter_map(|s| by.remove(s)).collect()
}

fn edits<'a>(group: &[&Chain<'a>]) -> (HashSet<&'a str>, u32) {
    let mut files = HashSet::new();
    let mut lines = 0;
    for c in group {
        for s in &c.steps {
            if let StepKind::Edit { path, lines: l, .. } = &s.kind {
                files.insert(path.as_str());
                lines += l;
            }
        }
    }
    (files, lines)
}

/// 9. Many agents for a task that changed one or two files. A guess.
fn too_many_agents(chains: &[Chain]) -> Vec<Finding> {
    let mut out = Vec::new();
    for group in sessions(chains) {
        if !group.iter().all(|c| c.claude()) {
            continue;
        }
        let mut agents: Vec<&Chain> = group
            .iter()
            .copied()
            .filter(|c| !c.main() && !c.reqs.is_empty())
            .collect();
        let ids: HashSet<&str> = agents.iter().filter_map(|c| c.agent).collect();
        if ids.len() < MIN_AGENTS {
            continue;
        }
        let (files, _) = edits(&group);
        if files.is_empty() || files.len() > 2 {
            continue;
        }
        agents.sort_by_key(|c| c.reqs[0].ts);
        let lead = group
            .iter()
            .find(|c| c.main())
            .copied()
            .unwrap_or(agents[0]);
        let mut f = Finding::new(InsightKind::TooManyAgents, lead, agents[0].reqs[0].ts);
        f.amount = ids.len() as u64;
        f.case_count = f.amount;
        for c in &agents[1..] {
            f.tokens += c.reqs[0].tokens.total();
            full_cost(&c.reqs[0], &mut f.claims);
        }
        out.push(f);
    }
    out
}

/// 10. Short sessions on a big model that changed a few lines in one file. A guess.
fn small_edits_on_big_model(chains: &[Chain], cheaper: Option<Price>) -> Vec<Finding> {
    let mut out: Vec<Finding> = Vec::new();
    for group in sessions(chains) {
        if !group.iter().all(|c| c.claude() && c.main()) {
            continue;
        }
        let reqs: Vec<&Req> = group.iter().flat_map(|c| c.reqs.iter()).collect();
        if reqs.is_empty() || reqs.len() > SMALL_MAX_REQUESTS {
            continue;
        }
        let Some(big) = mostly_big(&reqs) else {
            continue;
        };
        let (files, lines) = edits(&group);
        if files.len() != 1 || lines > SMALL_MAX_LINES {
            continue;
        }
        let name = files
            .iter()
            .next()
            .map(|p| p.rsplit(['/', '\\']).next().unwrap_or_default().to_string())
            .unwrap_or_default();
        let mut f =
            Finding::new(InsightKind::SmallEditsOnBigModel, group[0], reqs[0].ts).label(name);
        f.big = Some(big);
        for r in &reqs {
            f.tokens += r.tokens.total();
            cheaper_saving(r, cheaper, &mut f.claims);
        }
        out.push(f);
    }
    let mut per: HashMap<(Tool, String), usize> = HashMap::new();
    for f in out.iter().filter(|f| !f.claims.is_empty()) {
        *per.entry((f.tool, f.project.clone())).or_default() += 1;
    }
    out.retain(|f| {
        per.get(&(f.tool, f.project.clone())).copied().unwrap_or(0) >= MIN_SMALL_SESSIONS
    });
    out
}

/// What the instructions file in a project folder weighs. Read only to count.
pub struct Instructions {
    pub lines: usize,
    pub chars: u64,
    /// (heading, characters under it), largest first.
    pub parts: Vec<(String, u64)>,
}

/// Lines and characters of `CLAUDE.md` / `AGENTS.md` in `cwd`, with the files it imports with `@`
/// (inside the project only, 5 levels at most, each file once). None when it isn't there.
pub fn read_instructions(cwd: &str, name: &str) -> Option<Instructions> {
    let root = Path::new(cwd);
    if cwd.is_empty() || !root.is_dir() {
        return None;
    }
    let root = root.canonicalize().ok()?;
    let file = root.join(name);
    if !file.is_file() {
        return None;
    }
    let mut acc = Instructions {
        lines: 0,
        chars: 0,
        parts: Vec::new(),
    };
    let mut visited = HashSet::new();
    read_part(&file, &root, 0, &mut visited, &mut acc);
    acc.parts.retain(|(_, c)| *c > 0);
    acc.parts.sort_by(|a, b| b.1.cmp(&a.1));
    Some(acc)
}

fn read_part(
    file: &Path,
    root: &Path,
    depth: usize,
    visited: &mut HashSet<std::path::PathBuf>,
    acc: &mut Instructions,
) {
    // Inside the project first (canonical, so symlinks can't lead out), then the rest.
    let Ok(real) = file.canonicalize() else {
        return;
    };
    if depth > IMPORT_DEPTH || !real.starts_with(root) || !visited.insert(real.clone()) {
        return;
    }
    let size = real.metadata().map(|m| m.is_file().then_some(m.len()));
    if !matches!(size, Ok(Some(n)) if n <= MAX_INSTRUCTIONS_BYTES) {
        return;
    }
    let Ok(text) = std::fs::read_to_string(&real) else {
        return;
    };
    let file_name = real
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    acc.parts.push((file_name, 0));
    let mut fence = false;
    let dir = real.parent().map(Path::to_path_buf).unwrap_or_default();
    for line in text.lines() {
        acc.lines += 1;
        let n = line.chars().count() as u64 + 1;
        acc.chars += n;
        let t = line.trim_start();
        if t.starts_with("```") {
            fence = !fence;
        }
        if !fence && t.starts_with('#') {
            let heading: String = t.trim_start_matches('#').trim().chars().take(60).collect();
            acc.parts.push((heading, n));
            continue;
        }
        if let Some(last) = acc.parts.last_mut() {
            last.1 += n;
        }
        if fence {
            continue;
        }
        for word in t.split_whitespace() {
            let Some(rel) = word.strip_prefix('@') else {
                continue;
            };
            let rel = rel.trim_end_matches([',', '.', ')', ';', ':']);
            // Only Markdown imports, and never from home: `@~/…`.
            if rel.is_empty() || rel.starts_with('~') || !rel.to_lowercase().ends_with(".md") {
                continue;
            }
            read_part(&dir.join(rel), root, depth + 1, visited, acc);
        }
    }
}

/// 11. A long CLAUDE.md / AGENTS.md, read again with every request.
fn instructions_long(
    chains: &[Chain],
    parts: &mut HashMap<(Tool, String), Vec<InsightCase>>,
) -> Vec<Finding> {
    let mut out = Vec::new();
    let mut cache: HashMap<(Tool, &str), Option<(usize, u64)>> = HashMap::new();
    for c in chains.iter().filter(|c| c.main() && !c.reqs.is_empty()) {
        let got = *cache.entry((c.tool, c.cwd)).or_insert_with(|| {
            let name = if c.tool == Tool::Codex {
                "AGENTS.md"
            } else {
                "CLAUDE.md"
            };
            let i = read_instructions(c.cwd, name)?;
            if i.lines <= INSTRUCTIONS_LINES {
                return None;
            }
            let extra = i.chars / 4 * (i.lines - INSTRUCTIONS_LINES) as u64 / i.lines as u64;
            parts.entry((c.tool, c.project.clone())).or_insert_with(|| {
                i.parts
                    .iter()
                    .take(MAX_CASES)
                    .map(|(h, ch)| InsightCase {
                        label: h.clone(),
                        count: 0,
                        tokens: ch / 4,
                        at: 0,
                    })
                    .collect()
            });
            Some((i.lines, extra))
        });
        let Some((lines, extra)) = got else {
            continue;
        };
        let mut f = Finding::new(InsightKind::InstructionsLong, c, c.reqs[0].ts).tokens(extra);
        f.amount = lines as u64;
        let first = &c.reqs[0];
        if first.counts {
            f.claims
                .push((first.key.clone(), extra as f64 * write_price(c.tool, first)));
        }
        for r in c.reqs.iter().filter(|r| r.counts) {
            f.claims.push((r.key.clone(), extra as f64 * read_price(r)));
        }
        out.push(f);
    }
    out
}

/// 12. The same long prompt typed again and again, in several sessions. A guess.
fn repeated_prompt(chains: &[Chain], loops: &HashSet<u64>) -> Vec<Finding> {
    let mut seen: HashSet<(String, i64, u64)> = HashSet::new();
    // (tool, project, hash) → (chain, step, words, ts)
    let mut by: BTreeMap<(Tool, String, u64), Vec<(usize, usize, u32, i64)>> = BTreeMap::new();
    for (ci, c) in chains.iter().enumerate().filter(|(_, c)| c.main()) {
        let root = c.session.split('|').next().unwrap_or("").to_string();
        for (si, s) in c.steps.iter().enumerate() {
            let StepKind::Prompt { hash, words } = s.kind else {
                continue;
            };
            if words < PROMPT_MIN_WORDS || loops.contains(&hash) {
                continue;
            }
            // A resumed session copies its prompts: count each once.
            if !seen.insert((root.clone(), s.ts, hash)) {
                continue;
            }
            by.entry((c.tool, c.project.clone(), hash))
                .or_default()
                .push((ci, si, words, s.ts));
        }
    }
    let mut out = Vec::new();
    for ((_, project, _), uses) in by {
        let sessions: HashSet<&str> = uses.iter().map(|u| chains[u.0].session.as_str()).collect();
        if uses.len() < PROMPT_MIN_TIMES || sessions.len() < PROMPT_MIN_SESSIONS {
            continue;
        }
        for (ci, si, words, ts) in uses {
            let c = &chains[ci];
            let Some(n) = c.next_req[si] else {
                continue;
            };
            let tokens = (words as u64 * 4 / 3).saturating_sub(PROMPT_KEPT_TOKENS);
            let mut f = Finding::new(InsightKind::RepeatedPrompt, c, ts)
                .label(project.clone())
                .tokens(words as u64 * 4 / 3);
            carry(c, n, tokens, &mut f.claims);
            out.push(f);
        }
    }
    out
}

/// 13. Main sessions kept going past `LONG_CONTEXT`. Last, so the causes above count first.
fn long_session(chains: &[Chain]) -> Vec<Finding> {
    let mut out: Vec<(usize, Finding)> = Vec::new();
    for c in chains.iter().filter(|c| c.main()) {
        let long: Vec<&Req> = c
            .reqs
            .iter()
            .filter(|r| r.counts && r.ctx > LONG_CONTEXT)
            .collect();
        if long.is_empty() {
            continue;
        }
        let mut f = Finding::new(InsightKind::LongSession, c, c.reqs[0].ts)
            .tokens(c.reqs.iter().map(|r| r.ctx).max().unwrap_or(0));
        for r in &long {
            let n = (r.ctx - LONG_CONTEXT).min(r.tokens.cache_read);
            f.claims.push((r.key.clone(), n as f64 * read_price(r)));
        }
        out.push((long.len(), f));
    }
    let mut per: HashMap<(Tool, String), usize> = HashMap::new();
    for (n, f) in &out {
        *per.entry((f.tool, f.project.clone())).or_default() += n;
    }
    out.into_iter()
        .filter(|(_, f)| per[&(f.tool, f.project.clone())] >= MIN_LONG_REQUESTS)
        .map(|(_, f)| f)
        .collect()
}

// ---------- putting it together ----------

struct Analysis {
    findings: Vec<Finding>,
    total: f64,
    parts: HashMap<(Tool, String), Vec<InsightCase>>,
}

fn analyze(files: &[LogFile], pricing: &Pricing, now: i64) -> Analysis {
    let chains = build(files, pricing, now);
    let total: f64 = chains
        .iter()
        .flat_map(|c| &c.reqs)
        .filter(|r| r.counts)
        .map(|r| r.cost)
        .sum();
    let mut parts = HashMap::new();
    if total <= 0.0 {
        return Analysis {
            findings: Vec::new(),
            total,
            parts,
        };
    }
    // The cheaper model: the Sonnet used most recently, else CHEAPER_MODEL.
    let cheaper = chains
        .iter()
        .flat_map(|c| &c.reqs)
        .filter(|r| r.model.to_lowercase().contains("sonnet") && r.price.is_some())
        .max_by_key(|r| r.ts)
        .and_then(|r| r.price)
        .or_else(|| pricing.lookup(CHEAPER_MODEL).0);

    let mut findings = Vec::new();
    findings.extend(build_files(&chains));
    findings.extend(repeated_reads(&chains));
    findings.extend(huge_output(&chains));
    findings.extend(failing_command(&chains));
    let (loops, loop_prompts) = loop_while_away(&chains);
    findings.extend(loops);
    findings.extend(model_switch(&chains));
    findings.extend(break_return(&chains));
    findings.extend(agents_on_big_model(&chains, cheaper));
    findings.extend(too_many_agents(&chains));
    findings.extend(small_edits_on_big_model(&chains, cheaper));
    findings.extend(instructions_long(&chains, &mut parts));
    findings.extend(repeated_prompt(&chains, &loop_prompts));
    findings.extend(long_session(&chains));

    // Claims in rule order; each takes at most what is left of its request's cost.
    let mut left: HashMap<&str, f64> = chains
        .iter()
        .flat_map(|c| &c.reqs)
        .filter(|r| r.counts)
        .map(|r| (r.key.as_str(), r.cost))
        .collect();
    for f in &mut findings {
        for (key, saved) in &f.claims {
            if let Some(l) = left.get_mut(key.as_str()) {
                let g = saved.max(0.0).min(*l);
                *l -= g;
                f.granted += g;
            }
        }
    }
    Analysis {
        findings,
        total,
        parts,
    }
}

/// Insights for this machine from its parsed logs. `now` is unix seconds.
pub fn compute(files: &[LogFile], pricing: &Pricing, machine: &str, now: i64) -> Vec<Insight> {
    let a = analyze(files, pricing, now);
    let mut groups: BTreeMap<(InsightKind, Tool, String), Vec<&Finding>> = BTreeMap::new();
    for f in a.findings.iter().filter(|f| f.granted > 0.0) {
        groups
            .entry((f.kind, f.tool, f.project.clone()))
            .or_default()
            .push(f);
    }
    let mut out: Vec<Insight> = Vec::new();
    for ((kind, tool, project), fs) in groups {
        let saved: f64 = fs.iter().map(|f| f.granted).sum();
        let share = (saved / a.total * 100.0).min(100.0);
        if share < MIN_SHARE {
            continue;
        }
        let count = fs.iter().map(|f| f.count).sum();
        let amount = match kind {
            InsightKind::RepeatedReads => fs
                .iter()
                .map(|f| f.label.as_str())
                .collect::<HashSet<_>>()
                .len() as u64,
            InsightKind::HugeOutput => fs.iter().map(|f| f.tokens).sum::<u64>() / fs.len() as u64,
            _ => fs.iter().map(|f| f.amount).max().unwrap_or(0),
        };
        let model = if fs.iter().any(|f| f.big == Some("Fable")) {
            "Fable"
        } else if fs.iter().any(|f| f.big == Some("Opus")) {
            "Opus"
        } else {
            ""
        };
        let cases = if kind == InsightKind::InstructionsLong {
            a.parts
                .get(&(tool, project.clone()))
                .cloned()
                .unwrap_or_default()
        } else {
            cases_of(kind, &fs)
        };
        out.push(Insight {
            machine: machine.to_string(),
            kind,
            tool,
            project,
            share,
            count,
            amount,
            model: model.into(),
            cases,
        });
    }
    out.sort_by(|a, b| b.share.total_cmp(&a.share));
    out
}

fn cases_of(kind: InsightKind, fs: &[&Finding]) -> Vec<InsightCase> {
    use InsightKind::*;
    let by_label = matches!(
        kind,
        BuildFiles
            | RepeatedReads
            | HugeOutput
            | FailingCommand
            | AgentsOnBigModel
            | SmallEditsOnBigModel
            | ModelSwitch
    );
    let mut cases: Vec<InsightCase> = Vec::new();
    if by_label {
        let mut idx: HashMap<&str, usize> = HashMap::new();
        for f in fs {
            match idx.get(f.label.as_str()) {
                Some(&i) => {
                    let c = &mut cases[i];
                    c.count += f.case_count;
                    c.tokens = if kind == HugeOutput {
                        c.tokens.max(f.tokens)
                    } else {
                        c.tokens + f.tokens
                    };
                    c.at = c.at.max(f.at);
                }
                None => {
                    idx.insert(f.label.as_str(), cases.len());
                    cases.push(InsightCase {
                        label: f.label.clone(),
                        count: f.case_count,
                        tokens: f.tokens,
                        at: f.at,
                    });
                }
            }
        }
    } else {
        cases = fs
            .iter()
            .map(|f| InsightCase {
                label: f.label.clone(),
                count: f.case_count,
                tokens: f.tokens,
                at: f.at,
            })
            .collect();
    }
    cases.sort_by(|a, b| b.tokens.cmp(&a.tokens).then(b.at.cmp(&a.at)));
    cases.truncate(MAX_CASES);
    cases
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000;
    const OPUS: &str = "claude-opus-4-5-20251101";
    const SONNET: &str = "claude-sonnet-4-5-20250929";

    struct B {
        steps: Vec<Step>,
        n: usize,
        agent: Option<String>,
        ts: i64,
    }

    impl B {
        fn new() -> Self {
            B {
                steps: Vec::new(),
                n: 0,
                agent: None,
                ts: NOW - 86400,
            }
        }
        fn agent(mut self, a: &str) -> Self {
            self.agent = Some(a.into());
            self
        }
        fn push(&mut self, kind: StepKind) {
            self.steps.push(Step {
                ts: self.ts,
                agent: self.agent.clone(),
                kind,
            });
        }
        fn wait(&mut self, secs: i64) -> &mut Self {
            self.ts += secs;
            self
        }
        fn req(&mut self, model: &str, t: Tokens) -> &mut Self {
            self.n += 1;
            let key = format!("{}-{}", self.agent.clone().unwrap_or_default(), self.n);
            self.push(StepKind::Request {
                key,
                model: model.into(),
                tokens: t,
            });
            self.ts += 60;
            self
        }
        fn tool(&mut self, kind: StepKind) -> &mut Self {
            self.push(kind);
            self
        }
        fn file(&self, root: &str, cwd: &str, session: &str) -> LogFile {
            LogFile {
                tool: Tool::ClaudeCode,
                root: root.into(),
                parse: Arc::new(FileParse {
                    steps: self.steps.clone(),
                    session: session.into(),
                    cwd: cwd.into(),
                    ..Default::default()
                }),
            }
        }
    }

    fn read(n: u64) -> Tokens {
        Tokens {
            cache_read: n,
            ..Default::default()
        }
    }

    fn saved(files: &[LogFile], kind: InsightKind) -> f64 {
        analyze(files, &Pricing::builtin(), NOW)
            .findings
            .iter()
            .filter(|f| f.kind == kind)
            .map(|f| f.granted)
            .sum()
    }

    fn close(a: f64, b: f64) {
        assert!((a - b).abs() < 5e-5, "{a} != {b}");
    }

    #[test]
    fn long_session_example() {
        let mut b = B::new();
        for _ in 0..10 {
            b.req(OPUS, read(240_000));
        }
        let f = [b.file("r", "/nowhere/app", "s1")];
        close(saved(&f, InsightKind::LongSession), 0.20);
    }

    #[test]
    fn long_session_needs_ten_requests() {
        let mut b = B::new();
        for _ in 0..9 {
            b.req(OPUS, read(240_000));
        }
        let f = [b.file("r", "/nowhere/app", "s1")];
        assert_eq!(saved(&f, InsightKind::LongSession), 0.0);
    }

    fn break_after(mins: i64) -> f64 {
        let mut b = B::new();
        b.req(SONNET, read(200_000));
        b.wait(mins * 60 - 60);
        b.req(
            SONNET,
            Tokens {
                input: 10,
                cache_write_1h: 190_000,
                ..Default::default()
            },
        );
        saved(
            &[b.file("r", "/nowhere/app", "s1")],
            InsightKind::BreakReturn,
        )
    }

    #[test]
    fn break_return_example_and_edges() {
        close(break_after(120), 1.02);
        assert_eq!(break_after(59), 0.0);
        close(break_after(61), 1.02);
    }

    #[test]
    fn agents_on_big_model_example() {
        let mut files = Vec::new();
        let mut main = B::new();
        main.req(SONNET, read(1_000));
        files.push(main.file("r", "/nowhere/app", "s1"));
        for a in ["a1", "a2", "a3"] {
            let mut b = B::new().agent(a);
            b.tool(StepKind::OtherTool {
                id: format!("{a}-t"),
                name: "Grep".into(),
            });
            b.req(
                OPUS,
                Tokens {
                    cache_read: 1_000_000,
                    output: 10_000,
                    ..Default::default()
                },
            );
            files.push(b.file("r", "/nowhere/app", "s1"));
        }
        close(saved(&files, InsightKind::AgentsOnBigModel), 0.90);
        // Two runs are not enough.
        files.pop();
        assert_eq!(saved(&files, InsightKind::AgentsOnBigModel), 0.0);
    }

    fn huge_chain(i: usize) -> LogFile {
        let mut b = B::new().agent(&format!("x{i}"));
        b.agent = None;
        b.n = i * 100;
        b.req(SONNET, read(1_000));
        b.tool(StepKind::Command {
            id: format!("c{i}"),
            label: "npm test".into(),
            hash: 1,
        });
        b.tool(StepKind::Result {
            id: format!("c{i}"),
            chars: 20_000,
            error: None,
        });
        b.req(
            SONNET,
            Tokens {
                cache_read: 1_000,
                cache_write_1h: 6_000,
                ..Default::default()
            },
        );
        for _ in 0..9 {
            b.req(SONNET, read(7_000));
        }
        b.file("r", "/nowhere/app", &format!("s{i}"))
    }

    #[test]
    fn huge_output_example() {
        let files: Vec<LogFile> = (0..3).map(huge_chain).collect();
        close(saved(&files, InsightKind::HugeOutput), 3.0 * 0.0348);
        assert_eq!(saved(&files[..2], InsightKind::HugeOutput), 0.0);
    }

    #[test]
    fn resumed_copy_gives_context_but_no_second_claim() {
        let mut b = B::new();
        for _ in 0..10 {
            b.req(OPUS, read(240_000));
        }
        let files = [
            b.file("r", "/nowhere/app", "s1"),
            b.file("r", "/nowhere/app", "s1-resumed"),
        ];
        close(saved(&files, InsightKind::LongSession), 0.20);
    }

    #[test]
    fn claims_never_pass_the_cost() {
        // A huge output inside a long session: both claim the same requests.
        let mut b = B::new();
        b.req(OPUS, read(250_000));
        for i in 0..3 {
            b.tool(StepKind::Command {
                id: format!("c{i}"),
                label: "npm test".into(),
                hash: 1,
            });
            b.tool(StepKind::Result {
                id: format!("c{i}"),
                chars: 30_000,
                error: None,
            });
            b.req(
                OPUS,
                Tokens {
                    cache_read: 250_000,
                    cache_write_5m: 7_500,
                    ..Default::default()
                },
            );
        }
        for _ in 0..10 {
            b.req(OPUS, read(272_000));
        }
        let files = [b.file("r", "/nowhere/app", "s1")];
        let a = analyze(&files, &Pricing::builtin(), NOW);
        let granted: f64 = a.findings.iter().map(|f| f.granted).sum();
        assert!(granted <= a.total + 1e-9);
        assert!(a.findings.iter().any(|f| f.kind == InsightKind::HugeOutput));
        assert!(a
            .findings
            .iter()
            .any(|f| f.kind == InsightKind::LongSession));
        let ins = compute(&files, &Pricing::builtin(), "mac", NOW);
        let sum: f64 = ins.iter().map(|i| i.share).sum();
        assert!(sum <= 100.0 + 1e-9, "{sum}");
    }

    #[test]
    fn unpriced_model_gives_nothing() {
        let mut b = B::new();
        for _ in 0..12 {
            b.req("llama-local", read(300_000));
        }
        let files = [b.file("r", "/nowhere/app", "s1")];
        assert!(compute(&files, &Pricing::builtin(), "mac", NOW).is_empty());
    }

    #[test]
    fn build_files_on_windows_paths() {
        assert!(is_build_file(r"C:\code\app\node_modules\x.js"));
        assert!(is_build_file("/code/app/dist/main.js"));
        assert!(is_build_file("/code/app/Cargo.lock"));
        assert!(is_build_file("/code/app/web/app.min.js"));
        assert!(!is_build_file("/code/app/src/build.rs"));
        assert!(!is_build_file("/code/app/src/distance.ts"));
        assert_eq!(
            rel_path(r"C:\code\app", r"C:\code\app\node_modules\x.js"),
            "node_modules/x.js"
        );
        assert_eq!(
            rel_path("/code/app", "/home/me/other/node_modules/y/x.js"),
            "…/node_modules/x.js"
        );
        assert_eq!(rel_path("/code/app", "/home/me/notes.txt"), "…/notes.txt");
    }

    #[test]
    fn failing_command_claims_from_the_third_try() {
        let mut b = B::new();
        let mut cost3 = 0.0;
        for i in 0..4 {
            b.req(SONNET, read(10_000));
            if i >= 2 {
                cost3 += Pricing::builtin()
                    .lookup(SONNET)
                    .0
                    .unwrap()
                    .cost(&read(10_000));
            }
            b.tool(StepKind::Command {
                id: format!("c{i}"),
                label: "cargo build".into(),
                hash: 7,
            });
            b.tool(StepKind::Result {
                id: format!("c{i}"),
                chars: 100,
                error: Some(9),
            });
        }
        b.req(SONNET, read(10_000));
        let files = [b.file("r", "/nowhere/app", "s1")];
        close(saved(&files, InsightKind::FailingCommand), cost3);
    }

    #[test]
    fn repeated_reads_need_three_extra_and_reset_on_edit() {
        let mk = |edit_between: bool| {
            let mut b = B::new();
            b.req(SONNET, read(10_000));
            for i in 0..4 {
                if edit_between && i == 2 {
                    b.tool(StepKind::Edit {
                        id: "e".into(),
                        path: "/a/src/x.rs".into(),
                        lines: 1,
                    });
                }
                b.tool(StepKind::Read {
                    id: format!("r{i}"),
                    path: "/a/src/x.rs".into(),
                    range: None,
                });
                b.tool(StepKind::Result {
                    id: format!("r{i}"),
                    chars: 4_000,
                    error: None,
                });
                b.req(
                    SONNET,
                    Tokens {
                        cache_read: 10_000 + i * 1_000,
                        cache_write_5m: 1_000,
                        ..Default::default()
                    },
                );
            }
            [b.file("r", "/a", "s1")]
        };
        assert!(saved(&mk(false), InsightKind::RepeatedReads) > 0.0);
        assert_eq!(saved(&mk(true), InsightKind::RepeatedReads), 0.0);
    }

    #[test]
    fn instructions_count_imports_inside_the_project() {
        let base = std::env::temp_dir().join(format!("tokenusage-instr-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let d = base.join("project");
        std::fs::create_dir_all(d.join("docs")).unwrap();
        let body: String = (0..150).map(|i| format!("line {i}\n")).collect();
        // Outside the project: never counted, by relative or absolute import.
        std::fs::write(base.join("outside.md"), &body).unwrap();
        let abs = base.join("outside.md").to_string_lossy().to_string();
        std::fs::write(
            d.join("CLAUDE.md"),
            format!("# Rules\n@docs/more.md @../outside.md @{abs} @docs/notes.txt\n{body}"),
        )
        .unwrap();
        std::fs::write(d.join("docs/notes.txt"), &body).unwrap();
        std::fs::write(
            d.join("docs/more.md"),
            format!("# More\n@../CLAUDE.md\n{body}"),
        )
        .unwrap();
        let i = read_instructions(&d.to_string_lossy(), "CLAUDE.md").unwrap();
        assert_eq!(i.lines, 304, "both files once, no loop");
        assert!(read_instructions(&d.to_string_lossy(), "AGENTS.md").is_none());
        let _ = std::fs::remove_dir_all(&base);
    }
}
