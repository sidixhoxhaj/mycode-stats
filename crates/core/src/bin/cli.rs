//! Terminal summary of local usage. `tokenusage-cli --json` prints the full dataset.

use std::collections::HashMap;
use tokenusage_core::profiles::ProfileSettings;
use tokenusage_core::{
    apply_pricing, insights, machine_name, model::*, os_name, pricing::Pricing, sources, Resolver,
    Scanner,
};

fn fmt_tokens(n: u64) -> String {
    match n {
        n if n >= 1_000_000_000 => format!("{:.2}B", n as f64 / 1e9),
        n if n >= 1_000_000 => format!("{:.1}M", n as f64 / 1e6),
        n if n >= 1_000 => format!("{:.1}K", n as f64 / 1e3),
        n => n.to_string(),
    }
}

fn top(title: &str, records: &[Record], key: impl Fn(&Record) -> String) {
    let mut m: HashMap<String, (f64, u64)> = HashMap::new();
    for r in records {
        let e = m.entry(key(r)).or_default();
        e.0 += r.cost;
        e.1 += r.tokens.total();
    }
    let mut v: Vec<_> = m.into_iter().collect();
    v.sort_by(|a, b| b.1 .0.total_cmp(&a.1 .0));
    println!("\n{title}");
    for (k, (c, t)) in v.into_iter().take(10) {
        println!("  {:<40} ${:>10.2}  {:>9} tokens", k, c, fmt_tokens(t));
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let json = args.iter().any(|a| a == "--json");
    let offline = args.iter().any(|a| a == "--offline");
    let extra: Vec<sources::DirSetting> = args
        .windows(2)
        .filter(|w| w[0] == "--claude-dir")
        .map(|w| sources::DirSetting {
            path: w[1].clone(),
            label: None,
        })
        .collect();
    let extra_codex: Vec<sources::DirSetting> = args
        .windows(2)
        .filter(|w| w[0] == "--codex-dir")
        .map(|w| sources::DirSetting {
            path: w[1].clone(),
            label: None,
        })
        .collect();
    let no_auto = args.iter().any(|a| a == "--no-auto");

    let machine = machine_name();
    let srcs = sources::discover(!no_auto, &extra, &extra_codex);
    let profiles = ProfileSettings::default();
    let mut scanner = Scanner::default();
    let mut local = scanner.scan(&machine, &srcs, &Resolver::new(&profiles, &[]));
    let pricing = if offline {
        Pricing::builtin()
    } else {
        Pricing::load(None)
    };
    let (est, unk) = apply_pricing(&mut local.records, &pricing);
    // Insights reuse the scanner's file cache; timed, as the target is under a second.
    let started = std::time::Instant::now();
    let files = scanner.steps(&srcs);
    let mut found = insights::compute(&files, &pricing, &machine, tokenusage_core::now());
    // Cases name local files and commands, and session titles say what a conversation was about: only with
    // --cases, so a JSON dump doesn't carry them.
    if !args.iter().any(|a| a == "--cases") {
        for i in &mut found {
            i.cases.clear();
        }
        for s in &mut local.sessions {
            s.name.clear();
        }
    }
    let took = started.elapsed();

    if json {
        let ds = Dataset {
            generated_at: tokenusage_core::now(),
            machine: machine.clone(),
            machines: vec![MachineInfo {
                name: machine,
                os: os_name(),
                last_sync: 0,
                local: true,
            }],
            sync: SyncStatus::default(),
            records: local.records,
            sessions: local.sessions,
            sources: local.sources,
            pricing_source: pricing.source,
            estimated_models: est,
            unpriced_models: unk,
            profiles: profiles.profiles.clone(),
            tracking_since: 0,
            limits: local.limits,
            insights: found,
            ..Default::default()
        };
        println!("{}", serde_json::to_string(&ds).unwrap());
        return;
    }

    println!("Token Usage on {machine} (prices: {})", pricing.source);
    for s in &local.sources {
        println!(
            "  {:?} {} [{}] {} files",
            s.tool, s.path, s.account, s.files
        );
    }
    let cost = local.records.iter().fold(0.0, |a, r| a + r.cost);
    let tokens: u64 = local.records.iter().map(|r| r.tokens.total()).sum();
    println!(
        "\nTotal: ${cost:.2}  {} tokens  {} sessions",
        fmt_tokens(tokens),
        local.sessions.len()
    );
    top("By tool / account", &local.records, |r| {
        format!("{:?} · {}", r.tool, r.account)
    });
    top("By profile", &local.records, |r| r.profile.clone());
    top("By model", &local.records, |r| r.model.clone());
    top("By project", &local.records, |r| r.project.clone());
    println!(
        "\nInsights, last {} days ({} files, {} ms)",
        insights::WINDOW_DAYS,
        files.len(),
        took.as_millis()
    );
    if found.is_empty() {
        println!("  nothing found");
    }
    for i in &found {
        println!(
            "  {:>5.1}%  {:<22} {:<20} {:<16} n={:<5} a={:<6} {}",
            i.share,
            format!("{:?}", i.kind),
            format!("{:?}", i.tool),
            i.project,
            i.count,
            i.amount,
            i.model
        );
    }
    if !est.is_empty() {
        println!("\nEstimated prices for: {}", est.join(", "));
    }
    if !unk.is_empty() {
        println!("No price for: {}", unk.join(", "));
    }
}
