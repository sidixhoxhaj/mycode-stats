import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { Dataset, LimitHook, Rule, RuleKind, Settings as S, Tool } from "../types";
import { breakdown, fmtAgo, tildePath, toolName } from "../stats";
import { Screen } from "../components/Screen";
import { DesktopIcon, LaptopIcon } from "../components/Icons";
import { Button, Card, Dialog, ListRow, Pager, Segmented, Select, Switch, ToolTile, usePages } from "../ui";
import { SupabaseConnect } from "../components/SupabaseConnect";

const KINDS: { id: RuleKind; label: string; placeholder: string; text: string }[] = [
  { id: "config_folder", label: "Config folder", placeholder: "~/.claude-work", text: "Config folder is" },
  { id: "project_path", label: "Project folder", placeholder: "~/work  or  */company/*", text: "Project folder is" },
  { id: "account", label: "Login email", placeholder: "me@company.com  or  *@company.com", text: "Account is" },
];

const REFRESH = [1, 5, 10, 15, 30, 60];

/** Settings that save themselves shortly after each change, like System Settings. */
function useSettings(onSaved: () => void, version: number) {
  const [s, setS] = useState<S | null>(null);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved">("idle");
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef(false);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Read again after every load: sync may have brought profiles or folders from another device.
  // Not while a change waits to be saved, or the old copy would win.
  useEffect(() => {
    if (!pending.current) api.getSettings().then((x) => { if (!pending.current) setS(x); });
  }, [version]);
  const update = (p: Partial<S>) => {
    if (!s) return;
    const next = { ...s, ...p };
    setS(next);
    setSaved("saving");
    pending.current = true;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      await api.saveSettings(next);
      pending.current = false;
      setSaved("saved");
      onSaved();
    }, 700);
  };
  /** Saves at once, cancelling a pending save (which would overwrite this one). */
  const saveNow = async (next: S) => {
    window.clearTimeout(timer.current);
    pending.current = true;
    setS(next);
    await api.saveSettings(next).finally(() => { pending.current = false; });
    setSaved("saved");
  };
  return { s, update, saveNow, saved };
}

/** A row with a label (and a line under it) on the left and a control on the right. */
function Row({ label, sub, htmlFor, children }: { label: string; sub?: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <span className="ui-row-text">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {sub && <span>{sub}</span>}
      </span>
      {children}
    </div>
  );
}

export function SettingsView({ data, mobile, onSaved, onSyncNow, loading }: {
  data: Dataset | null;
  mobile: boolean;
  /** `sync`: also push and pull, after sync settings changed. */
  onSaved: (sync: boolean) => void;
  onSyncNow: () => void;
  loading: boolean;
}) {
  const { s, update, saveNow, saved } = useSettings(() => onSaved(false), data?.generated_at ?? 0);
  const [error, setError] = useState<string | null>(null);
  if (!s) return <Screen title="Settings" notices={false}>{null}</Screen>;

  return (
    <Screen title="Settings" sub={saved === "saving" ? "Saving…" : saved === "saved" ? "Saved" : undefined} notices={false}>
      {error && <div className="banner bad">{error}</div>}
      <div className="settings">
        {!mobile && (
          <div className="settings-col">
            <Sources data={data} s={s} update={update} />
            <ThisDevice s={s} update={update} onError={setError} onSaved={() => onSaved(false)} />
            <Profiles data={data} s={s} update={update} />
          </div>
        )}
        <div className="settings-col">
          <Sync data={data} s={s} update={update} saveNow={saveNow} mobile={mobile} onSaved={onSaved} onSyncNow={onSyncNow} loading={loading} onError={setError} />
        </div>
      </div>
    </Screen>
  );
}

type Upd = (p: Partial<S>) => void;

// ---- Sources ----

