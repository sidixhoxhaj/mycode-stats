import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import type { Dataset, LimitHook, RuleKind, Settings as S, Tool } from "../types";
import { tildePath, toolName } from "../stats";
import { Button, Select, Switch, ToolTile, platform } from "../ui";
import {
  BoltIcon, ChartIcon, CheckIcon, CloudIcon, CostIcon, FolderIcon, GaugeIcon, GlobeIcon, KeyIcon, PeopleIcon, PowerIcon,
  ShieldIcon, SyncIcon,
} from "../components/Icons";

// The access step explains the keychain and Login Items prompts, which are macOS ones.
const STEPS = ["welcome", "sync", "device", "tools", ...(platform === "macos" ? ["access" as const] : []), "scan"] as const;
type Step = "welcome" | "sync" | "device" | "tools" | "access" | "scan";

export const ONBOARDED_KEY = "onboarded";

/** First run only (or ?onboarding=1 in the browser preview). */
export function needsOnboarding(): boolean {
  if (new URLSearchParams(window.location.search).has("onboarding")) return true;
  return api.inTauri && localStorage.getItem(ONBOARDED_KEY) !== "1";
}

type Tint = "blue" | "orange" | "yellow" | "purple" | "green" | "accent";

const FEATURES: { title: string; text: string; icon: ReactNode; tint: Tint }[] = [
  { title: "Usage at a glance", text: "Tokens by day, week and hour, for Claude Code and Codex together.", icon: <ChartIcon />, tint: "accent" },
  { title: "What it would cost", text: "Each model priced at API rates, so you see what your plan is worth.", icon: <CostIcon />, tint: "orange" },
  { title: "Plan limits", text: "Your 5-hour and weekly Claude limits, in the menu bar.", icon: <GaugeIcon />, tint: "yellow" },
  { title: "Projects", text: "Which repos use the most, with a page for each one.", icon: <FolderIcon />, tint: "purple" },
  { title: "Work and personal", text: "Split usage by account with simple profile rules.", icon: <PeopleIcon />, tint: "green" },
  { title: "Every device", text: "Optional sync shows all your computers in one place.", icon: <SyncIcon />, tint: "blue" },
];

const RULE_KINDS: { id: RuleKind; label: string; text: string; placeholder: string }[] = [
  { id: "account", label: "Account", text: "Account is", placeholder: "*@company.com" },
  { id: "config_folder", label: "Folder", text: "Folder is", placeholder: "~/.claude-work" },
  { id: "project_path", label: "Project", text: "Project is in", placeholder: "~/work" },
];

const EXAMPLES: { label: string; kind: RuleKind; pattern: string }[] = [
  { label: "Account ends with @company.com", kind: "account", pattern: "*@company.com" },
  { label: "Folder is ~/.claude-work", kind: "config_folder", pattern: "~/.claude-work" },
  { label: "Codex account is me@client.dev", kind: "account", pattern: "me@client.dev" },
];

/** Profile dots: a fixed order of tints, so a profile keeps its color. */
const DOTS: Tint[] = ["purple", "green", "blue", "orange", "yellow"];

const Badge = ({ tint, children }: { tint: Tint; children: ReactNode }) => (
  <span className={`onb-icon tint-${tint}`} aria-hidden="true">{children}</span>
);

/** One row in a setup card: icon, title and line under it, and a control or tag on the right. */
function Item({ icon, title, sub, children }: { icon?: ReactNode; title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="onb-item">
      {icon}
      <span className="ui-row-text"><span>{title}</span>{sub && <span>{sub}</span>}</span>
      {children}
    </div>
  );
}

