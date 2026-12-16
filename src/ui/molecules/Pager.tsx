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
    pages: last + 1,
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
