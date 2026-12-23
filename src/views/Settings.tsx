import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { Dataset, LimitHook, Settings as S, Tool } from "../types";
import { type AccountTotal, accountTotals, breakdown, fmtAgo, tildePath, toolName } from "../stats";
import { DeviceAccounts } from "../components/Accounts";
import { Screen } from "../components/Screen";
import { CloseIcon, CloudIcon, DesktopIcon, FolderIcon, LaptopIcon, SettingsIcon } from "../components/Icons";
import { Button, Card, CopyAddress, Dialog, IconButton, ListRow, Segmented, Select, Switch, ToolTile } from "../ui";
import { SupabaseConnect, projectHost } from "../components/SupabaseConnect";
import { orderedProfiles, ProfileRule, useProfileEditor } from "../components/ProfileEditor";
import { RELEASES_PAGE } from "../components/UpdateBanner";
import type { Updates } from "../useUpdates";
import { numericDate } from "../locale";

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

/** A titled group of rows, like a System Settings box: heading above, explanation below. */
function Group({ title, foot, danger, children }: { title?: string; foot?: React.ReactNode; danger?: boolean; children: React.ReactNode }) {
  return (
    <section className={`set-group${danger ? " set-group--danger" : ""}`} aria-label={title}>
      {title && <h3>{title}</h3>}
      <Card className={danger ? "danger-zone" : undefined}>{children}</Card>
      {foot && <p className="ui-hint">{foot}</p>}
    </section>
  );
}

type SectionId = "general" | "sources" | "sync";
const SECTIONS: { id: SectionId; label: string; about: string; icon: React.ReactNode }[] = [
  { id: "general", label: "General", about: "This device, refresh and updates.", icon: <SettingsIcon /> },
  { id: "sources", label: "Config", about: "Where the app finds your Claude Code and Codex logs, and how your usage splits into profiles such as Work and Personal.", icon: <FolderIcon /> },
  { id: "sync", label: "Data Sync", about: "Usage this device keeps, and seeing it from all your devices through your own Supabase project.", icon: <CloudIcon /> },
];
const SECTION_KEY = "settings-section";

export function SettingsView({ data, updates, version, onSaved, onSyncNow, loading }: {
  data: Dataset | null;
  updates: Updates;
  version: string;
  /** `sync`: also push and pull, after sync settings changed. */
  onSaved: (sync: boolean) => void;
  onSyncNow: () => void;
  loading: boolean;
}) {
  const { s, update, saveNow, saved } = useSettings(() => onSaved(false), data?.generated_at ?? 0);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<SectionId>(() => {
    const saved = sessionStorage.getItem(SECTION_KEY)?.replace("profiles", "sources").replace("data", "sync");
    return SECTIONS.some((x) => x.id === saved) ? (saved as SectionId) : "general";
  });
  if (!s) return <Screen title="Settings" notices={false}>{null}</Screen>;

  const pick = (id: SectionId) => {
    setSection(id);
    sessionStorage.setItem(SECTION_KEY, id);
  };
  const current = SECTIONS.find((x) => x.id === section)!;
  const done = () => onSaved(false);

  return (
    <Screen
      title="Settings"
      sub={saved === "saving" ? "Saving…" : saved === "saved" ? "Saved" : undefined}
      notices={false}
    >
      <div className="settings">
        <nav className="set-menu" aria-label="Settings">
          {SECTIONS.map((x) => (
            <button key={x.id} type="button" aria-current={x.id === section ? "page" : undefined} onClick={() => pick(x.id)}>
              <span aria-hidden="true">{x.icon}</span>
              {x.label}
            </button>
          ))}
        </nav>
        <div className="set-pane" key={section}>
          <header className="set-head">
            <h2 className="sr-only">{current.label}</h2>
            <p>{current.about}</p>
          </header>
          {error && <div className="banner bad" role="alert">{error}</div>}
          {section === "general" && (
            <div className="set-cols">
              <ThisDevice s={s} update={update} onError={setError} onSaved={done} />
              <UpdatesCard updates={updates} version={version} s={s} update={update} />
            </div>
          )}
          {section === "sources" && (
            <div className="set-cols set-cols--3-2">
              <Sources data={data} s={s} update={update} />
              <Profiles data={data} s={s} update={update} />
            </div>
          )}
          {section === "sync" && (
            <>
              <Sync data={data} s={s} update={update} saveNow={saveNow} onSaved={onSaved} onSyncNow={onSyncNow} loading={loading} onError={setError}>
                <HistoryCard data={data} onError={setError} onSaved={done} />
              </Sync>
              <DangerZone data={data} onError={setError} onSaved={done} />
            </>
          )}
        </div>
      </div>
    </Screen>
  );
}

type Upd = (p: Partial<S>) => void;

