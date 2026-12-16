# 0016. Set up the Supabase project with a personal access token

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

Sync needs a Supabase project with the `mycode_` tables, row-level security, a user to sign in as,
and public sign-ups turned off. Until now people did this by hand: run the SQL in the dashboard,
create a user, change a setting, copy the URL and key. The app can't do it with what it keeps:
the publishable key and the user's own sign-in can't create tables or users, and that is the point
of them.

## Decision

The setup screen and Settings offer **Connect with a Supabase access token**. The user creates a
personal access token in their own Supabase account and pastes it. With it the app, through the
Supabase Management API:

1. lists their organizations and projects, and marks projects that already have the tables;
2. creates a new project if they want one (random database password, not kept);
3. runs `supabase/migrations/*.sql`, which are safe to run more than once;
4. reads the project's keys: the publishable key is saved as with manual setup, the secret key is
   used once, in memory, to create the sync account with the Auth admin API, then dropped;
5. turns off public sign-ups, but only on a project it created, so an existing project (for example
   one that also serves a website) keeps its auth settings.

The token is passed with each call and never written anywhere; the UI clears it when setup ends.
Manual setup (URL, key, sign in) stays available.

**Update 2026-12-16, scoped tokens:** Supabase tokens are now scoped to chosen projects or
organizations. A token that can't list organizations (403) can't create a project, so the app only
offers its projects; if it can't list those either, the user pastes the project URL and the app
reads that one project. A 403 that names `missing_permissions` is shown as what to add.

The app doesn't open the browser for this: the connect step shows the address of the token page
with a Copy button. Opening it would need `tauri-plugin-opener`, which pulls in unmaintained D-Bus
crates on Linux (RUSTSEC-2026-0370/0371/0372), for one link. The random database password uses
`getrandom`, already in the build through rustls.

## Alternatives

- **OAuth app ("Connect Supabase")**: narrower permissions and one click, but needs an OAuth app
  registered by the publisher, a client secret that can't stay secret in an open-source desktop
  app (or a server to hold it), and a local callback listener.
- **Database password**: would need a Postgres client library, and can't turn off sign-ups or
  create the user.
- **Supabase CLI**: another install for users, and the app would have to run it.
- **Copy the SQL by hand** (what we had): works, but most people stop there.

## Consequences

- One field instead of five manual steps, and a second device only needs the same token flow (or
  URL, key and sign-in).
- The app briefly holds a token that can do anything in the user's Supabase account, and a project
  secret key. Both stay in memory for the length of setup. The UI says so and suggests deleting the
  token afterwards.
- The Management API endpoints for running SQL and some others are marked beta; errors are shown
  as Supabase returns them.
- Schema files must stay safe to re-run (a test checks `if not exists` and the drops).