function Sources({ data, s, update }: { data: Dataset | null; s: S; update: Upd }) {
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const [tool, setTool] = useState<Tool>("claude-code");
  const extra = new Set([...s.claude_dirs, ...s.codex_dirs].map((d) => d.path));

  const remove = (p: string) =>
    update({ claude_dirs: s.claude_dirs.filter((d) => d.path !== p), codex_dirs: s.codex_dirs.filter((d) => d.path !== p) });
  const add = () => {
    const key = tool === "claude-code" ? "claude_dirs" : "codex_dirs";
    if (path.trim()) update({ [key]: [...s[key], { path: path.trim(), label: "" }] } as Partial<S>);
    setAdding(false);
    setPath("");
  };

  return (
    <div>
      <Card title="Sources">
        <div className="ui-rows">
          {data?.sources.map((src) => (
            <ListRow
              key={src.tool + src.path}
              leading={<ToolTile tool={src.tool} />}
              title={<span title={src.path}>{tildePath(src.path)}</span>}
              sub={`${toolName(src.tool)} · ${src.account} · ${src.files} files`}
              trailing={extra.has(src.path) ? <Button variant="plain" onClick={() => remove(src.path)}>Remove</Button> : undefined}
            />
          ))}
          {!data?.sources.length && <p className="ui-empty">No Claude Code or Codex folders found yet.</p>}
          <Row label="Find folders automatically" sub="~/.claude*, ~/.codex*, CLAUDE_CONFIG_DIR and CODEX_HOME">
            <Switch label="Find folders automatically" checked={s.auto_detect} onChange={(v) => update({ auto_detect: v })} />
          </Row>
        </div>
        <div className="card-foot">
          <Button variant="plain" onClick={() => setAdding(true)} aria-haspopup="dialog">Add Folder…</Button>
        </div>
      </Card>
      <p className="ui-hint">Found automatically. Add a folder if you keep Claude Code or Codex somewhere else. Each folder counts as one account.</p>

      <Dialog
        open={adding}
        onClose={() => setAdding(false)}
        title="Add a folder"
        body="Pick the config folder of a Claude Code or Codex install the app didn't find."
        actions={
          <>
            <Button onClick={() => setAdding(false)}>Cancel</Button>
            <Button variant="primary" onClick={add} disabled={!path.trim()}>Add Folder</Button>
          </>
        }
      >
        <label>
          Folder
          <span className="field-row">
            <input className="ui-field" value={path} onChange={(e) => setPath(e.target.value)} placeholder="~/.claude-client" />
            <Button onClick={async () => { const p = await api.pickFolder(); if (p) setPath(p); }}>Choose…</Button>
          </span>
        </label>
        <div className="field-col">
          <span>Tool</span>
          <Segmented label="Tool" options={[{ id: "claude-code", label: "Claude Code" }, { id: "codex", label: "Codex" }]} value={tool} onChange={setTool} />
        </div>
      </Dialog>
    </div>
  );
}

// ---- This device ----

function ThisDevice({ s, update, onError, onSaved }: { s: S; update: Upd; onError: (e: string) => void; onSaved: () => void }) {
  const [autostart, setAutostart] = useState(false);
  const [hooks, setHooks] = useState<LimitHook[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.autostart().then(setAutostart).catch(() => {});
    api.claudeLimitHooks().then(setHooks).catch(() => {});
  }, []);
  const minutes = REFRESH.includes(s.refresh_minutes) ? REFRESH : [...REFRESH, s.refresh_minutes].sort((a, b) => a - b);
  const unreadable = hooks.filter((h) => h.state === "unreadable");

  return (
    <Card title="This device">
      <div className="ui-rows">
        <Row label="Name" htmlFor="dev-name">
          <input id="dev-name" className="ui-field" value={s.machine_name} onChange={(e) => update({ machine_name: e.target.value })} />
        </Row>
        <Row label="Refresh" htmlFor="dev-refresh">
          <Select id="dev-refresh" value={s.refresh_minutes} onChange={(e) => update({ refresh_minutes: Number(e.target.value) })}>
            {minutes.map((m) => <option key={m} value={m}>{m === 1 ? "Every minute" : `Every ${m} minutes`}</option>)}
          </Select>
        </Row>
        <Row label="Open at login" sub="Starts in the menu bar, without a window">
          <Switch
            label="Open at login"
            checked={autostart}
            onChange={(on) => api.setAutostart(on).then(() => setAutostart(on)).catch((err) => onError(String(err)))}
          />
        </Row>
        {hooks.length > 0 && (
          <Row label="Show Claude plan limits" sub="Adds a small step to Claude Code's status line to read your 5-hour and weekly use">
            <Switch
              label="Show Claude plan limits"
              checked={hooks.some((h) => h.state === "on")}
              disabled={busy}
              onChange={(on) => {
                setBusy(true);
                api.setClaudeLimitHooks(on)
                  .then((h) => { setHooks(h); onSaved(); })
                  .catch((err) => onError(String(err)))
                  .finally(() => setBusy(false));
              }}
            />
          </Row>
        )}
      </div>
      {unreadable.length > 0 && (
        <p className="error">Can't read settings.json in {unreadable.map((h) => h.path).join(", ")}. Fix it first.</p>
      )}
    </Card>
  );
}

