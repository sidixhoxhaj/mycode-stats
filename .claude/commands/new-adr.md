---
description: Create a new Architecture Decision Record
argument-hint: <short title>
---

Create a new ADR titled "$ARGUMENTS".

1. Find the highest number in `docs/adr/` and use the next one, zero-padded to 4 digits.
2. Copy `docs/adr/0000-template.md` to `docs/adr/NNNN-<kebab-title>.md` and fill it in from the
   current conversation: context, decision, alternatives, consequences. Status `Accepted` unless told
   otherwise. Date is today.
3. If it replaces an earlier ADR, set that ADR's status to `Superseded by NNNN` and link both ways.
4. Add a row to the index table in `docs/adr/README.md`.
5. If the decision changes how the system works, update `docs/ARCHITECTURE.md` too.
