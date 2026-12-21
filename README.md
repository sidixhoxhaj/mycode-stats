# Token Usage

A small desktop app for macOS, Windows and Linux that shows how much you use **Claude Code** and **Codex**:
tokens, API-equivalent cost, and what uses the most. It reads the logs those tools already keep on your
machine. You can optionally combine several machines through your own Supabase project.

- **Cost and tokens over time**, split by tool
- **When you use it**: weekday × hour heatmap and a 12-month calendar (local time)
- **What uses the most**: projects, models, accounts, machines, sessions, tool calls, subagent share, cache hit rate
- **Work and personal profiles**: split usage by profile, even when both accounts share one `~/.claude` folder
- **Several accounts**: every Claude or Codex config folder is its own account (e.g. `~/.claude` and `~/.claude-work`)
- **Light**: built with [Tauri](https://tauri.app), so it uses the system webview. Installers are about 5–10 MB.

## Install

Download the installer for your system from the [Releases](../../releases) page:

| System | File |
|---|---|
| macOS (Apple Silicon) | `Token.Usage_x.y.z_Mac-Apple-Silicon.dmg` |
| macOS (Intel) | `Token.Usage_x.y.z_Mac-Intel.dmg` |
| Windows | `Token.Usage_x.y.z_x64-setup.exe` |
| Ubuntu, Debian | `Token.Usage_x.y.z_amd64.deb` |
| Fedora | `Token.Usage-x.y.z-1.x86_64.rpm` |

The builds are not signed with an Apple or Microsoft certificate, so the first launch needs one extra step:

- **macOS**: open the app once, then go to **System Settings → Privacy & Security** and click **Open Anyway**.
  Or, in Terminal: `xattr -dr com.apple.quarantine "/Applications/Token Usage.app"`
- **Windows**: on the SmartScreen prompt click **More info → Run anyway**

**Updates:** on Mac and Windows the app updates itself. It checks once a day, shows a banner, and
installs only after you click **Update & Restart**. Updates are signed, and the app refuses any that
aren't. On Linux it tells you when a new `.deb` or `.rpm` is out. Turn checks off in **Settings →
Updates**.

To make a new release, bump `version` in `src-tauri/tauri.conf.json`, then open **Actions → Release
→ Run workflow** (or push a matching tag like `v1.1.0`). It builds all installers, signs the
updates and publishes them. It needs a GitHub environment named `release` (Settings →
Environments), limited to the `main` branch and `v*` tags, with two secrets: `TAURI_SIGNING_PRIVATE_KEY`
and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (ADR 0017). Only `main` or a version tag can publish.

## Where the data comes from

| Tool | Folder | Account name |
|---|---|---|
| Claude Code | `~/.claude/projects`, `~/.config/claude/projects`, `~/.claude-*/projects`, `$CLAUDE_CONFIG_DIR` | email from that folder's login, else the folder name |
| Codex | `~/.codex/sessions`, `~/.codex/archived_sessions`, `~/.codex-*`, `$CODEX_HOME` | email from `auth.json`, else the folder name |

On Windows `~` is your user folder (`C:\Users\<you>`). You can add other folders and rename accounts in **Settings**.

**Using two Claude accounts:** give each one its own config folder, e.g.

```sh
alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude'
```

Folders named `~/.claude-something` are picked up automatically.

## Insights

The **Insights** page looks at the last 30 days of logs on this device and points out habits that use
more tokens than needed: sessions that run too long, huge command output, coming back to an old session
after a break, Opus doing simple agent work, a long `CLAUDE.md`, and more. Each one shows about how much
of your usage it took and what to do about it. It uses fixed rules, not a model, and nothing it finds
leaves your device. Details in [docs/INSIGHTS.md](docs/INSIGHTS.md).

## Profiles (work / personal)

The logs don't say which account was used, so the app decides each session's profile in this order:

1. **Config folder rule**, e.g. `~/.claude-work` → Work
2. **Project folder rule**, e.g. `~/work` or `*/company/*` → Work
3. **The account logged in at the time.** The app checks every 30 seconds which account each folder is
   logged in to (the `/login` email for Claude Code, `auth.json` for Codex) and remembers when it changes.
   Assign accounts to profiles in Settings, e.g. `me@company.com` → Work.
4. **The default profile**

Rule 3 only works while the app is running, so closing the window keeps it in the menu bar / tray
(**Quit** from there to stop it). Turn on **Start at login** in Settings so it's always running. Usage from
before the app was installed goes to the first account it saw in that folder; use project folder rules to fix
that if needed.

**About cost:** it's what the tokens would cost at API prices. Prices come from the public
[LiteLLM price list](https://github.com/BerriAI/litellm), refreshed daily, with a built-in fallback.
On a Pro/Max or ChatGPT plan you don't pay this, but it's a fair way to compare what uses the most.
Models without a known price use their family's price and are listed under Settings → About the numbers.

## Sync between machines (optional)

Each machine sends only **counts** to your own Supabase project: tokens per hour, model, project folder
name, session id, start and end times, and tool-call counts. **Prompts, replies, file contents and full
paths never leave the machine.** Rows are protected by row-level security, so only your login can read
them. The login is kept in a file only your user can read (apps running as you can read it too; see
[SECURITY.md](SECURITY.md)). Signing out revokes it on all your machines.

Setup (once), the easy way:

1. In the app's setup (or **Settings → Account → Set Up…**) turn on sync. Create a token at
   [supabase.com/dashboard/account/tokens](https://supabase.com/dashboard/account/tokens) (the app
   shows the address with a Copy button) and paste it. Either kind of token works:
   - **For one project:** give it Database (read and write), API key secrets (read) and Project
     settings (read). The app uses that project; if it isn't listed, paste the project's URL.
   - **For your organization** (or a legacy token): the app can also create a new project.
2. Pick a project, or let the app create a free one, then choose the email and password you'll sign in
   with. The app adds the tables and security rules, turns off public sign-ups on a project it
   created, and creates your account. The token isn't saved: delete it in Supabase afterwards.
3. On your other computers, do the same and pick the same project (or enter its URL and key and sign in).

Or by hand:

1. Create a Supabase project, or use an existing one (all tables are prefixed `tokenusage_`).
2. Open **SQL Editor** and run the files in [`supabase/migrations/`](supabase/migrations/) in order.
   A project set up for MyCode Stats (tables starting with `mycode_`) needs only the files it hasn't run
   yet. Once `0005_rename_to_tokenusage.sql` has run, don't run 0001–0004 again.
3. Go to **Authentication → Users → Add user** and create a user with an email and password.
4. Go to **Authentication → Sign In / Providers** and turn off **Allow new users to sign up**.
5. Copy the **Project URL** and the **publishable key** from **Project Settings → API Keys**.

With manual setup, open **Settings → Account → Set Up…** on every machine, choose **Already have a project?**,
paste the URL and key, and sign in. Each refresh
pushes only changed rows and pulls the other machines' rows. **Delete this machine's synced data** removes
everything that machine uploaded. A computer you no longer use (or one that was renamed) can be removed under
**Settings → Devices → Remove**; it disappears from all your devices on their next sync.

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/sidixhoxhaj/tokenusage/issues/new/choose).
Pull requests are limited to the project's collaborators; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Development

Needs Node 22+ and Rust (stable). On Linux also install the
[Tauri prerequisites](https://tauri.app/start/prerequisites/) and `libdbus-1-dev`.

```sh
npm install
npm run tauri dev        # run the app
npm run tauri build      # build an installer for this system
cargo test -p tokenusage-core
```

Browser preview with sample data (no Tauri needed):

```sh
python3 scripts/make-demo-logs.py /tmp/demo-home
HOME=/tmp/demo-home cargo run -p tokenusage-core --bin tokenusage-cli -- --json --offline > public/demo.json
python3 scripts/make-demo-logs.py --add-history public/demo.json   # past Claude Code weeks
npm run dev              # open http://localhost:1420
                         # add ?platform=windows or ?platform=linux for the other skins,
                         # ?onboarding=1 for the first-run setup
```

There's also a terminal summary: `cargo run -p tokenusage-core --bin tokenusage-cli`.

App icons for every platform (and the tray glyph) come from `python3 scripts/make-icons.py`
(needs `rsvg-convert` and Pillow).

### Docs

- [AGENTS.md](AGENTS.md): instructions for AI coding agents (also loaded by Claude Code via CLAUDE.md)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/LOG-FORMATS.md](docs/LOG-FORMATS.md), [SECURITY.md](SECURITY.md)
- [docs/adr/](docs/adr/README.md): architecture decision records

### Layout

```
crates/core/        Rust: log parsers, pricing, Supabase sync, CLI
src-tauri/          Tauri app shell and commands
src/                React dashboard (no chart library; plain SVG and CSS)
supabase/           Database schema with row-level security
.github/workflows/  CI and release builds for macOS, Windows and Linux
```