// ---- Profiles ----

function ruleText(r: Rule) {
  return `${KINDS.find((k) => k.id === r.kind)?.text ?? ""} ${r.pattern || "…"}`;
}

function Profiles({ data, s, update }: { data: Dataset | null; s: S; update: Upd }) {
  const ps = s.profiles;
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; rules: Rule[]; isDefault: boolean }>({ name: "", rules: [], isDefault: false });
  // Rules are checked top to bottom, so the default profile ("Everything else") goes last.
  const ordered = [...ps.profiles.filter((p) => p !== ps.default_profile), ps.default_profile];
  const pages = usePages(ordered, 3);

  const open = (name: string | null) => {
    setEditing(name ?? "");
    setDraft(name
      ? { name, rules: ps.rules.filter((r) => r.profile === name), isDefault: ps.default_profile === name }
      : { name: "", rules: [{ kind: "account", pattern: "", profile: "" }], isDefault: false });
  };
  const save = () => {
    const name = draft.name.trim();
    if (!name) return;
    const old = editing || null;
    const others = ps.rules.filter((r) => r.profile !== old);
    const profiles = old ? ps.profiles.map((p) => (p === old ? name : p)) : ps.profiles.includes(name) ? ps.profiles : [...ps.profiles, name];
    update({
      profiles: {
        profiles,
        rules: [...others, ...draft.rules.filter((r) => r.pattern.trim()).map((r) => ({ ...r, profile: name }))],
        default_profile: draft.isDefault ? name : ps.default_profile === old ? name : ps.default_profile,
      },
    });
    setEditing(null);
  };
  const removeProfile = () => {
    const old = editing;
    if (!old || ps.profiles.length < 2) return;
    update({
      profiles: {
        profiles: ps.profiles.filter((p) => p !== old),
        rules: ps.rules.filter((r) => r.profile !== old),
        default_profile: ps.default_profile === old ? ps.profiles.find((p) => p !== old)! : ps.default_profile,
      },
    });
    setEditing(null);
  };
  const setRule = (i: number, p: Partial<Rule>) => setDraft({ ...draft, rules: draft.rules.map((r, j) => (j === i ? { ...r, ...p } : r)) });

  return (
    <div>
      <Card title="Profiles" actions={<Pager name="profiles" pages={pages} />}>
        <div className="ui-rows">
          {pages.items.map((p) => {
            const rules = ps.rules.filter((r) => r.profile === p);
            const sub = p === ps.default_profile
              ? (rules.length ? `${ruleText(rules[0])}, or everything else` : "Everything else")
              : rules.length ? ruleText(rules[0]) + (rules.length > 1 ? ` and ${rules.length - 1} more` : "") : "No rules yet";
            return <ListRow key={p} title={p} sub={sub} onClick={() => open(p)} label={`Edit ${p}`} />;
          })}
        </div>
        <div className="card-foot">
          <Button variant="plain" onClick={() => open(null)} aria-haspopup="dialog">Add Profile…</Button>
        </div>
      </Card>
      <p className="ui-hint">
        Splits usage into profiles such as Work and Personal. Checked in this order: config folder rules, project folder
        rules, the account logged in at the time, then the default. The app notes account switches while it runs.
        {data?.tracking_since ? ` Tracking since ${new Date(data.tracking_since * 1000).toLocaleDateString()}.` : ""}
      </p>

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing ? `Edit ${editing}` : "Add a profile"}
        actions={
          <>
            {editing && ps.profiles.length > 1 && <Button variant="danger" onClick={removeProfile} className="push-left">Delete Profile</Button>}
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" onClick={save} disabled={!draft.name.trim()}>Save</Button>
          </>
        }
      >
        <label>
          Name
          <input className="ui-field" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Work" />
        </label>
        <div className="field-col">
          <span>Usage goes here when</span>
          {draft.rules.map((r, i) => (
            <div className="rule-row" key={i}>
              <Select aria-label="Rule type" value={r.kind} onChange={(e) => setRule(i, { kind: e.target.value as RuleKind })}>
                {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
              </Select>
              <input className="ui-field" aria-label="Pattern" placeholder={KINDS.find((k) => k.id === r.kind)?.placeholder} value={r.pattern} onChange={(e) => setRule(i, { pattern: e.target.value })} />
              <Button variant="plain" onClick={() => setDraft({ ...draft, rules: draft.rules.filter((_, j) => j !== i) })}>Remove</Button>
            </div>
          ))}
          <Button variant="plain" onClick={() => setDraft({ ...draft, rules: [...draft.rules, { kind: "project_path", pattern: "", profile: "" }] })}>Add Rule</Button>
        </div>
        <Row label="Use for everything else">
          <Switch label="Use for everything else" checked={draft.isDefault} onChange={(v) => setDraft({ ...draft, isDefault: v })} />
        </Row>
      </Dialog>
    </div>
  );
}

