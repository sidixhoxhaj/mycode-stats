import { useState } from "react";
import { CheckIcon, CopyIcon } from "../../components/Icons";

/** A command to copy: the text, and a click anywhere on it copies it. The icon turns into a check when done. */
export function CopyCommand({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* no clipboard: the text is still there to select */
    }
  };
  return (
    <button type="button" className="ui-copy-command" onClick={copy} aria-label={`Copy ${text}`} title={copied ? "Copied" : `Copy ${text}`}>
      <code>{text}</code>
      {copied ? <CheckIcon /> : <CopyIcon />}
      <span className="sr-only" aria-live="polite">{copied ? "Copied" : ""}</span>
    </button>
  );
}
