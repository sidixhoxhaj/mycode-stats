import { useState } from "react";
import { IconButton } from "../atoms/Button";
import { ChevronLeftIcon, ChevronRightIcon } from "../../components/Icons";

/** Splits a list into pages of `size`. Keeps cards a fixed height instead of growing. */
export function usePages<T>(items: T[], size: number) {
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(items.length / size) - 1);
  const at = Math.min(page, last);
  return {
    items: items.slice(at * size, at * size + size),
    atStart: at === 0,
    atEnd: at === last,
    prev: () => setPage(Math.max(0, at - 1)),
    next: () => setPage(Math.min(last, at + 1)),
    go: (n: number) => setPage(Math.max(0, Math.min(last, n))),
    page: at,
    pages: last + 1,
    /** "19–36 of 40" */
    shown: items.length ? `${at * size + 1}–${Math.min(items.length, at * size + size)} of ${items.length.toLocaleString()}` : "",
  };
}

/** Previous / next arrows for a card header. Hidden when everything fits on one page. */
export function Pager({ name, pages }: { name: string; pages: ReturnType<typeof usePages<unknown>> }) {
  if (pages.pages < 2) return null;
  return (
    <span className="ui-pager">
      <IconButton label={`Previous ${name}`} disabled={pages.atStart} onClick={pages.prev}><ChevronLeftIcon /></IconButton>
      <IconButton label={`Next ${name}`} disabled={pages.atEnd} onClick={pages.next}><ChevronRightIcon /></IconButton>
    </span>
  );
}

/** Page numbers to show: all when few, else the first, the last and those around the current one. -1 is a gap. */
function pageNumbers(page: number, count: number): number[] {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i);
  const from = Math.max(1, Math.min(page - 1, count - 5));
  const to = Math.min(count - 2, Math.max(page + 1, 4));
  const mid = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  return [0, ...(from > 1 ? [-1] : []), ...mid, ...(to < count - 2 ? [-2] : []), count - 1];
}

/** Previous / numbered pages / next, for a page of tiles or rows. Hidden when everything fits on one page. */
export function PageNav({ name, pages }: { name: string; pages: ReturnType<typeof usePages<unknown>> }) {
  if (pages.pages < 2) return null;
  return (
    <nav className="ui-page-nav" aria-label={`${name} pages`}>
      <span role="status">{pages.shown}</span>
      <IconButton label="Previous page" disabled={pages.atStart} onClick={pages.prev}><ChevronLeftIcon /></IconButton>
      {pageNumbers(pages.page, pages.pages).map((i) => i < 0 ? <span key={i} className="ui-page-gap" aria-hidden="true">…</span> : (
        <button
          key={i}
          type="button"
          className="ui-page-num"
          aria-label={`Page ${i + 1}`}
          aria-current={i === pages.page ? "page" : undefined}
          onClick={() => pages.go(i)}
        >
          {i + 1}
        </button>
      ))}
      <IconButton label="Next page" disabled={pages.atEnd} onClick={pages.next}><ChevronRightIcon /></IconButton>
    </nav>
  );
}
