---
description: Generate sample logs and start the UI preview in the browser
---

1. `python3 scripts/make-demo-logs.py /tmp/demo-home`
2. `HOME=/tmp/demo-home cargo run -q -p mycode-core --bin mycode-stats-cli -- --json --offline > public/demo.json`
3. Start `npm run dev` in the background and give the URL (http://localhost:1420).

`public/demo.json` is git-ignored. Never use real logs for the preview.
