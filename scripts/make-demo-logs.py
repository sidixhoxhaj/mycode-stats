#!/usr/bin/env python3
"""Writes fake Claude Code and Codex logs to a folder, for trying the app.

    python3 scripts/make-demo-logs.py /tmp/demo-home
    HOME=/tmp/demo-home cargo run -p tokenusage-core --bin tokenusage-cli -- --json --offline --cases > public/demo.json
    python3 scripts/make-demo-logs.py --add-history public/demo.json
    python3 scripts/make-demo-logs.py --add-sync public/demo.json

--add-history adds past Claude Code weeks. The app keeps those itself while it runs (Claude Code only
shows the current window), so the CLI can't produce them from logs. --add-sync makes the preview look
signed in to sync: usage spread over four devices (one of them an old, renamed copy), a work and a
personal Claude Code account and a Codex account. The work week has just started.
"""
import json, os, random, sys, uuid
from datetime import datetime, timedelta, timezone

def add_history(path, weeks=20):
    """Past weekly windows for each Claude Code account in a demo dataset, like the app's own history."""
    random.seed(11)
    with open(path) as f:
        data = json.load(f)
    limits = data.get("limits", [])
    current = [w for w in limits if w["tool"] == "claude-code" and w["kind"] == "week"]
    for cur in current:
        have = {w["resets_at"] for w in limits if w["tool"] == "claude-code" and w["account"] == cur["account"]}
        for k in range(1, weeks + 1):
            resets = cur["resets_at"] - k * 7 * 86400
            if resets in have:
                continue
            # Most weeks well under the limit, a few close to it.
            used = round(min(100.0, random.choice([random.uniform(25, 70)] * 4 + [random.uniform(80, 99)])), 1)
            if k == 6:
                # A week the provider reset early: 88% by day 3, then a fresh start (ADR 0024).
                cut = resets - 4 * 86400
                limits.append({"tool": "claude-code", "account": cur["account"], "kind": "week",
                               "resets_at": cut, "used_percent": 88.0, "seen_at": cut - 3600,
                               "started_at": resets - 7 * 86400})
                limits.append({"tool": "claude-code", "account": cur["account"], "kind": "week",
                               "resets_at": resets, "used_percent": 34.0, "seen_at": resets - 7200,
                               "started_at": cut})
                continue
            limits.append({"tool": "claude-code", "account": cur["account"], "kind": "week",
                           "resets_at": resets, "used_percent": used,
                           "seen_at": resets - random.randint(1, 30) * 3600})
    data["limits"] = limits
    # The app's saved history starts with the oldest usage it has seen; the CLI keeps none.
    data["history_since"] = min((r["hour"] for r in data["records"]), default=0)
    with open(path, "w") as f:
        json.dump(data, f)
    print(f"Added {weeks} past weeks for {len(current)} Claude Code account(s) to {path}")

def add_sync(path):
    """Spreads a demo dataset over synced devices and accounts, as a signed-in preview."""
    import hashlib, time
    with open(path) as f:
        data = json.load(f)
    now = int(time.time())
    here, pro, pc, old_pc = "MacBook Air", "MacBook Pro", "Win Gaming PC", "Gaming Win PC"
    def device(session_id):
        h = int(hashlib.sha1(session_id.encode()).hexdigest(), 16) % 100
        return here if h < 50 else pro if h < 94 else pc
    def fix(row):
        row["machine"] = device(row["session_id"])
        if row["tool"] == "codex":
            row["account"] = "me@personal.dev"
        if row["account"] == "me@company.com":
            row["profile"] = "Work"
        if row["machine"] != here:
            row.pop("name", None)  # titles never sync
        return row
    records = [fix(r) for r in data["records"]]
    sessions = [fix(s) for s in data["sessions"]]
    # The gaming PC was renamed: the old name still holds a copy of its usage.
    records += [dict(r, machine=old_pc) for r in records if r["machine"] == pc]
    sessions += [dict(s, machine=old_pc) for s in sessions if s["machine"] == pc]
    data["records"], data["sessions"] = records, sessions
    data["machine"] = here
    data["machines"] = [
        {"name": here, "os": "macOS", "last_sync": now, "local": True},
        {"name": pro, "os": "macOS", "last_sync": now - 16 * 60, "local": False},
        {"name": pc, "os": "Windows", "last_sync": now - 42 * 60, "local": False},
        {"name": old_pc, "os": "Windows", "last_sync": now - 3 * 86400, "local": False},
    ]
    data["sync"] = {"enabled": True, "signed_in_as": "me@personal.dev", "last_push": now,
                    "pushed_rows": 0, "error": None, "schema_outdated": False}
    # A week per account: personal well into it, Codex well under. Work's last week ended close to
    # the limit and a new one started 4 hours ago, so Insights shows "Too early to tell" for a day.
    limits = [w for w in data.get("limits", []) if w["resets_at"] <= now]
    for w in data.get("limits", []):
        if w["resets_at"] > now and w["kind"] == "session":
            limits.append(dict(w, account="me@personal.dev"))
    week_end = max([w["resets_at"] for w in data.get("limits", []) if w["kind"] == "week"] or [now + 3 * 86400])
    work_start = now // 3600 * 3600 - 4 * 3600
    for tool, account, used, ends in [("claude-code", "me@personal.dev", 61.0, week_end),
                                      ("claude-code", "me@company.com", 93.0, work_start),
                                      ("claude-code", "me@company.com", 6.0, work_start + 7 * 86400),
                                      ("codex", "me@personal.dev", 22.0, week_end + 86400)]:
        limits.append({"tool": tool, "account": account, "kind": "week", "resets_at": ends,
                       "used_percent": used, "seen_at": min(now, ends) - 600})
    data["limits"] = limits
    with open(path, "w") as f:
        json.dump(data, f)
    print(f"Spread {path} over {len(data['machines'])} devices, signed in to sync")

