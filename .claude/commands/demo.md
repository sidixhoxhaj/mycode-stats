---
description: Generate sample logs and start the UI preview in the browser
---

1. `python3 scripts/make-demo-logs.py /tmp/demo-home`
2. `HOME=/tmp/demo-home cargo run -q -p tokenusage-core --bin tokenusage-cli -- --json --offline --cases > public/demo.json`
3. `python3 scripts/make-demo-logs.py --add-history public/demo.json` (past Claude Code weeks)
4. `python3 scripts/make-demo-logs.py --add-sync public/demo.json` (signed in to sync: four devices,
   work and personal accounts, the work week just started). Skip it to preview the signed-out app.
5. Start `npm run dev` in the background and give the URL (http://localhost:1420).

`public/demo.json` is git-ignored. Never use real logs for the preview.
