import { useId, useRef, useState } from "react";
import { Button } from "../atoms/Button";

/**
 * A web address to copy, for pages the app doesn't open itself (it has no permission to open the
 * browser). If the clipboard isn't available, the address is selected to copy by hand.
 */
export function CopyAddress({ address, label }: { address: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`https://${address}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      field.current?.select();
    }
  };
  return (
    <span className="ui-copy">
      <input id={id} ref={field} className="ui-field" readOnly aria-label={label} value={address} onFocus={(e) => e.currentTarget.select()} />
      <Button onClick={copy}>{copied ? "Copied" : "Copy Address"}</Button>
    </span>
  );
}
