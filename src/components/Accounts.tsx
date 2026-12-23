import { type AccountTotal, fmtTokens, toolName } from "../stats";
import { ListRow, ToolTile } from "../ui";
import { ShareLine, useTooltip } from "./Charts";
import { InfoIcon } from "./Icons";

/** Accounts per page of a card: two fill it. */
export const ACCOUNTS_PER_PAGE = 2;

/** One box per account: its tool, profile and email, tokens, and share of `total` as squares. */
export function AccountRows({ items, total }: { items: AccountTotal[]; total: number }) {
  return (
    <div className="ui-rows acc-rows">
      {items.map((a) => {
        const share = total ? a.tokens / total : 0;
        return (
          <ListRow
            key={`${a.tool}|${a.account}`}
            leading={<ToolTile tool={a.tool} />}
            title={a.profile}
            sub={a.account || "Unknown account"}
            trailing={fmtTokens(a.tokens)}
            below={<ShareLine share={share} />}
            label={`${toolName(a.tool)}, ${a.profile}, ${a.account}, ${fmtTokens(a.tokens)} tokens, ${Math.round(share * 100)}% of the total`}
          />
        );
      })}
    </div>
  );
}

/** An info button that lists the accounts used on a device, on hover or keyboard focus. */
export function DeviceAccounts({ device, accounts }: { device: string; accounts: AccountTotal[] }) {
  const tip = useTooltip(true);
  if (!accounts.length) return null;
  const content = (
    <article className="ftip">
      <header>
        <b>{accounts.length === 1 ? "Account" : "Accounts"} on {device}</b>
      </header>
      <ul className="device-accounts">
        {accounts.map((a) => (
          <li key={`${a.tool}|${a.account}`}>
            <ToolTile tool={a.tool} />
            <span className="ftip-name">{a.account || "Unknown account"}<small>{toolName(a.tool)} · {a.profile}</small></span>
            <span className="ftip-num">{fmtTokens(a.tokens)}</span>
          </li>
        ))}
      </ul>
    </article>
  );
  const names = accounts.map((a) => `${toolName(a.tool)} ${a.account || "unknown account"}, ${a.profile}`).join("; ");
  return (
    <>
      <button
        type="button"
        className="info-btn"
        aria-label={`Accounts on ${device}: ${names}`}
        onMouseMove={(e) => tip.show(e, content)}
        onMouseLeave={tip.hide}
        onFocus={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          tip.show({ clientX: r.right, clientY: r.bottom }, content);
        }}
        onBlur={tip.hide}
      >
        <InfoIcon />
      </button>
      {tip.node}
    </>
  );
}
