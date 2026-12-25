# Contributing to Covey

**English** · [简体中文](CONTRIBUTING.zh-CN.md)

Bug reports, documentation fixes and code are all welcome, in English or Chinese. For a large feature or a change to the architecture, please [open an issue](https://github.com/CogniticTeam/CoveyAI/issues/new/choose) first so we can agree on the approach.

- [Report a problem](#report-a-problem)
- [Set up](#set-up)
- [Find your way around](#find-your-way-around)
- [Make a change](#make-a-change)
- [Check your work](#check-your-work)
- [Open a pull request](#open-a-pull-request)

## Report a problem

Search the existing issues, then use the [issue forms](https://github.com/CogniticTeam/CoveyAI/issues/new/choose). Include your Covey version, operating system, the steps that lead to the problem, what you expected, and what happened. The [issue guidelines](.github/ISSUE_GUIDELINES.md) have more detail, with a summary in English. Questions about using Covey belong in [Discussions](https://github.com/CogniticTeam/CoveyAI/discussions).

Remove API keys, tokens, email addresses and private conversations from screenshots and logs before you post them.

**Security problems stay private.** Do not open a public issue. Email [support@cogniticteam.com](mailto:support@cogniticteam.com) with "Security" in the subject, the affected version, and the steps to reproduce.

## Set up

You need:

- Git
- [Node.js 24](https://nodejs.org/) with npm, the same version that CI uses
- Google Chrome or Chromium, only for the interface tests
- A Mac with Xcode 27.1 or later, only for the iOS app

Fork the repository on GitHub, then clone your fork:

```bash
git clone https://github.com/<your-name>/CoveyAI.git
cd CoveyAI
npm ci
npm ci --prefix packages/desktop/frontend
npm run build:ui -w @tora/desktop
```

The interface has its own `package-lock.json`, so it needs its own `npm ci`.

Start the desktop app:

```bash
npm start
```

The first start downloads Electron. The app then asks you to sign in with a Covey account. To work on the engine without an account, use the command line:

```bash
npm run covey -- --help
```

Covey keeps its data in `~/.tora`. To leave your own data alone while you develop, point `TORA_HOME` at another folder. In a macOS or Linux shell:

```bash
TORA_HOME="$PWD/.tmp/tora" npm run covey
```

You do not need Apple signing or notarization credentials. Maintainers build the installers.

## Find your way around

| Folder | Contents | Tests |
|---|---|---|
| `packages/core` | Agent engine, model protocols, tools, local service | `packages/core/test` |
| `packages/cli` | Command line | `packages/cli/test` |
| `packages/desktop` | Electron main process | `packages/desktop/test` |
| `packages/desktop/frontend` | React interface | `scripts/test-*-ui.mjs` |
| `packages/auth-worker` | Account service | `packages/auth-worker/test` |
| `ios` | SwiftUI app | `ios/Tests`, `ios/InteractionTests` |

`packages/core` and `packages/cli` have no npm dependencies. Please keep it that way, and explain any new dependency elsewhere in your pull request.

Names that contain `tora` come from the product's earlier name. Data folders, package names, environment variables and bundle identifiers depend on them, so do not rename them.

## Make a change

1. Branch from the latest `main`. Use a short name with a prefix, such as `fix/session-search`, `feat/export-pdf` or `docs/cli-guide`.
2. Keep each branch to one problem. Leave unrelated formatting and refactoring out.
3. Add a test for a bug you fix or a behavior you add.
4. Write commit messages that say what changes, starting with one short sentence. For example: `Keep the draft when a session is reopened`.

### Interface text

Every piece of text that people see needs Simplified Chinese, Traditional Chinese and English. The files are in `packages/desktop/frontend/src/i18n/locales`:

- `zh.json`, `zh-TW.json` and `en.json` hold the full text. Add your key to all three.
- `zh-HK.json` and `en-GB.json` hold only the entries that differ from `zh-TW.json` and `en.json`.

System menus and notifications use `packages/desktop/native-locales.json`. For iOS, follow [ios/LOCALIZATION.md](ios/LOCALIZATION.md).

### Interface changes

Reuse the existing components, and check light mode, dark mode and a narrow window. Attach before and after screenshots to your pull request. Use sample data, with no real accounts or conversations.

### Tests that start Electron on macOS

Always pass `--use-mock-keychain`, keep the real `HOME`, and separate the data with `TORA_HOME` and `--user-data-dir`. If `HOME` points to a temporary folder, macOS cannot find the login keychain and offers to reset it. If you ever see "Keychain Not Found", choose **Cancel**, never **Reset**.

## Check your work

Run these for every code change:

```bash
npm test
npm run build:ui -w @tora/desktop
npm run lint
npm run verify:secrets
```

`npm test` covers the engine, the command line and the desktop logic. It uses temporary folders and fake model servers, so it needs no API key. On Linux, install `bubblewrap` first, because the command sandbox tests use it. `build:ui` also runs the TypeScript check. `lint` currently reports some existing problems in the interface code, so compare with `main` and do not add new ones.

Then run what matches your change:

| Change | Command |
|---|---|
| Interface text | `node --test scripts/test-multilingual.mjs scripts/test-traditional-language.mjs` |
| Chat input, language picker, task display | `npm run test:ui:critical` |
| Another part of the interface | The matching `npm run test:ui:…` script. `npm run` lists them all |
| Size of the interface bundle | `npm run test:bundle` |
| Model protocols | `npm run test:providers` |
| Desktop navigation and window security | `npm run test:desktop-security` |
| Account service | `npm run test:worker` |
| iOS logic | `bash ios/test-core.sh` |

Build the interface before you run the interface tests. They use Chrome in the background. If Chrome is in an unusual place, set `TORA_CHROME_PATH`.

For documentation, check that links work and that you ran the commands you describe. The README exists in English, Simplified Chinese and Traditional Chinese, so please update all three. If you can only write one of them, say so in the pull request.

## Open a pull request

Push your branch to your fork and open a pull request against `main`. In the description, cover:

- **Why** the change is needed, with a link to the issue if there is one
- **What** behaves differently
- **How** you checked it, including the commands you ran and anything you could not test
- **Screenshots** for interface changes
- **Compatibility** when stored data, settings or an API changes: what happens to existing data

A maintainer reviews the change and may ask for adjustments. Add new commits for them, so the review stays easy to follow.

### Never commit

API keys, passwords, tokens, `.env` or `.dev.vars` files, user data, `node_modules`, build output or installers. To scan for credentials before every commit, install the local hook once:

```bash
npm run hooks:secret-scan
```

If a credential does get committed, revoke it straight away. Removing it in a later commit does not make it safe again.

## License

This repository is licensed under [AGPL-3.0](LICENSE).

Before we can merge your first pull request, please read the [Contributor License Agreement](CLA.md) and add this comment to the pull request:

> I have read the Covey Contributor License Agreement and I agree to it.

You keep the ownership of your work. The agreement also lets the project release your contribution under another license later, including a proprietary one. You only need to agree once.