// ---- Updates (ADR 0017) ----

function UpdatesCard({ updates, version, s, update }: { updates: Updates; version: string; s: S; update: Upd }) {
  const { state, check, install } = updates;
  const sub =
    state.kind === "checking" ? "Checking…"
    : state.kind === "current" ? `Up to date · checked ${fmtAgo(state.checkedAt / 1000)}`
    : state.kind === "available" ? `Version ${state.info.version} is available`
    : state.kind === "installing" ? (state.step === "download" ? `Downloading ${state.info.version}…` : `Installing ${state.info.version}…`)
    : state.kind === "error" ? state.message
    : "The app only installs updates signed by Token Usage.";
  const canInstall = state.kind === "available" && !state.info.manual;
  return (
    <Group title="Updates">
      <div className="ui-rows">
        <Row label={version ? `Token Usage ${version}` : "Token Usage"} sub={sub}>
          {canInstall ? (
            <Button variant="primary" onClick={install}>Update &amp; Restart</Button>
          ) : (
            <Button onClick={check} disabled={state.kind === "checking" || state.kind === "installing"}>Check for Updates</Button>
          )}
        </Row>
        {state.kind === "available" && state.info.manual && (
          <Row label="Get it from GitHub" sub="Install the .deb or .rpm over this one">
            <CopyAddress address={RELEASES_PAGE} label="Releases page" />
          </Row>
        )}
        <Row label="Check automatically" sub="At start and once a day. Asks GitHub for the newest version; sends nothing else.">
          <Switch label="Check automatically" checked={s.check_updates ?? true} onChange={(on) => update({ check_updates: on })} />
        </Row>
      </div>
    </Group>
  );
}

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
    <>
      <Group
        title="Folders"
        foot="Found automatically. Add a folder if you keep Claude Code or Codex somewhere else. Each folder counts as one account."
      >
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
      </Group>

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
    </>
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
    <Group
      title="This device"
      foot={unreadable.length > 0 ? <span className="error">Can't read settings.json in {unreadable.map((h) => h.path).join(", ")}. Fix it first.</span> : undefined}
    >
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
    </Group>
  );
}

// ---- Saved history (ADR 0020) ----

