import { useEffect, useState } from "react";
import { api } from "../api";
import type { Dataset, Settings as S, Tool } from "../types";
import { toolName } from "../stats";
import { Button, Switch, ToolTile } from "../ui";

const STEPS = ["welcome", "sync", "device", "tools", "scan"] as const;
type Step = (typeof STEPS)[number];

export const ONBOARDED_KEY = "onboarded";

/** First run only (or ?onboarding=1 in the browser preview). */
export function needsOnboarding(): boolean {
  if (new URLSearchParams(window.location.search).has("onboarding")) return true;
  return api.inTauri && localStorage.getItem(ONBOARDED_KEY) !== "1";
}

const FEATURES = [
  { title: "Usage at a glance", text: "Tokens by day, week and hour, for Claude Code and Codex together." },
  { title: "What it would cost", text: "Each model priced at API rates, so you see what your plan is worth." },
  { title: "Plan limits", text: "Your 5-hour and weekly Claude limits, in the menu bar." },
  { title: "Projects", text: "Which repos use the most, with a page for each one." },
  { title: "Work and personal", text: "Split usage by account with simple profile rules." },
  { title: "Every device", text: "Optional sync shows all your computers in one place." },
];

/** Setup: welcome, sync, this device, tools, then the first scan. */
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
  const [profileName, setProfileName] = useState("");
  const [pattern, setPattern] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanned, setScanned] = useState(false);
  const i = STEPS.indexOf(step);

  useEffect(() => { api.getSettings().then(setS); }, []);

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
  const go = (n: number) => { setError(null); setStep(STEPS[Math.max(0, Math.min(STEPS.length - 1, n))]); };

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
        let next = s;
        const name = profileName.trim(), pat = pattern.trim();
        if (name && pat) {
          const ps = s.profiles;
          next = {
            ...s,
            profiles: {
              ...ps,
              profiles: ps.profiles.includes(name) ? ps.profiles : [...ps.profiles, name],
              rules: [...ps.rules, { kind: "account", pattern: pat, profile: name }],
            },
          };
          setS(next);
          setProfileName("");
          setPattern("");
        }
        await api.saveSettings(next);
      }
      go(i + 1);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const sources = data?.sources ?? [];
  const found = (t: Tool) => sources.filter((x) => x.tool === t);

  return (
    <div className="onb" data-tauri-drag-region>
      <div className="onb-top" data-tauri-drag-region>
        {step !== "welcome" && step !== "scan" && (
          <ol className="onb-dots" aria-label={`Step ${i} of 3`}>
            {[1, 2, 3].map((k) => <li key={k} className={k === i ? "on" : k < i ? "done" : ""} />)}
          </ol>
        )}
      </div>

      <section className="onb-body">
        {step === "welcome" && (
          <>
            <span className="onb-mark" aria-hidden="true">
              <svg viewBox="0 0 64 64"><path d="M12.5 21L23.5 32L12.5 43" fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" /><rect x="30.5" y="36" width="6" height="10" rx="3" fill="#fff" /><rect x="39.5" y="29" width="6" height="17" rx="3" fill="#fff" /><rect x="48.5" y="18" width="6" height="28" rx="3" fill="#fff" /></svg>
            </span>
            <h1>Welcome to MyCode Stats</h1>
            <p className="onb-lead">See how much you use Claude Code and Codex, what it would cost on the API, and where the tokens go.</p>
            <div className="onb-features">
              {FEATURES.map((f) => (
                <div key={f.title}><b>{f.title}</b><span>{f.text}</span></div>
              ))}
            </div>
          </>
        )}

        {step === "sync" && s && (
          <>
            <h1>Sync between devices</h1>
            <p className="onb-lead">Optional. Turn it on to see usage from all your computers in one place.</p>
            <div className="ui-card onb-card">
              <div className="set-row">
                <span className="ui-row-text"><span>Sync this device</span><span>Every device you set up with the same details shows up here</span></span>
                <Switch label="Sync this device" checked={s.sync_enabled} onChange={(v) => setS({ ...s, sync_enabled: v })} />
              </div>
            </div>
            {s.sync_enabled && (
              <>
                <h2>Supabase project and account</h2>
                <div className="ui-card onb-card onb-fields">
                  <label>Project URL<input className="ui-field" type="url" placeholder="https://your-project.supabase.co" value={s.supabase.url} onChange={(e) => setS({ ...s, supabase: { ...s.supabase, url: e.target.value } })} /></label>
                  <label>Publishable key<input className="ui-field" placeholder="sb_publishable_…" value={s.supabase.key} onChange={(e) => setS({ ...s, supabase: { ...s.supabase, key: e.target.value } })} /></label>
                  <label>Email<input className="ui-field" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
                  <label>Password<input className="ui-field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
                </div>
                <p className="ui-hint">Setting up another computer? Use the same URL and key, and sign in with the same email.</p>
              </>
            )}
            <p className="onb-note">Only counts are synced. Prompts, code and file paths stay on this device.</p>
          </>
        )}

        {step === "device" && s && (
          <>
            <h1>This device</h1>
            <p className="onb-lead">Give it a name, and decide how to split your usage.</p>
            <div className="ui-card onb-card onb-fields">
              <label>Name<input className="ui-field" value={s.machine_name} onChange={(e) => setS({ ...s, machine_name: e.target.value })} /></label>
            </div>
            <p className="ui-hint">Shown next to its usage on your other devices.</p>
            <h2>Profiles</h2>
            <p className="ui-hint">
              Profiles split usage into groups, like work and personal. Each rule looks at the account a session ran under.
              Anything no rule matches goes to {s.profiles.default_profile}.
            </p>
            <div className="ui-card onb-card">
              <div className="ui-rows">
                {s.profiles.rules.filter((r) => r.kind === "account").map((r, k) => (
                  <div key={k} className="set-row"><span className="ui-row-text"><span>{r.profile}</span><span>Account is {r.pattern}</span></span></div>
                ))}
                <div className="rule-row onb-rule">
                  <input className="ui-field" aria-label="Profile name" placeholder="Work" value={profileName} onChange={(e) => setProfileName(e.target.value)} />
                  <input className="ui-field" aria-label="Account pattern" placeholder="*@company.com" value={pattern} onChange={(e) => setPattern(e.target.value)} />
                </div>
              </div>
            </div>
            <p className="ui-hint">Examples: *@company.com · me@personal.dev · *@client.example</p>
          </>
        )}

        {step === "tools" && (
          <>
            <h1>Tools on this computer</h1>
            <p className="onb-lead">MyCode Stats reads the history these tools keep. You can add folders any time in Settings.</p>
            <div className="onb-tools">
              {(["claude-code", "codex"] as Tool[]).map((t) => (
                <div key={t} className={`ui-card onb-tool${found(t).length ? " on" : ""}`}>
                  <span className="onb-tool-head"><ToolTile tool={t} /><b>{toolName(t)}</b><span className="muted">{t === "claude-code" ? "by Anthropic" : "by OpenAI"}</span></span>
                  {found(t).length ? (
                    found(t).map((x) => <span key={x.path} className="onb-found"><code>{x.path}</code><span className="muted">{x.account}</span></span>)
                  ) : (
                    <span className="muted">{loading ? "Looking…" : "Not found"}</span>
                  )}
                </div>
              ))}
            </div>
            <p className="ui-hint">Use them somewhere else? Add a folder later in Settings → Sources.</p>
          </>
        )}

        {step === "scan" && (
          <div aria-live="polite" className="onb-scan">
            <h1>Looking at this computer</h1>
            <p className="onb-lead">Finding your coding tools and reading their history. Nothing leaves this device.</p>
            <div className="ui-meter" role="progressbar" aria-label="Scan progress" aria-valuenow={scanned ? 100 : 40}>
              <i style={{ width: scanned ? "100%" : "40%" }} />
            </div>
            <ul>
              <li className={sources.length || scanned ? "done" : ""}>Finding Claude Code and Codex<span>{sources.length ? `${sources.length} folder${sources.length === 1 ? "" : "s"}` : ""}</span></li>
              <li className={scanned ? "done" : ""}>Reading session history<span>{scanned && data ? `${(data.sessions.length).toLocaleString()} sessions` : ""}</span></li>
              <li className={scanned ? "done" : ""}>Pricing models<span>{scanned && data ? data.pricing_source : ""}</span></li>
              {s?.sync_enabled && <li className={scanned ? "done" : ""}>Syncing<span>{scanned && data?.sync.error ? "Had a problem, see Settings" : ""}</span></li>}
            </ul>
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </section>

      {step !== "scan" && (
        <footer className="onb-foot">
          {i > 1 && <Button onClick={() => go(i - 1)}>Back</Button>}
          <span className="push-left" />
          {step === "sync" && <Button variant="plain" onClick={() => { if (s) setS({ ...s, sync_enabled: false }); go(i + 1); }}>Skip for Now</Button>}
          <Button variant="primary" onClick={next} disabled={busy || !s}>
            {step === "welcome" ? "Get Started" : step === "tools" ? "Finish" : "Continue"}
          </Button>
        </footer>
      )}
    </div>
  );
}
