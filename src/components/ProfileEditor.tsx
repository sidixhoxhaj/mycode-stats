import { useState } from "react";
import type { ProfileSettings, Rule, RuleKind } from "../types";
import { Button, Dialog, Select, Switch } from "../ui";

export const RULE_KINDS: { id: RuleKind; label: string; placeholder: string; text: string }[] = [
  { id: "config_folder", label: "Config folder", placeholder: "~/.claude-work", text: "Config folder is" },
  { id: "project_path", label: "Project folder", placeholder: "~/work  or  */company/*", text: "Project folder is" },
  { id: "account", label: "Login email", placeholder: "me@company.com  or  *@company.com", text: "Account is" },
];

export function ruleText(r: Rule) {
  return `${RULE_KINDS.find((k) => k.id === r.kind)?.text ?? ""} ${r.pattern || "…"}`;
}

/** What a profile row says about its rules. */
function profileSub(ps: ProfileSettings, p: string) {
  const rules = ps.rules.filter((r) => r.profile === p);
  if (p === ps.default_profile) return rules.length ? `${ruleText(rules[0])}, or everything else` : "Everything else";
  return rules.length ? ruleText(rules[0]) + (rules.length > 1 ? ` and ${rules.length - 1} more` : "") : "No rules yet";
}

/** The rule on the right of a profile row; the full text shows on hover when it's cut. */
export function ProfileRule({ ps, p }: { ps: ProfileSettings; p: string }) {
  const text = profileSub(ps, p);
  return <span className="profile-rule" title={text}>{text}</span>;
}

/** Profiles in the order rules are checked: the default ("everything else") last. */
export function orderedProfiles(ps: ProfileSettings) {
  return [...ps.profiles.filter((p) => p !== ps.default_profile), ps.default_profile];
}

/**
 * The profile editor sheet, shared by Settings and setup. `open(name)` edits a profile,
 * `open(null, rule)` adds one, optionally starting with a rule (from an example).
 */
export function useProfileEditor(ps: ProfileSettings, onChange: (ps: ProfileSettings) => void) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; rules: Rule[]; isDefault: boolean }>({ name: "", rules: [], isDefault: false });

  const open = (name: string | null, start?: { kind: RuleKind; pattern: string }) => {
    setEditing(name ?? "");
    setDraft(name
      ? { name, rules: ps.rules.filter((r) => r.profile === name), isDefault: ps.default_profile === name }
      : { name: "", rules: [{ kind: start?.kind ?? "account", pattern: start?.pattern ?? "", profile: "" }], isDefault: false });
  };
  const save = () => {
    const name = draft.name.trim();
    if (!name) return;
    const old = editing || null;
    const others = ps.rules.filter((r) => r.profile !== old);
    const profiles = old ? ps.profiles.map((p) => (p === old ? name : p)) : ps.profiles.includes(name) ? ps.profiles : [...ps.profiles, name];
    onChange({
      profiles,
      rules: [...others, ...draft.rules.filter((r) => r.pattern.trim()).map((r) => ({ ...r, pattern: r.pattern.trim(), profile: name }))],
      default_profile: draft.isDefault ? name : ps.default_profile === old ? name : ps.default_profile,
    });
    setEditing(null);
  };
  const remove = () => {
    const old = editing;
    if (!old || ps.profiles.length < 2) return;
    onChange({
      profiles: ps.profiles.filter((p) => p !== old),
      rules: ps.rules.filter((r) => r.profile !== old),
      default_profile: ps.default_profile === old ? ps.profiles.find((p) => p !== old)! : ps.default_profile,
    });
    setEditing(null);
  };
  const setRule = (i: number, p: Partial<Rule>) => setDraft({ ...draft, rules: draft.rules.map((r, j) => (j === i ? { ...r, ...p } : r)) });

  const dialog = (
    <Dialog
      open={editing !== null}
      onClose={() => setEditing(null)}
      title={editing ? `Edit ${editing}` : "Add a profile"}
      actions={
        <>
          {editing && ps.profiles.length > 1 && <Button variant="danger" onClick={remove} className="push-left">Delete Profile</Button>}
          <Button onClick={() => setEditing(null)}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={!draft.name.trim()}>Save</Button>
        </>
      }
    >
      <label>
        Name
        <input className="ui-field" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Work" autoFocus />
      </label>
      <div className="field-col">
        <span>Usage goes here when</span>
        {draft.rules.map((r, i) => (
          <div className="rule-row" key={i}>
            <Select aria-label="Rule type" value={r.kind} onChange={(e) => setRule(i, { kind: e.target.value as RuleKind })}>
              {RULE_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </Select>
            <input className="ui-field" aria-label="Pattern" placeholder={RULE_KINDS.find((k) => k.id === r.kind)?.placeholder} value={r.pattern} onChange={(e) => setRule(i, { pattern: e.target.value })} />
            <Button variant="plain" onClick={() => setDraft({ ...draft, rules: draft.rules.filter((_, j) => j !== i) })}>Remove</Button>
          </div>
        ))}
        <Button variant="plain" onClick={() => setDraft({ ...draft, rules: [...draft.rules, { kind: "project_path", pattern: "", profile: "" }] })}>Add Rule</Button>
      </div>
      <div className="set-row">
        <span className="ui-row-text"><span>Use for everything else</span></span>
        <Switch label="Use for everything else" checked={draft.isDefault} onChange={(v) => setDraft({ ...draft, isDefault: v })} />
      </div>
    </Dialog>
  );

  return { open, dialog };
}
