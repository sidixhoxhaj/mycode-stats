import { useMemo, useState, type ReactNode } from "react";
import { api } from "../api";
import type { SupabaseOverview } from "../types";
import { Button, Card, CopyAddress } from "../ui";
import { BoltIcon, CheckIcon, ShieldIcon } from "./Icons";

type Stage = "token" | "project" | "account" | "setup" | "done" | "manual";
type StepState = "pending" | "active" | "done" | "failed";

const TOKEN_PAGE = "supabase.com/dashboard/account/tokens";
const NEW = "__new__";

/** "abcd.supabase.co" from a project URL. */
export const projectHost = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

/**
 * Connects sync to the user's own Supabase project with a personal access token (ADR 0016):
 * pick or create a project, then the app adds the tables, turns off sign-ups on a new project and
 * creates the sync account. The token lives only in this component's state, never on disk.
 * With a `saved` project (signed out), it starts at signing in, with no token needed.
 */
export function SupabaseConnect({ saved, onConnected, onClose }: {
  saved?: { url: string; key: string };
  onConnected: (email: string) => void;
  /** In a sheet: adds a button that closes it to each step's buttons. */
  onClose?: () => void;
}) {
  const [stage, setStage] = useState<Stage>(saved ? "manual" : "token");
  /** Signing back in to the saved project: only the email and password are asked. */
  const [known, setKnown] = useState(saved);
  const [token, setToken] = useState("");
  const [info, setInfo] = useState<SupabaseOverview | null>(null);
  const [org, setOrg] = useState("");
  const [picked, setPicked] = useState(NEW);
  /** A project this flow created, so a retry still treats it as new. */
  const [created, setCreated] = useState<string | null>(null);
  const [name, setName] = useState("mycode-stats");
  const [region, setRegion] = useState("eu-central-1");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [manual, setManual] = useState({ url: saved?.url ?? "", key: saved?.key ?? "" });
  /** A project typed in, for a token that can't list its projects. */
  const [lookup, setLookup] = useState("");
  const [steps, setSteps] = useState<{ text: string; state: StepState }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const projects = useMemo(() => (info?.projects ?? []).filter((p) => !org || p.org === org), [info, org]);
  const project = projects.find((p) => p.ref === picked);
  const existing = !!project?.has_tables;
  const regionName = info?.regions.find(([c]) => c === region)?.[1] ?? region;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    run(async () => {
      const o = await api.supabaseOverview(token.trim());
      setInfo(o);
      setOrg(o.can_create ? o.orgs[0]?.slug ?? "" : "");
      setPicked(o.projects.find((p) => p.has_tables)?.ref ?? (o.can_create ? NEW : o.projects.find((p) => p.active)?.ref ?? ""));
      setStage("project");
    });

  const addProject = () =>
    run(async () => {
      const p = await api.supabaseProject(token.trim(), lookup);
      setInfo((i) => i && { ...i, projects: [...i.projects.filter((x) => x.ref !== p.ref), p] });
      setLookup("");
      if (p.active) setPicked(p.ref);
    });

  const setUp = async () => {
    const createdHere = picked === NEW || picked === created;
    const list = [
      ...(picked === NEW ? [`Creating ${name.trim() || "the project"}`] : []),
      ...(createdHere ? ["Waiting for it to start"] : []),
      "Adding tables and security rules",
      createdHere ? "Getting keys, turning off sign-ups, creating your account" : existing ? "Getting keys and signing you in" : "Getting keys and creating your account",
      "Forgetting the access token",
    ];
    let k = 0;
    const mark = (state: StepState) => setSteps(list.map((text, j) => ({ text, state: j < k ? "done" : j === k ? state : "pending" })));
    const step = async <T,>(fn: () => Promise<T>): Promise<T> => {
      mark("active");
      try {
        const r = await fn();
        k++;
        mark("active");
        return r;
      } catch (e) {
        mark("failed");
        throw e;
      }
    };
    setStage("setup");
    await run(async () => {
      let ref = picked;
      if (picked === NEW) {
        ref = await step(() => api.supabaseCreateProject(token.trim(), org, name, region));
        setCreated(ref);
        setPicked(ref);
      }
      if (createdHere) await step(() => api.supabaseWaitReady(token.trim(), ref));
      await step(() => api.supabaseAddTables(token.trim(), ref));
      const who = await step(() => api.supabaseFinish(token.trim(), ref, createdHere, email, password));
      await step(async () => { setToken(""); setPassword(""); });
      setEmail(who);
      setStage("done");
      onConnected(who);
    });
  };

  const signInManually = () =>
    run(async () => {
      const s = await api.getSettings();
      await api.saveSettings({ ...s, sync_enabled: true, supabase: { url: manual.url.trim(), key: manual.key.trim() } });
      const who = await api.signIn(email, password);
      setPassword("");
      setEmail(who);
      setStage("done");
      onConnected(who);
    });

  /** The step's buttons: back or a link on the left, close and the main action on the right. */
  const actions = (left: ReactNode, main?: ReactNode) => (
    <div className="sb-actions">
      {left}
      <span className="sb-actions-right">
        {onClose && <Button onClick={onClose}>{stage === "done" ? "Done" : "Cancel"}</Button>}
        {main}
      </span>
    </div>
  );
  const err = error && <p className="error" role="alert">{error}</p>;

  if (stage === "token")
    return (
      <div className="sb-connect">
        <Card as="div" className="sb-token">
          <div className="sb-token-head">
            <span className="onb-icon tint-green" aria-hidden="true"><BoltIcon /></span>
            <span className="ui-row-text">
              <span>Connect with a Supabase access token</span>
              <span>Create one in your Supabase account and paste it here. A token for one project works; one for your organization can also create a new project. It's used once, then forgotten.</span>
            </span>
          </div>
          <CopyAddress address={TOKEN_PAGE} label="Where to create a token" />
          <form className="sb-token-row" onSubmit={(e) => { e.preventDefault(); if (token.trim()) connect(); }}>
            <input className="ui-field" type="password" aria-label="Access token" placeholder="Access token (sbp_…)" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
            <Button type="submit" variant="primary" disabled={busy || !token.trim()}>{busy ? "Connecting…" : "Connect"}</Button>
          </form>
        </Card>
        {err}
        <p className="ui-hint">For a token limited to one project, give it Database (read and write), API key secrets (read) and Project settings (read).</p>
        <h2>With the token, MyCode Stats will</h2>
        <Card as="ul" className="sb-grants">
          {["Create a project, or use one you pick", "Add the tables and security rules", "Turn off public sign-ups on a project it creates", "Create your sync account"].map((g) => (
            <li key={g}><CheckIcon />{g}</li>
          ))}
        </Card>
        {actions(<button type="button" className="sb-link" onClick={() => { setError(null); setStage("manual"); }}>Already have a project? Enter its URL and key</button>)}
      </div>
    );

  if (stage === "project" && info)
    return (
      <div className="sb-connect">
        <p className="onb-lead">
          {info.can_create || projects.length > 0
            ? "Connected to Supabase. Pick where your usage is stored."
            : "Connected. This token is for specific projects: enter the project to use."}
        </p>
        {info.orgs.length > 1 && (
          <Card as="div" className="onb-card onb-form">
            <label>Organization
              <select className="ui-field" value={org} onChange={(e) => { setOrg(e.target.value); setPicked(NEW); }}>
                {info.orgs.map((o) => <option key={o.slug} value={o.slug}>{o.name}</option>)}
              </select>
            </label>
          </Card>
        )}
        <h2>Projects</h2>
        <Card as="div" className="onb-card" role="radiogroup" aria-label="Project">
          {projects.map((p) => (
            <label key={p.ref} className={`sb-project${p.active ? "" : " off"}`}>
              <input type="radio" name="sb-project" checked={picked === p.ref} disabled={!p.active} onChange={() => setPicked(p.ref)} />
              <span className="ui-row-text"><span>{p.name}</span><span>{p.active ? p.region : "Paused. Restore it in Supabase to use it."}</span></span>
              {p.has_tables && <span className="badge ok">MyCode Stats tables found</span>}
            </label>
          ))}
          {info.can_create && (
            <label className="sb-project">
              <input type="radio" name="sb-project" checked={picked === NEW} onChange={() => setPicked(NEW)} />
              <span className="ui-row-text"><span>New project</span><span>A free project, set up for MyCode Stats</span></span>
            </label>
          )}
        </Card>
        {!info.can_create && (
          <Card as="form" className="onb-card onb-form" onSubmit={(e) => { e.preventDefault(); if (lookup.trim()) addProject(); }}>
            <label>{projects.length ? "Another project" : "Project"}
              <span className="sb-token-row">
                <input className="ui-field" value={lookup} onChange={(e) => setLookup(e.target.value)} placeholder="https://abcd.supabase.co" aria-label="Project URL or reference" autoComplete="off" />
                <Button type="submit" disabled={busy || !lookup.trim()}>{busy ? "Looking…" : "Add"}</Button>
              </span>
            </label>
            <p className="ui-hint">The project URL from Project Settings, or its dashboard link. This token can't create a new project.</p>
          </Card>
        )}
        {picked === NEW && (
          <>
            <h2>New project</h2>
            <Card as="div" className="onb-card onb-form">
              <label>Name<input className="ui-field" value={name} onChange={(e) => setName(e.target.value)} /></label>
              <label>Region
                <select className="ui-field" value={region} onChange={(e) => setRegion(e.target.value)}>
                  {info.regions.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
                </select>
              </label>
            </Card>
            <p className="ui-hint">The app makes a strong database password for the project and doesn't keep it. You won't need it.</p>
          </>
        )}
        {picked && picked !== NEW && (
          <p className="ui-hint">
            {existing ? "" : "The app adds its own tables, starting with mycode_. "}
            Public sign-ups stay as they are in this project. Turn them off in Supabase if nothing else needs them.
          </p>
        )}
        {err}
        {actions(
          <Button variant="tinted" onClick={() => setStage("token")}>Back</Button>,
          <Button variant="primary" disabled={!picked || (picked === NEW && !name.trim())} onClick={() => setStage("account")}>Continue</Button>,
        )}
      </div>
    );

  if (stage === "account")
    return (
      <form className="sb-connect" onSubmit={(e) => { e.preventDefault(); setUp(); }}>
        <p className="onb-lead">
          {existing
            ? "This project is already set up. Sign in with the email you used before."
            : "You sign in with this on every device. The account lives only in your own Supabase project."}
        </p>
        <p className="onb-note sb-note"><ShieldIcon />Your password and access token aren't saved in the app.</p>
        <Card as="div" className="onb-card onb-form">
          <label>Email<input className="ui-field" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          <label>Password<input className="ui-field" type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        </Card>
        <p className="ui-hint">Setting up another computer? Connect, pick the same project, and sign in with the same email.</p>
        {err}
        {actions(
          <Button variant="tinted" onClick={() => setStage("project")}>Back</Button>,
          <Button type="submit" variant="primary">{existing ? "Sign In" : "Set Up"}</Button>,
        )}
      </form>
    );

  if (stage === "setup")
    return (
      <div className="sb-connect onb-scan sb-setup" aria-live="polite">
        <p className="onb-lead">{picked === NEW || picked === created ? `A new project takes a minute or two to start (${regionName}).` : "Setting up the project."}</p>
        <ul>
          {steps.map((x) => <li key={x.text} className={x.state}>{x.text}</li>)}
        </ul>
        {err}
        {error && !busy
          ? actions(
              <Button variant="tinted" onClick={() => setStage("account")}>Back</Button>,
              <Button variant="primary" onClick={setUp}>Try Again</Button>,
            )
          : null}
      </div>
    );

  if (stage === "manual")
    return (
      <form className="sb-connect" onSubmit={(e) => { e.preventDefault(); signInManually(); }}>
        <p className="onb-lead">{known ? `Sign in to ${projectHost(known.url)} with the email you used before.` : "For a project that already has the MyCode Stats tables."}</p>
        <Card as="div" className="onb-card onb-form">
          {!known && <label>Project URL<input className="ui-field" type="url" placeholder="https://your-project.supabase.co" value={manual.url} onChange={(e) => setManual({ ...manual, url: e.target.value })} required /></label>}
          {!known && <label>Publishable key<input className="ui-field" placeholder="sb_publishable_…" value={manual.key} onChange={(e) => setManual({ ...manual, key: e.target.value })} required /></label>}
          <label>Email<input className="ui-field" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          <label>Password<input className="ui-field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        </Card>
        {!known && <p className="ui-hint">Find the URL and key in Supabase under Project Settings → API Keys.</p>}
        {err}
        {actions(
          <button type="button" className="sb-link" onClick={() => { setError(null); setKnown(undefined); setManual({ url: "", key: "" }); setStage("token"); }}>{known ? "Use another project" : "Connect with Supabase instead"}</button>,
          <Button type="submit" variant="primary" disabled={busy}>{busy ? "Signing In…" : "Sign In"}</Button>,
        )}
      </form>
    );

  // done
  return (
    <div className="sb-connect sb-done">
      <span className="sb-done-mark" aria-hidden="true"><CheckIcon /></span>
      <p className="onb-lead">Sync is on as {email}.{steps.length > 0 && " The access token wasn't saved; you can delete it in Supabase now."}</p>
      {onClose && actions(null)}
    </div>
  );
}