// ---- Sync, devices, account ----

function Sync({ data, s, update, saveNow, mobile, onSaved, onSyncNow, loading, onError }: {
  data: Dataset | null;
  s: S;
  update: Upd;
  saveNow: (s: S) => Promise<void>;
  mobile: boolean;
  onSaved: (sync: boolean) => void;
  onSyncNow: () => void;
  loading: boolean;
  onError: (e: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const signedIn = data?.sync.signed_in_as;
  const machines = data?.machines ?? [];
  const usage = useMemo(() => new Map(breakdown(data?.records ?? [], (r) => r.machine).map((b) => [b.key, b])), [data?.records]);
  const devices = useMemo(() => [...machines].sort((a, b) => Number(b.local) - Number(a.local) || b.last_sync - a.last_sync), [machines]);
  const pages = usePages(devices, 3);
  const on = mobile ? !!signedIn : s.sync_enabled && !!signedIn;

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await fn();
      if (r) setNote(r);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const statusSub = data?.sync.error
    ? data.sync.error
    : on
      ? `${data?.sync.last_push ? `Last synced ${fmtAgo(data.sync.last_push)}` : "Not synced yet"} · ${machines.length} device${machines.length === 1 ? "" : "s"}`
      : "Only this device's usage is shown";

  return (
    <>
      <div className="ui-card sync-status">
        <span className={`sync-icon${on ? " on" : ""}`} aria-hidden="true">
          <svg viewBox="0 0 20 20" className="icon"><path d="M4.2 8.5a6 6 0 0 1 10.6-2.2M15.8 11.5a6 6 0 0 1-10.6 2.2" /><path d="M15.2 3.4v3.2H12M4.8 16.6v-3.2H8" /></svg>
        </span>
        <span className="ui-row-text">
          <span>{on ? "Sync is on" : "Sync is off"}</span>
          <span>{statusSub}</span>
        </span>
        {on ? (
          <Button variant="primary" onClick={onSyncNow} disabled={loading}>{loading ? "Syncing…" : "Sync Now"}</Button>
        ) : !mobile && signedIn ? (
          <Button variant="primary" onClick={() => { update({ sync_enabled: true }); onSaved(true); }}>Turn On</Button>
        ) : null}
      </div>

      {devices.length > 0 && (
        <Card title="Devices" actions={<Pager name="devices" pages={pages} />}>
          <div className="ui-rows">
            {pages.items.map((m) => {
              const u = usage.get(m.name);
              const stale = !m.local && m.last_sync > 0 && Date.now() / 1000 - m.last_sync > 2 * 86400;
              const laptop = /book|laptop/i.test(m.name);
              const Icon = laptop ? LaptopIcon : DesktopIcon;
              return (
                <ListRow
                  key={m.name}
                  leading={<span className={`device-icon ${laptop ? "laptop" : "desktop"}`}><Icon /></span>}
                  title={<>{m.name}{m.local && <span className="badge accent">This device</span>}</>}
                  sub={
                    <span className="device-status">
                      <i className={stale ? "warn" : "ok"} aria-hidden="true" />
                      {m.local ? (on ? "Up to date" : "Here") : m.last_sync ? `Synced ${fmtAgo(m.last_sync)}` : "Not synced yet"}
                    </span>
                  }
                  trailing={u ? <span className="muted">{u.sessions} sessions · {u.projects} project{u.projects === 1 ? "" : "s"}</span> : undefined}
                />
              );
            })}
          </div>
        </Card>
      )}

      <Dialog
        open={connecting}
        onClose={() => setConnecting(false)}
        title="Set up sync"
        actions={<Button onClick={() => setConnecting(false)}>Close</Button>}
      >
        {connecting && (
          <SupabaseConnect
            onConnected={async () => {
              // Take the saved project as the settings now, so a pending save can't undo it.
              await saveNow(await api.getSettings());
              onSaved(true);
            }}
          />
        )}
      </Dialog>

      <Card title="Account">
        <div className="ui-rows">
          {signedIn ? (
            <ListRow
              leading={<span className="avatar" aria-hidden="true">{signedIn[0]?.toUpperCase()}</span>}
              title={signedIn}
              sub={`Signed in on ${machines.filter((m) => m.local || m.last_sync).length} device${machines.length === 1 ? "" : "s"}`}
              trailing={<Button disabled={busy} onClick={() => run(async () => { await api.signOut(); onSaved(false); return "Signed out"; })}>Sign Out</Button>}
            />
          ) : (
            <>
            {!mobile && (
              <ListRow
                title="Set up sync with Supabase"
                sub="Connect your Supabase account, and the app makes the project, tables and your sync account."
                trailing={<Button variant="primary" onClick={() => setConnecting(true)}>Set Up…</Button>}
              />
            )}
            <form
              className="signin"
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  await saveNow({ ...s, sync_enabled: true });
                  const who = await api.signIn(email, password);
                  setPassword("");
                  onSaved(true);
                  return `Signed in as ${who}`;
                });
              }}
            >
              <input className="ui-field" type="email" placeholder="Email" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              <input className="ui-field" type="password" placeholder="Password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              <Button type="submit" variant="primary" disabled={busy}>Sign In</Button>
            </form>
            </>
          )}
          <Row label="Supabase URL" htmlFor="sb-url">
            <input id="sb-url" className="ui-field" placeholder="https://xxxx.supabase.co" value={s.supabase.url} onChange={(e) => update({ supabase: { ...s.supabase, url: e.target.value } })} />
          </Row>
          <Row label="Publishable key" htmlFor="sb-key">
            <input id="sb-key" className="ui-field" placeholder="sb_publishable_…" value={s.supabase.key} onChange={(e) => update({ supabase: { ...s.supabase, key: e.target.value } })} />
          </Row>
          {!mobile && signedIn && (
            <Row label="Sync this device">
              <Switch label="Sync this device" checked={s.sync_enabled} onChange={(v) => { update({ sync_enabled: v }); }} />
            </Row>
          )}
        </div>
        {note && <p className="ui-hint">{note}</p>}
        {!signedIn && <p className="ui-hint">The email and password of a user in your Supabase project (Authentication → Users).</p>}
        <div className="privacy">
          <div className="privacy-row">
            <span className="privacy-icon out" aria-hidden="true">
              <svg viewBox="0 0 20 20" className="icon"><path d="M6 15.5h8.2a3.3 3.3 0 0 0 .4-6.6 4.8 4.8 0 0 0-9.2 1.2A2.7 2.7 0 0 0 6 15.5Z" /></svg>
            </span>
            <div>
              <h3>What goes to Supabase</h3>
              <ul>
                <li>Tokens and models</li><li>Project folder names</li><li>Session times and tool-call counts</li>
                <li>Account email and profile</li><li>Plan limits</li><li>Profiles and home folder names</li>
              </ul>
            </div>
          </div>
          <div className="privacy-row">
            <span className="privacy-icon stays" aria-hidden="true">
              <svg viewBox="0 0 20 20" className="icon"><path d="M10 2.8 4.2 5v4.6c0 3.6 2.4 6.4 5.8 7.6 3.4-1.2 5.8-4 5.8-7.6V5L10 2.8Z" /><path d="m7.4 10 1.8 1.8 3.5-3.6" /></svg>
            </span>
            <div>
              <h3>What stays on this device</h3>
              <ul><li>Prompts and replies</li><li>File contents and tool inputs</li><li>Full folder paths</li></ul>
            </div>
          </div>
        </div>
      </Card>

      {!mobile && signedIn && (
        <Card title="Danger zone" className="danger-zone">
          <Row label="Remove this device's data from sync" sub="Deletes what this device uploaded. Your local logs stay.">
            <Button variant="destructive" onClick={() => setConfirm(true)} aria-haspopup="dialog">Remove…</Button>
          </Row>
        </Card>
      )}

      <Dialog
        alert
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Remove this device's data from sync?"
        body={`Deletes the usage that ${data?.machine ?? "this device"} uploaded. Other devices stop seeing it. Your local logs stay, and you can sync again later.`}
        actions={
          <>
            <Button onClick={() => setConfirm(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirm(false);
                run(async () => { await api.deleteMachineData(); onSaved(true); return "This device's synced data was removed."; });
              }}
            >
              Remove
            </Button>
          </>
        }
      />
    </>
  );
}