/** Setup: welcome, sync, this device, tools, what the app can access (macOS), then the first scan. */
export function Onboarding({ data, loading, onLoad, onDone }: {
  data: Dataset | null;
  loading: boolean;
  /** Reads usage again (and syncs, if on). */
  onLoad: () => Promise<void>;
  onDone: () => void;
}) {
  const [step, setStep] = useState<Step>("welcome");
  const [s, setS] = useState<S | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [adding, setAdding] = useState(false);
  const [rule, setRule] = useState<{ name: string; kind: RuleKind; pattern: string }>({ name: "", kind: "account", pattern: "" });
  const [hooks, setHooks] = useState<LimitHook[]>([]);
  const [autostart, setAutostart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanned, setScanned] = useState(false);
  const steps = STEPS as readonly Step[];
  const i = steps.indexOf(step);
  const middle = steps.length - 2; // steps with a dot: all but welcome and scan

  useEffect(() => {
    api.getSettings().then(setS);
    api.claudeLimitHooks().then(setHooks).catch(() => {});
    api.autostart().then(setAutostart).catch(() => {});
  }, []);

  // The scan step reads everything once, then opens the app.
  useEffect(() => {
    if (step !== "scan") return;
    let alive = true;
    onLoad().finally(() => { if (alive) setScanned(true); });
    return () => { alive = false; };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!scanned) return;
    const t = window.setTimeout(finish, 900);
    return () => window.clearTimeout(t);
  }, [scanned]); // eslint-disable-line react-hooks/exhaustive-deps

  const finish = () => {
    localStorage.setItem(ONBOARDED_KEY, "1");
    onDone();
  };
  const go = (n: number) => { setError(null); setStep(steps[Math.max(0, Math.min(steps.length - 1, n))]); };

  /** Adds the rule being typed, if complete. Returns the settings with it. */
  const withRule = (base: S): S => {
    const name = rule.name.trim(), pattern = rule.pattern.trim();
    if (!name || !pattern) return base;
    const ps = base.profiles;
    return {
      ...base,
      profiles: {
        ...ps,
        profiles: ps.profiles.includes(name) ? ps.profiles : [...ps.profiles, name],
        rules: [...ps.rules, { kind: rule.kind, pattern, profile: name }],
      },
    };
  };
  const addRule = () => {
    if (!s) return;
    setS(withRule(s));
    setRule({ name: "", kind: "account", pattern: "" });
    setAdding(false);
  };

  const next = async () => {
    if (!s) return;
    setBusy(true);
    setError(null);
    try {
      if (step === "sync" && s.sync_enabled) {
        await api.saveSettings(s);
        if (email && password) await api.signIn(email, password);
      }
      if (step === "device") {
        const next = withRule(s);
        setS(next);
        setRule({ name: "", kind: "account", pattern: "" });
        setAdding(false);
        await api.saveSettings(next);
      }
      go(i + 1);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    }
  };

  const sources = data?.sources ?? [];
  const found = (t: Tool) => sources.filter((x) => x.tool === t);
  // Codex is only shown once it's found; Claude Code always, as the main tool.
  const tools = (["claude-code", "codex"] as Tool[]).filter((t) => t === "claude-code" || found(t).length > 0);
  const hookOn = hooks.some((h) => h.state === "on");
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

  return (
    <div className="onb" data-tauri-drag-region>
      <div className="onb-top" data-tauri-drag-region>
        {step !== "welcome" && step !== "scan" && (
          <ol className="onb-dots" aria-label={`Step ${i} of ${middle}`}>
            {Array.from({ length: middle }, (_, k) => k + 1).map((k) => <li key={k} className={k === i ? "on" : k < i ? "done" : ""} />)}
          </ol>
        )}
      </div>

      <section className={`onb-body${step === "welcome" ? " onb-body--wide" : ""}`}>
        {step === "welcome" && (
          <>
            <span className="onb-mark" aria-hidden="true">
              <svg viewBox="0 0 64 64"><path d="M12.5 21L23.5 32L12.5 43" fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" /><rect x="30.5" y="36" width="6" height="10" rx="3" fill="#fff" /><rect x="39.5" y="29" width="6" height="17" rx="3" fill="#fff" /><rect x="48.5" y="18" width="6" height="28" rx="3" fill="#fff" /></svg>
            </span>
            <h1>Welcome to MyCode Stats</h1>
            <p className="onb-lead">See how much you use Claude Code and Codex, what it would cost on the API, and where the tokens go.</p>
            <div className="onb-features">
              {FEATURES.map((f) => (
                <div key={f.title} className="ui-card onb-feature">
                  <Badge tint={f.tint}>{f.icon}</Badge>
                  <b>{f.title}</b>
                  <span>{f.text}</span>
                </div>
              ))}
            </div>
          </>
        )}

        {step === "sync" && s && (
          <>
            <h1>Sync between devices</h1>
            <p className="onb-lead">Optional. Turn it on to see usage from all your computers in one place.</p>
            <div className="ui-card onb-card">
              <Item icon={<Badge tint="blue"><CloudIcon /></Badge>} title="Sync this device" sub="Every device you set up with the same details shows up here">
                <Switch label="Sync this device" checked={s.sync_enabled} onChange={(v) => setS({ ...s, sync_enabled: v })} />
              </Item>
            </div>
            {s.sync_enabled && (
              <>
                <h2>Database</h2>
                <div className="ui-card onb-card">
                  <Item icon={<Badge tint="green"><BoltIcon /></Badge>} title="Supabase" sub="A free project is enough">
                    <span className="onb-check" aria-label="Selected"><CheckIcon /></span>
                  </Item>
                </div>
                <p className="ui-hint">More databases may come later.</p>
                <h2>Supabase project and account</h2>
                <div className="ui-card onb-card onb-form">
                  <label>Project URL<input className="ui-field" type="url" placeholder="https://your-project.supabase.co" value={s.supabase.url} onChange={(e) => setS({ ...s, supabase: { ...s.supabase, url: e.target.value } })} /></label>
                  <label>Publishable key<input className="ui-field" placeholder="sb_publishable_…" value={s.supabase.key} onChange={(e) => setS({ ...s, supabase: { ...s.supabase, key: e.target.value } })} /></label>
                  <label>Email<input className="ui-field" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
                  <label>Password<input className="ui-field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
                </div>
                <p className="ui-hint">Setting up another computer? Use the same URL and key, and sign in with the same email.</p>
              </>
            )}
            <p className="onb-note"><ShieldIcon />Only counts are synced. Prompts, code and file paths stay on this device.</p>
          </>
        )}

        {step === "device" && s && (
          <>
            <h1>This device</h1>
            <p className="onb-lead">Give it a name, and decide how to split your usage.</p>
            <div className="ui-card onb-card onb-form">
              <label>Name<input className="ui-field" value={s.machine_name} onChange={(e) => setS({ ...s, machine_name: e.target.value })} /></label>
            </div>
            <p className="ui-hint">Shown next to its usage on your other devices.</p>
            <h2>Profiles</h2>
            <p className="ui-hint onb-sub">
              Profiles split usage into groups, like work and personal. Each rule looks at the account a session ran under.
              Anything no rule matches goes to {s.profiles.default_profile}.
            </p>
            <div className="ui-card onb-card">
              {[...s.profiles.profiles.filter((p) => p !== s.profiles.default_profile), s.profiles.default_profile].map((p, n) => {
                const rules = s.profiles.rules.filter((r) => r.profile === p);
                const text = rules.length
                  ? rules.map((r) => `${RULE_KINDS.find((k) => k.id === r.kind)?.text ?? ""} ${r.pattern}`).join(", ")
                  : p === s.profiles.default_profile ? "Everything else" : "No rules yet";
                const tint = DOTS[n % DOTS.length];
                return (
                  <div key={p} className="onb-profile">
                    <i className={`dot tint-${tint}`} aria-hidden="true" />
                    <b>{p}</b>
                    <span>{text}</span>
                  </div>
                );
              })}
              {adding ? (
                <div className="onb-rule">
                  <input className="ui-field" aria-label="Profile name" placeholder="Work" value={rule.name} onChange={(e) => setRule({ ...rule, name: e.target.value })} />
                  <Select aria-label="Rule type" value={rule.kind} onChange={(e) => setRule({ ...rule, kind: e.target.value as RuleKind })}>
                    {RULE_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
                  </Select>
                  <input
                    className="ui-field"
                    aria-label="Pattern"
                    placeholder={RULE_KINDS.find((k) => k.id === rule.kind)?.placeholder}
                    value={rule.pattern}
                    onChange={(e) => setRule({ ...rule, pattern: e.target.value })}
                    onKeyDown={(e) => { if (e.key === "Enter") addRule(); }}
                  />
                  <Button onClick={addRule} disabled={!rule.name.trim() || !rule.pattern.trim()}>Add</Button>
                </div>
              ) : (
                <div className="onb-profile"><Button variant="plain" onClick={() => setAdding(true)}>Add rule…</Button></div>
              )}
            </div>
            <div className="onb-examples">
              <span>Examples:</span>
              {EXAMPLES.map((x) => (
                <button key={x.label} type="button" className="onb-chip" onClick={() => { setAdding(true); setRule({ ...rule, kind: x.kind, pattern: x.pattern }); }}>
                  {x.label}
                </button>
              ))}
            </div>
          </>
        )}

        {step === "tools" && (
          <>
            <h1>Which tools should it track?</h1>
            <p className="onb-lead">You can change this any time in Settings.</p>
            <div className="onb-tools">
              {tools.map((t) => {
                const list = found(t);
                return (
                  <div key={t} className={`ui-card onb-tool${list.length ? " on" : ""}`}>
                    <span className="onb-tool-head">
                      <ToolTile tool={t} />
                      <span className="ui-row-text"><span>{toolName(t)}</span><span>{t === "claude-code" ? "Anthropic" : "OpenAI"}</span></span>
                      {list.length > 0 && <span className="onb-check" aria-label="Found"><CheckIcon /></span>}
                    </span>
                    <ul className="onb-found">
                      {list.length ? (
                        list.map((x) => <li key={x.path}><code>{tildePath(x.path)}</code><span>{x.account}</span></li>)
                      ) : (
                        <li className="none">{loading ? "Looking…" : "Not found on this computer"}</li>
                      )}
                    </ul>
                  </div>
                );
              })}
            </div>
            <p className="ui-hint onb-center">Use them somewhere else? Add a folder later in Settings → Sources.</p>
          </>
        )}

        {step === "access" && (
          <>
            <h1>What MyCode Stats can access</h1>
            <p className="onb-lead">Everything it touches, and why. Change these any time in Settings.</p>
            <h2>Always</h2>
            <div className="ui-card onb-card">
              <Item icon={<Badge tint="purple"><FolderIcon /></Badge>} title={`Your ${tools.map(toolName).join(" and ")} history`} sub={`Reads ${tools.map((t) => (t === "claude-code" ? "~/.claude" : "~/.codex")).join(" and ")} to count tokens. It never changes them.`}>
                <span className="onb-tag">Read only</span>
              </Item>
              <Item icon={<Badge tint="green"><GlobeIcon /></Badge>} title="Model prices" sub="Downloads the public LiteLLM price list to work out costs. Nothing about you is sent.">
                <span className="onb-tag">Internet</span>
              </Item>
            </div>
            <h2>Your choice</h2>
            <div className="ui-card onb-card">
              {hooks.length > 0 && (
                <Item icon={<Badge tint="yellow"><GaugeIcon /></Badge>} title="Claude plan limits" sub="Adds a status line to Claude Code's settings, so your 5-hour and weekly limits show here. Your own status line keeps working.">
                  <Switch label="Claude plan limits" checked={hookOn} onChange={(on) => toggle(async () => setHooks(await api.setClaudeLimitHooks(on)))} />
                </Item>
              )}
              <Item icon={<Badge tint="accent"><PowerIcon /></Badge>} title="Open at login" sub="Adds MyCode Stats to Login Items, so it keeps counting from the menu bar.">
                <Switch label="Open at login" checked={autostart} onChange={(on) => toggle(async () => { await api.setAutostart(on); setAutostart(on); })} />
              </Item>
              <Item icon={<Badge tint="blue"><KeyIcon /></Badge>} title="Keychain" sub="Keeps your sync sign-in safe. If macOS asks for your password, choose Always Allow.">
                <span className="onb-tag">For sync</span>
              </Item>
            </div>
            <p className="onb-note"><ShieldIcon />Prompts, code and file contents are never stored or sent.</p>
          </>
        )}

        {step === "scan" && (
          <div aria-live="polite" className="onb-scan">
            <span className={`onb-spinner${scanned ? " done" : ""}`} aria-hidden="true" />
            <h1>Looking at this computer</h1>
            <p className="onb-lead">Finding your coding tools and reading their history. Nothing leaves this device.</p>
            <div className="ui-meter" role="progressbar" aria-label="Scan progress" aria-valuenow={scanned ? 100 : 40}>
              <i style={{ width: scanned ? "100%" : "40%" }} />
            </div>
            <ul>
              {tools.filter((t) => found(t).length).map((t) => (
                <li key={t} className="done">Found {toolName(t)}<span>{plural(found(t).length, "folder")}</span></li>
              ))}
              {!sources.length && <li className={scanned ? "done" : ""}>Finding Claude Code and Codex<span /></li>}
              <li className={scanned ? "done" : ""}>Reading session history<span>{scanned && data ? plural(data.sessions.length, "session") : ""}</span></li>
              <li className={scanned ? "done" : ""}>Pricing models<span>{scanned && data ? data.pricing_source : ""}</span></li>
              {s?.sync_enabled && <li className={scanned ? "done" : ""}>Syncing<span>{scanned && data?.sync.error ? "Had a problem, see Settings" : ""}</span></li>}
            </ul>
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </section>

      {step !== "scan" && (
        <footer className="onb-foot">
          {i > 1 && <Button variant="tinted" onClick={() => go(i - 1)}>Back</Button>}
          <span className="push-left" />
          {step === "sync" && <Button variant="plain" onClick={() => { if (s) setS({ ...s, sync_enabled: false }); go(i + 1); }}>Skip for Now</Button>}
          <Button variant="primary" onClick={next} disabled={busy || !s}>
            {step === "welcome" ? "Get Started" : i === middle ? "Finish" : "Continue"}
          </Button>
        </footer>
      )}
    </div>
  );
}