if len(sys.argv) > 2 and sys.argv[1] == "--add-sync":
    add_sync(sys.argv[2])
    sys.exit(0)

if len(sys.argv) > 2 and sys.argv[1] == "--add-history":
    add_history(sys.argv[2])
    sys.exit(0)

home = sys.argv[1] if len(sys.argv) > 1 else "/tmp/demo-home"
random.seed(7)
name_rng = random.Random(3)  # its own stream: adding titles leaves the usage as it was
now = datetime.now(timezone.utc)

def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%S.000Z")

def write(path, lines):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write("\n".join(json.dumps(l) for l in lines) + "\n")

# Claude config folders with a login each.
accounts = {".claude": "me@personal.dev", ".claude-work": "me@company.com"}
os.makedirs(home, exist_ok=True)
with open(os.path.join(home, ".claude.json"), "w") as f:
    json.dump({"oauthAccount": {"emailAddress": accounts[".claude"]}}, f)
os.makedirs(os.path.join(home, ".claude-work"), exist_ok=True)
with open(os.path.join(home, ".claude-work", ".claude.json"), "w") as f:
    json.dump({"oauthAccount": {"emailAddress": accounts[".claude-work"]}}, f)

projects = {
    ".claude": ["boosq", "portfolio", "fitness-app", "homeservers"],
    ".claude-work": ["payroll-web", "design-system", "experiments"],
}
codex_projects = ["boosq", "itv-iptv", "payroll-web"]
tools = ["Read", "Edit", "Bash", "Grep", "Write", "Glob", "TodoWrite", "Task", "WebFetch", "Skill",
         "mcp__claude_ai_Supabase__execute_sql", "mcp__github__create_pull_request", "mcp__claude-in-chrome__navigate"]
tool_w = [30, 22, 18, 10, 6, 5, 4, 3, 2, 3, 2, 1, 1]
# Session features (ADR 0023): names only.
skills = ["check", "new-adr", "code-review", "simplify", "log-format"]
agents = ["general-purpose", "Explore", "privacy-reviewer", "Plan"]
titles = ["Fix the login redirect", "Add dark mode", "Speed up the build", "Review the sync code", "Write tests for the parser",
          "Clean up old styles", "Update the README", "Export to CSV", "Fix flaky tests", "Plan the next release",
          "Move settings to a new page", "Add keyboard shortcuts", "Look into slow queries", "Rename the project"]
commands = ["model", "compact", "clear", "check", "effort"]
branches = ["main", "main", "feat/insights", "fix/sync-retry", "feat/profiles"]

# Where they come from: a user skill, a plugin with a skill, an agent and a hook, MCP in .claude.json.
def touch(path, text="x"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)

for folder in accounts:
    root = os.path.join(home, folder)
    for skill in ["check", "new-adr"]:
        touch(os.path.join(root, "skills", skill, "SKILL.md"))
    plugin = os.path.join(root, "plugins", "cache", "demo", "engineering", "1.2.0")
    touch(os.path.join(plugin, "skills", "log-format", "SKILL.md"))
    touch(os.path.join(plugin, "agents", "privacy-reviewer.md"))
    touch(os.path.join(plugin, "hooks", "hooks.json"), json.dumps({"hooks": {"Stop": []}}))
    touch(os.path.join(root, "settings.json"), json.dumps({"hooks": {"Stop": []}}))
