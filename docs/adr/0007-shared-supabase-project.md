# 0007. Use the existing sidixhoxhaj-site Supabase project with prefixed tables

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

The free Supabase plan allows two active projects and both are in use.

## Decision

Put the tables in the existing `sidixhoxhaj-site` project, prefixed `mycode_`, with their own RLS. The site's policies are admin-only, so a signed-in user gets no site access.

## Alternatives

- **New project**: Needs the Pro plan.
- **Pause another project**: Would take a live site offline.

## Consequences

Free. The two apps share one database and auth user list. If the site ever grants rights to every authenticated user, sign in to mycode-stats with a separate user or move to a separate project (the migration is portable).
