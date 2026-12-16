---
description: Run all tests and builds; report anything that fails
---

Run these in order and stop at the first failure:

1. `cargo fmt --all -- --check` (if it fails, run `cargo fmt --all` and say so)
2. `cargo test -p mycode-core`
3. `cargo check -p mycode-stats`
4. `npm run build`

Report one line per step (pass/fail). For a failure, show the relevant error and propose the fix.
