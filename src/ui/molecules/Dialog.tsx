import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * Modal sheet on the native <dialog>: focus is kept inside, Esc closes it.
 * `alert` is for confirming something that can't be undone.
 */
export function Dialog({ open, onClose, title, body, children, actions, alert }: {
  open: boolean;
  onClose: () => void;
  title: string;
  body?: ReactNode;
  children?: ReactNode;
  /** Leave out when the content has its own buttons. */
  actions?: ReactNode;
  alert?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // Start on the alert itself, not on a button: no focus ring until Tab, and Return can't confirm.
      if (alert) d.focus();
    }
    if (!open && d.open) d.close();
  }, [open, alert]);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={`ui-dialog${alert ? " ui-dialog--alert" : ""}`}
      role={alert ? "alertdialog" : "dialog"}
      aria-labelledby={`${id}-t`}
      onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ui-dialog-body">
        <div>
          <h2 id={`${id}-t`}>{title}</h2>
          {body && <p>{body}</p>}
        </div>
        {children}
        {actions && <div className="ui-dialog-actions">{actions}</div>}
      </div>
    </dialog>
  );
}
