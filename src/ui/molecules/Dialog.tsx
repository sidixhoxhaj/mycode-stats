import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * Modal sheet on the native <dialog>: focus is kept inside, Esc closes it.
 * `alert` is for confirming something that can't be undone.
 */
export function Dialog({ open, onClose, title, body, children, actions, alert, wide }: {
  open: boolean;
  onClose: () => void;
  title: string;
  body?: ReactNode;
  children?: ReactNode;
  /** Leave out when the content has its own buttons. */
  actions?: ReactNode;
  alert?: boolean;
  /** Wider sheet that scrolls, for details. */
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // Start on the alert itself, not on a button: no focus ring until Tab, and Return can't confirm.
      if (alert || wide) d.focus();
    }
    if (!open && d.open) d.close();
  }, [open, alert, wide]);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={`ui-dialog${alert ? " ui-dialog--alert" : ""}${wide ? " ui-dialog--wide" : ""}`}
      role={alert ? "alertdialog" : "dialog"}
      aria-labelledby={`${id}-t`}
      onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      {/* Header, content, footer, like the cards. Only the content scrolls. */}
      <header className="ui-dialog-head">
        <h2 id={`${id}-t`}>{title}</h2>
        {body && !alert && <p>{body}</p>}
      </header>
      {(children || (alert && body)) && (
        <div className="ui-dialog-body">
          {/* An alert's text is its message, not a subtitle. */}
          {alert && body && <p>{body}</p>}
          {children}
        </div>
      )}
      {actions && <footer className="ui-dialog-actions">{actions}</footer>}
    </dialog>
  );
}