function HistoryCard({ data, onError, onSaved }: { data: Dataset | null; onError: (e: string) => void; onSaved: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const since = data?.history_since ? numericDate(new Date(data.history_since * 1000)) : null;
  const kept = data?.history_kept ?? 0;
  return (
    <Group title="Saved history">
      <div className="ui-rows">
        <Row
          label={since ? `Goes back to ${since}` : "No usage yet"}
          sub={kept > 0
            ? "Includes usage whose logs Claude Code or Codex have since deleted."
            : "Keeps your usage on this device after Claude Code or Codex delete old logs."}
        >
          <Button onClick={() => setConfirm(true)} aria-haspopup="dialog" disabled={!since}>Clear</Button>
        </Row>
      </div>
      <Dialog
        alert
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Clear saved history?"
        body="Removes usage whose logs are gone from this device. Usage still in your logs comes back right away, and synced copies stay."
        actions={
          <>
            <Button onClick={() => setConfirm(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirm(false);
                api.clearHistory().then(onSaved).catch((err) => onError(String(err)));
              }}
            >
              Clear
            </Button>
          </>
        }
      />
    </Group>
  );
}

// ---- Profiles ----

function Profiles({ data, s, update }: { data: Dataset | null; s: S; update: Upd }) {
  const ps = s.profiles;
  const editor = useProfileEditor(ps, (profiles) => update({ profiles }));

  return (
    <>
      <Group
        title="Profiles"
        foot={<>
          Checked in this order: config folder rules, project folder rules, the account logged in at the time, then the
          default. The app notes account switches while it runs.
          {data?.tracking_since ? ` Tracking since ${numericDate(new Date(data.tracking_since * 1000))}.` : ""}
        </>}
      >
        <div className="ui-rows">
          {orderedProfiles(ps).map((p) => <ListRow key={p} title={p} trailing={<ProfileRule ps={ps} p={p} />} onClick={() => editor.open(p)} label={`Edit ${p}`} />)}
        </div>
        <div className="card-foot">
          <Button variant="plain" onClick={() => editor.open(null)} aria-haspopup="dialog">Add Profile…</Button>
        </div>
      </Group>
      {editor.dialog}
    </>
  );
}

// ---- Danger zone ----

function DangerZone({ data, onSaved, onError }: { data: Dataset | null; onSaved: () => void; onError: (e: string) => void }) {
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!data?.sync.signed_in_as && !note) return null;
  return (
    <>
      <Group title="Danger zone" danger>
        <Row label="Remove this device's data from sync" sub={note ?? "Deletes what this device uploaded and turns off sync here. Your local usage stays."}>
          <Button variant="destructive" onClick={() => setConfirm(true)} aria-haspopup="dialog" disabled={!data?.sync.signed_in_as}>Remove</Button>
        </Row>
      </Group>
      <Dialog
        alert
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Remove this device's data from sync?"
        body={`Deletes the usage that ${data?.machine ?? "this device"} uploaded, and turns off sync on this device so it isn't uploaded again. Other devices stop seeing it. Your local usage stays; turning sync back on uploads it again.`}
        actions={
          <>
            <Button onClick={() => setConfirm(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirm(false);
                api.deleteMachineData()
                  .then(() => { setNote("This device's synced data was removed, and sync is off here."); onSaved(); })
                  .catch((e) => onError(String(e)));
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

// ---- Sync, devices, account ----

function Sync({ data, s, update, saveNow, onSaved, onSyncNow, loading, onError, children }: {
  data: Dataset | null;
  s: S;
  update: Upd;
  saveNow: (s: S) => Promise<void>;
  onSaved: (sync: boolean) => void;
  onSyncNow: () => void;
  loading: boolean;
  onError: (e: string) => void;
  /** Shown under Devices, in the same column. */
  children?: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState(false);
  /** The device whose Remove was clicked, while the confirmation is open. */
  const [removing, setRemoving] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const signedIn = data?.sync.signed_in_as;
  const machines = data?.machines ?? [];
  const usage = useMemo(() => new Map(breakdown(data?.records ?? [], (r) => r.machine).map((b) => [b.key, b])), [data?.records]);
  const accountsOn = useMemo(() => {
    const by = new Map<string, NonNullable<typeof data>["records"]>();
    for (const r of data?.records ?? []) by.get(r.machine)?.push(r) ?? by.set(r.machine, [r]);
    return new Map<string, AccountTotal[]>([...by].map(([name, rs]) => [name, accountTotals(rs)]));
  }, [data?.records]);
  const devices = useMemo(() => [...machines].sort((a, b) => Number(b.local) - Number(a.local) || b.last_sync - a.last_sync), [machines]);
  const on = s.sync_enabled && !!signedIn;
  /** A project is already connected here, so signing in is all that's left. */
  const known = !!(s.supabase.url && s.supabase.key);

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
      : "";

  return (
    <>
      {!signedIn && (
        <Card as="div" className="sync-hero">
          <span className="sync-hero-icon" aria-hidden="true">
            <svg viewBox="0 0 20 20" className="icon"><path d="M4.2 8.5a6 6 0 0 1 10.6-2.2M15.8 11.5a6 6 0 0 1-10.6 2.2" /><path d="M15.2 3.4v3.2H12M4.8 16.6v-3.2H8" /></svg>
          </span>
          <div className="sync-hero-text">
            <h3>{known ? "Sign in to see all your devices" : "See usage from all your devices"}</h3>
            <p>
              {known
                ? `Your sync project is ${projectHost(s.supabase.url)}. Sign in with the same account as on your other devices.`
                : "Add up usage from every computer you use, through your own free Supabase project. Only counts leave this device."}
            </p>
          </div>
          <Button variant="primary" onClick={() => setConnecting(true)} aria-haspopup="dialog">{known ? "Sign In…" : "Set Up Sync…"}</Button>
        </Card>
      )}
      {signedIn && !on && (
        <Card as="div" className="sync-hero">
          <span className="sync-hero-icon" aria-hidden="true">
            <svg viewBox="0 0 20 20" className="icon"><path d="M4.2 8.5a6 6 0 0 1 10.6-2.2M15.8 11.5a6 6 0 0 1-10.6 2.2" /><path d="M15.2 3.4v3.2H12M4.8 16.6v-3.2H8" /></svg>
          </span>
          <div className="sync-hero-text">
            <h3>Sync is off on this device</h3>
            <p>Only this device's usage is shown. Signed in as {signedIn}.</p>
          </div>
          <Button variant="primary" onClick={() => { update({ sync_enabled: true }); onSaved(true); }}>Turn On</Button>
        </Card>
      )}
      {on && (
        <Group foot={note ?? undefined}>
          <div className="ui-rows">
            <ListRow
              leading={<span className="avatar" aria-hidden="true">{signedIn[0]?.toUpperCase()}</span>}
              title={signedIn}
              sub={
                <span className="device-status">
                  <i className={data?.sync.error ? "warn" : "ok"} aria-hidden="true" />
                  {statusSub}
                </span>
              }
              trailing={
                <span className="device-trailing">
                  <Button variant="primary" onClick={onSyncNow} disabled={loading}>{loading ? "Syncing…" : "Sync Now"}</Button>
                  <Button disabled={busy} onClick={() => run(async () => { await api.signOut(); onSaved(false); return "Signed out"; })}>Sign Out</Button>
                </span>
              }
            />
            <Row label="Sync this device">
              <Switch label="Sync this device" checked={s.sync_enabled} onChange={(v) => { update({ sync_enabled: v }); if (v) onSaved(true); }} />
            </Row>
          </div>
        </Group>
      )}

      {on && data?.sync.schema_outdated && (
        <div className="banner" role="status">
          Your Supabase project needs an update before skills, hooks, branches and usage resets can sync. Run
          the new files in supabase/migrations (0003 and 0004) in its SQL editor, or set up sync again
          with an access token. Everything else keeps syncing.
        </div>
      )}

      <Dialog
        alert
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing ?? ""}?`}
        body="Its synced usage is deleted, and it disappears from all your devices. If that computer syncs again, it comes back."
        actions={
          <>
            <Button onClick={() => setRemoving(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                const name = removing;
                setRemoving(null);
                if (!name) return;
                run(async () => {
                  await api.removeDevice(name);
                  onSyncNow();
                  return `${name} was removed.`;
                });
              }}
            >
              Remove
            </Button>
          </>
        }
      />

      <Dialog
        open={connecting}
        onClose={() => setConnecting(false)}
        title={known ? "Sign in to sync" : "Set up sync"}
      >
        {connecting && (
          <SupabaseConnect
            saved={known ? s.supabase : undefined}
            onClose={() => setConnecting(false)}
            onConnected={async () => {
              // Take the saved project as the settings now, so a pending save can't undo it.
              await saveNow(await api.getSettings());
              onSaved(true);
            }}
          />
        )}
      </Dialog>

      {on ? (
        <div className="set-cols set-cols--side">
          <div className="set-stack">
      {devices.length > 0 && (
        <Group title="Devices">
          <div className="ui-rows">
            {devices.map((m) => {
              const u = usage.get(m.name);
              const stale = !m.local && m.last_sync > 0 && Date.now() / 1000 - m.last_sync > 2 * 86400;
              const laptop = /book|laptop/i.test(m.name);
              const Icon = laptop ? LaptopIcon : DesktopIcon;
              return (
                <ListRow
                  key={m.name}
                  leading={<span className={`device-icon ${laptop ? "laptop" : "desktop"}`}><Icon /></span>}
                  title={<>{m.name}{m.local && <span className="badge accent">This device</span>}<DeviceAccounts device={m.name} accounts={accountsOn.get(m.name) ?? []} /></>}
                  sub={
                    <span className="device-status">
                      <i className={stale ? "warn" : "ok"} aria-hidden="true" />
                      {m.local ? (on ? "Up to date" : "Here") : m.last_sync ? `Synced ${fmtAgo(m.last_sync)}` : "Not synced yet"}
                    </span>
                  }
                  trailing={
                    <span className="device-trailing">
                      {u && <span className="muted">{u.sessions} sessions · {u.projects} project{u.projects === 1 ? "" : "s"}</span>}
                      {!m.local && signedIn && (
                        <IconButton
                          label={`Remove ${m.name}`}
                          disabled={busy}
                          aria-haspopup="dialog"
                          onClick={() => setRemoving(m.name)}
                        >
                          <CloseIcon />
                        </IconButton>
                      )}
                    </span>
                  }
                />
              );
            })}
          </div>
        </Group>
      )}




            {children}
          </div>
          <Group title="What syncs" foot={PRIVACY_FOOT}>
            <div className="privacy privacy--side">
              <SyncsOut />
              <StaysHere />
            </div>
          </Group>
        </div>
      ) : (
        <>
      <section className="set-group" aria-labelledby="what-syncs">
        <h3 id="what-syncs">What syncs</h3>
        <div className="set-cols set-cols--even">
          <Card className="privacy"><SyncsOut /></Card>
          <Card className="privacy"><StaysHere /></Card>
        </div>
        <p className="ui-hint">{PRIVACY_FOOT}</p>
      </section>
          {children}
        </>
      )}
    </>
  );
}

const PRIVACY_FOOT = "Only counts and names leave this device, to your own Supabase project.";

function SyncsOut() {
  return (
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
  );
}

function StaysHere() {
  return (
    <div className="privacy-row">
      <span className="privacy-icon stays" aria-hidden="true">
        <svg viewBox="0 0 20 20" className="icon"><path d="M10 2.8 4.2 5v4.6c0 3.6 2.4 6.4 5.8 7.6 3.4-1.2 5.8-4 5.8-7.6V5L10 2.8Z" /><path d="m7.4 10 1.8 1.8 3.5-3.6" /></svg>
      </span>
      <div>
        <h3>What stays on this device</h3>
        <ul><li>Prompts and replies</li><li>File contents and tool inputs</li><li>Full folder paths</li></ul>
      </div>
    </div>
  );
}
