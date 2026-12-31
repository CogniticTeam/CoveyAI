# The second Windows sandbox

For a Windows without Microsoft's own sandbox for programs. The work is done by the sandbox of the
[Codex CLI](https://github.com/openai/codex) (Copyright 2025 OpenAI, Apache License 2.0), at the commit named in `prepare.mjs`.

`prepare.mjs` fetches that source and puts the build together. What Covey changes:

- Accounts, group, firewall rules, network filters, registry keys, pipes and program files have Covey's names, so that Covey and an installed Codex do not touch each other's.
- Codex's telemetry (`no-telemetry`) and web client (`no-http`) are replaced by empty stand-ins. The programs send nothing.
- `launcher` is Covey's: it reads a policy, starts the program in the sandbox, and does the setup and the uninstall. Codex lets programs read nearly all of the person's folder; Covey names what they may read, and lets them see only that the folders above it exist.
- A command that ends takes with it what it started, and everything ends when Covey is gone. Codex lets such programs go on.
- Bans on changing files belong to an identity for each set of bans, so that a commit may write to `.git` while other commands may not.

Build on Windows: `node prepare.mjs <folder>`, then in that folder `cargo build --release --locked -p covey-windows-sandbox -p codex-windows-sandbox --bins`.
The three programs `covey-sandbox.exe`, `covey-windows-sandbox-setup.exe` and `covey-command-runner.exe` have to lie side by side.