cfg_path = os.path.join(home, ".claude.json")
cfg = json.load(open(cfg_path))
cfg["mcpServers"] = {"github": {}}
json.dump(cfg, open(cfg_path, "w"))

def tool_input(tool):
    if tool == "Skill":
        return {"skill": random.choice(skills)}
    if tool == "Task":
        return {"subagent_type": random.choice(agents)}
    return {}

def session_start(day):
    # Weekdays: work hours and evenings. Weekends: fewer, afternoons.
    wd = day.weekday()
    if wd < 5:
        h = random.choice([9, 10, 10, 11, 13, 14, 14, 15, 16, 20, 21, 22])
    else:
        h = random.choice([11, 14, 15, 16, 21])
    return day.replace(hour=h, minute=random.randint(0, 59))

for folder, email in accounts.items():
    for d in range(200, -1, -1):
        day = (now - timedelta(days=d)).replace(hour=0, minute=0, second=0, microsecond=0)
        work = folder == ".claude-work"
        if work and day.weekday() >= 5:
            continue
        if not work and day.weekday() < 5 and random.random() < 0.45:
            continue
        if random.random() < 0.12:
            continue
        for _ in range(random.randint(1, 4 if work else 3)):
            proj = random.choice(projects[folder])
            sid = str(uuid.uuid4())
            t = session_start(day)
            cwd = f"/Users/sidi/code/{proj}"
            model = random.choices(
                ["claude-opus-4-5-20251101", "claude-sonnet-4-5-20250929", "claude-haiku-4-5-20251001"],
                [5, 4, 1],
            )[0]
            lines = []
            ctx = 15000
            branch = random.choice(branches)
            effort = random.choices(["medium", "high", "max"], [8, 2, 1])[0]
            base = {"sessionId": sid, "cwd": cwd, "gitBranch": branch}
            for turn in range(random.randint(4, 40)):
                t += timedelta(seconds=random.randint(20, 240))
                if t > now:
                    break
                typed = random.random() < 0.08
                lines.append({"type": "user", **base, "uuid": str(uuid.uuid4()), "timestamp": iso(t),
                              "message": {"role": "user", "content":
                                          f"<command-name>/{random.choice(commands)}</command-name>" if typed else "…"}})
                for step in range(random.randint(1, 6)):
                    t += timedelta(seconds=random.randint(3, 40))
                    side = random.random() < 0.12
                    ctx += random.randint(500, 6000)
                    usage = {
                        "input_tokens": random.randint(3, 40),
                        "output_tokens": random.randint(80, 2500),
                        "cache_read_input_tokens": ctx,
                        "cache_creation_input_tokens": random.randint(200, 5000),
                    }
                    msg_id = "msg_" + uuid.uuid4().hex[:20]
                    req = "req_" + uuid.uuid4().hex[:20]
                    tool = random.choices(tools, tool_w)[0]
                    lines.append({
                        "type": "assistant", **base, "isSidechain": side, "uuid": str(uuid.uuid4()),
                        "timestamp": iso(t), "requestId": req, "effort": effort,
                        "message": {"id": msg_id, "model": model, "role": "assistant",
                                    "content": [{"type": "tool_use", "id": "toolu_" + uuid.uuid4().hex[:16],
                                                 "name": tool, "input": tool_input(tool)}],
                                    "usage": usage},
                    })
                if random.random() < 0.5:
                    failed = random.random() < 0.05
                    lines.append({"type": "system", "subtype": "stop_hook_summary", **base, "uuid": str(uuid.uuid4()),
                                  "timestamp": iso(t), "hookCount": 1, "hookErrors": ["…"] if failed else [],
                                  "failedHookErrorIndexes": []})
                if ctx > 160000:
                    ctx = 20000
            if lines:
                if name_rng.random() < 0.85:
                    lines.append({"type": "ai-title", "sessionId": sid, "aiTitle": name_rng.choice(titles)})
                slug = cwd.replace("/", "-")
                write(os.path.join(home, folder, "projects", slug, sid + ".jsonl"), lines)

# Codex plan limits: a 5-hour window that starts with the first request after the last one ended,
# and a weekly window that resets every Thursday 09:00 UTC.
limit = {"s_end": None, "s_used": 0.0, "w_end": None, "w_used": 0.0}
week_anchor = datetime(2026, 1, 1, 9, tzinfo=timezone.utc)

