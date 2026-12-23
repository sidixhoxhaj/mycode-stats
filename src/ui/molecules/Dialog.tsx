import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";

/** Where the last press was: a popup grows from there and goes back there. */
let press = { x: 0, y: 0, at: 0 };
window.addEventListener("pointerdown", (e) => { press = { x: e.clientX, y: e.clientY, at: e.timeStamp }; }, true);
window.addEventListener("keydown", (e) => {
  // From the keyboard: the control that has the focus.
  const r = document.activeElement?.closest("dialog") ? null : document.activeElement?.getBoundingClientRect();
  if (r?.width && (e.key === "Enter" || e.key === " ")) press = { x: r.left + r.width / 2, y: r.top + r.height / 2, at: e.timeStamp };
}, true);

/**
 * Plays the popup's exit on a copy, so the real one closes at once and never holds up the next click.
 * Whatever closed it (Esc, a button, the background), it leaves the way it came.
 */
function leave(d: HTMLDialogElement) {
  const r = d.getBoundingClientRect();
  if (!r.width) return;
  const copy = d.cloneNode(true) as HTMLElement;
  const scrolled = d.querySelector(".ui-dialog-body")?.scrollTop ?? 0;
  // A development double run of effects cleans up without removing the popup: nothing to play then.
  queueMicrotask(() => {
    if (d.isConnected && d.open) return;
    const scrim = document.createElement("div");
    scrim.className = "ui-dialog-scrim";
    copy.classList.add("leaving");
    copy.removeAttribute("aria-labelledby");
    copy.querySelectorAll("[id]").forEach((e) => e.removeAttribute("id"));
    Object.assign(copy.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    for (const el of [scrim, copy]) {
      el.setAttribute("aria-hidden", "true");
      el.inert = true;
      document.body.append(el);
      window.setTimeout(() => el.remove(), 180);
    }
    const body = copy.querySelector(".ui-dialog-body");
    if (body) body.scrollTop = scrolled;
  });
}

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
  // Unmounted while open: most popups close this way.
  useLayoutEffect(() => {
    const d = ref.current;
    return () => { if (d?.open) leave(d); };
  }, []);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      const w = d.offsetWidth, h = d.offsetHeight;
      const left = (window.innerWidth - w) / 2, top = (window.innerHeight - h) / 2;
      // Opened by something else than a press just now: from its own centre.
      const recent = performance.now() - press.at < 1000;
      d.style.transformOrigin = recent ? `${press.x - left}px ${press.y - top}px` : "center";
      // Start on the alert itself, not on a button: no focus ring until Tab, and Return can't confirm.
      if (alert || wide) d.focus();
    }
    if (!open && d.open) { leave(d); d.close(); }
  }, [open, alert, wide]);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={`ui-dialog${alert ? " ui-dialog--alert" : ""}${wide ? " ui-dialog--wide" : ""}`}
      role={alert ? "alertdialog" : "dialog"}
      aria-labelledby={`${id}-t`}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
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