def codex_limits(t, tokens):
    if limit["s_end"] is None or t >= limit["s_end"]:
        limit["s_end"], limit["s_used"] = t + timedelta(hours=5), 0.0
    if limit["w_end"] is None or t >= limit["w_end"]:
        weeks = (t - week_anchor) // timedelta(days=7) + 1
        limit["w_end"], limit["w_used"] = week_anchor + weeks * timedelta(days=7), 0.0
    limit["s_used"] = min(100.0, limit["s_used"] + tokens / 9000)
    limit["w_used"] = min(100.0, limit["w_used"] + tokens / 110000)
    return {"primary": {"used_percent": round(limit["s_used"], 1), "window_minutes": 300,
                        "resets_at": int(limit["s_end"].timestamp())},
            "secondary": {"used_percent": round(limit["w_used"], 1), "window_minutes": 10080,
                          "resets_at": int(limit["w_end"].timestamp())}}

# Codex sessions.
for d in range(150, -1, -1):
    day = (now - timedelta(days=d)).replace(hour=0, minute=0, second=0, microsecond=0)
    # Always a session today, a couple of hours ago, so the preview shows live Codex limits.
    if d > 0 and random.random() < 0.55:
        continue
    for i in range(random.randint(1, 2)):
        proj = random.choice(codex_projects)
        sid = str(uuid.uuid4())
        t = now - timedelta(hours=2, minutes=random.randint(0, 50)) if d == 0 and i == 0 else session_start(day)
        if t > now:
            continue
        model = random.choice(["gpt-5.1-codex", "gpt-5.1-codex-max", "gpt-5.1-codex-mini"])
        cwd = f"/Users/sidi/code/{proj}"
        lines = [
            {"timestamp": iso(t), "type": "session_meta", "payload": {"id": sid, "cwd": cwd, "cli_version": "0.63.0"}},
            {"timestamp": iso(t), "type": "turn_context", "payload": {"cwd": cwd, "model": model, "effort": "medium"}},
        ]
        tot = {"input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 0, "reasoning_output_tokens": 0}
        for turn in range(random.randint(3, 25)):
            t += timedelta(seconds=random.randint(30, 300))
            if t > now:
                break
            inp = random.randint(8000, 60000)
            last = {"input_tokens": inp, "cached_input_tokens": int(inp * random.uniform(0.5, 0.9)),
                    "output_tokens": random.randint(200, 4000), "reasoning_output_tokens": random.randint(0, 1500)}
            for k in tot:
                tot[k] += last[k]
            lines.append({"timestamp": iso(t), "type": "response_item",
                          "payload": {"type": "function_call", "name": "shell", "arguments": "{}",
                                      "call_id": "call_" + uuid.uuid4().hex[:12]}})
            info = {"total_token_usage": {**tot, "total_tokens": tot["input_tokens"] + tot["output_tokens"]},
                    "last_token_usage": {**last, "total_tokens": last["input_tokens"] + last["output_tokens"]}}
            lines.append({"timestamp": iso(t), "type": "event_msg", "payload": {
                "type": "token_count", "info": info, "rate_limits": codex_limits(t, last["input_tokens"] - last["cached_input_tokens"] + last["output_tokens"])}})
        p = os.path.join(home, ".codex", "sessions", t.strftime("%Y/%m/%d"), f"rollout-{t.strftime('%Y-%m-%dT%H-%M-%S')}-{sid}.jsonl")
        write(p, lines)
        with open(os.path.join(home, ".codex", "session_index.jsonl"), "a") as f:
            f.write(json.dumps({"id": sid, "thread_name": name_rng.choice(titles), "updated_at": iso(t)}) + "\n")

# Claude Code plan limits, as its status line would save them (see crates/core/src/limits.rs).
five_end = now + timedelta(hours=2, minutes=40)
week_end = (now + timedelta(days=(3 - now.weekday()) % 7 or 7)).replace(hour=9, minute=0, second=0, microsecond=0)
with open(os.path.join(home, ".claude", "tokenusage-limits.json"), "w") as f:
    json.dump({"rate_limits": {
        "five_hour": {"used_percentage": 38.5, "resets_at": int(five_end.timestamp())},
        "seven_day": {"used_percentage": 61.0, "resets_at": int(week_end.timestamp())},
    }}, f)

print("demo logs written to", home)
