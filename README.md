<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo-light.svg" width="72" alt="Covey logo">
</picture>

# Covey

An AI assistant that chats, works in your files, and shows you every step.

[**Download for macOS and Windows**](https://cogniticteam.com/products/tora/#download) · [iPhone and iPad](https://apps.apple.com/app/id6835101484) · [Web](https://cogniticteam.com/tochat/) · [Changelog](https://cogniticteam.com/changelog/)

**English** · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md)

</div>

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/task-en-dark.webp">
  <img src="docs/images/task-en-light.webp" alt="Covey Desktop after a task: a summary of the fix and the list of changed files">
</picture>
</p>

Covey is for people who want one assistant for everyday questions and for real work on their own computer. Give it a task and it reads the project, edits files, runs commands and tests, then lists what changed. Use the official models with a Covey account, or connect a model service you already have.

## What it does

- **Works in your folders.** Covey reads code and documents, edits files, and runs commands in the folder you choose. When files change, you get a list that you can review line by line.
- **Asks before it acts.** You decide whether file edits and commands need approval, and you can answer a request with "do it another way".
- **Can go back.** Covey saves a checkpoint before it changes files, so you can restore the folder to an earlier state.
- **Uses the model you choose.** Connect OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter and others with your own key, a ChatGPT subscription, or a local model through Ollama, LM Studio or vLLM.
- **Learns your way of working.** Write instructions as skills, install plugins, and connect tools through MCP servers.
- **Makes office files.** Covey creates, reads and edits Word, Excel and PowerPoint files, and shows a preview beside the chat.
- **Researches with sources.** Deep research searches and reads web pages in several rounds, then writes a report that cites the pages it read.
- **Runs on a schedule.** Set up recurring tasks and read the results when you are ready.
- **Operates your Mac when you allow it.** Covey can click and type in other apps. You approve each app separately and can stop it at any time.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/approve-en-dark.webp">
        <img src="docs/images/approve-en-light.webp" alt="A permission request before Covey runs a command">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/covey-en-dark.webp">
        <img src="docs/images/covey-en-light.webp" alt="Covey turning meeting notes into a table of action items">
      </picture>
    </td>
  </tr>
  <tr>
    <td>Corvo mode is for building and code. This command waits for your approval.</td>
    <td>Covey mode is for chat and everyday work. Switch modes at the top of the sidebar.</td>
  </tr>
</table>

<sub>Screenshots show the real interface with sample conversations.</sub>

## Where it runs

| | What you get | Requirements |
|---|---|---|
| **Desktop** | The full app: chat, files, terminal, browser, automation | macOS 13 or later (Apple silicon or Intel), or 64-bit Windows 10 or 11 |
| **iPhone and iPad** | Chat with the official models, voice input, photos and files, image generation | iOS or iPadOS 26. Not available on the App Store in mainland China |
| **Web** | Chat in the browser, nothing to install | A current browser |
| **Command line** | The same engine in your terminal | Node.js, run from this repository |

One account keeps your plan and allowance in step across devices. Chats stay on the device they were started on.

The Windows installer is not code-signed yet, and the command sandbox and computer control are not available on Windows. See the [Windows notes](https://cogniticteam.com/products/tora/#windows).

## Run from source

You need Git and [Node.js 24](https://nodejs.org/).

```bash
git clone https://github.com/CogniticTeam/CoveyAI.git
cd CoveyAI
npm ci
npm ci --prefix packages/desktop/frontend
npm run build:ui -w @tora/desktop
npm start
```

The first `npm start` downloads Electron, which can take a few minutes. The desktop app then asks you to sign in with a Covey account.

### Command line

The command line needs no Covey account. The setup wizard asks for a model service and tests the connection:

```bash
npm run covey -- config
npm run covey
```

To work in another project, run the entry file from that folder:

```bash
cd /path/to/your/project
node /path/to/CoveyAI/packages/cli/src/index.js
```

> [!WARNING]
> The interactive session asks before it edits files or runs commands. A one-off task such as `npm run covey -- "Fix the tests"` does **not** ask by default. Add `--permission explore` to keep it read-only.

More commands and settings are in the [command line guide](docs/guide/cli.md).

### iPhone and iPad

You need a Mac with Xcode 27.1 or later.

```bash
bash ios/prepare-qq-sdk.sh
open ios/Covey.xcodeproj
```

The first command downloads the QQ sign-in SDK and checks it against a fixed checksum. Then choose a simulator in Xcode and run the `Covey` scheme.

## How it is built

The desktop app starts a small service on your own computer, reachable only at `127.0.0.1`. That service runs the agent engine, and the interface talks to it. Requests to a custom model go from your computer straight to that service. Official models go through the Covey account service.

| Folder | Contents |
|---|---|
| [`packages/core`](packages/core) | The agent engine: model protocols, tools, permissions, context, checkpoints. No npm dependencies |
| [`packages/desktop`](packages/desktop) | The Electron app, with a React and Vite interface in `frontend` |
| [`packages/cli`](packages/cli) | The command line |
| [`packages/auth-worker`](packages/auth-worker) | The account service: sign-in, plans, official models. The hosted service runs a newer version that is not included here |
| [`ios`](ios) | The SwiftUI app |
| [`scripts`](scripts) | Tests, checks and packaging |
| [`docs`](docs) | Guides and design notes |

The website and the web chat interface are maintained separately and are not in this repository.

**About the name `tora`.** Covey used to be called Tora. Package names such as `@tora/core`, the `~/.tora` data folder, `TORA_*` variables and `TORA.md` keep the old name so that existing installs and data keep working.

## Documentation

- [Command line guide](docs/guide/cli.md): setup, commands, permissions
- [Extending Covey](docs/guide/extending.md): project instructions, slash commands, hooks, MCP, custom tools, language servers
- [Plugins](docs/desktop-plugins.md): installing and writing plugins (Chinese)
- [iOS notes](ios/README.md): behavior, tests and limits (Chinese)

## Help and feedback

- **Questions:** [Discussions](https://github.com/CogniticTeam/CoveyAI/discussions)
- **Bugs and ideas:** [open an issue](https://github.com/CogniticTeam/CoveyAI/issues/new/choose)
- **Account and subscription:** [support@cogniticteam.com](mailto:support@cogniticteam.com)
- **Service status:** [api.cogniticteam.com](https://api.cogniticteam.com/)

To contribute code or documentation, start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Reporting a security problem

Please do not open a public issue. Email [support@cogniticteam.com](mailto:support@cogniticteam.com) with "Security" in the subject, the affected version, and the steps to reproduce. Leave out passwords, keys and other people's data.

## Acknowledgements

The desktop interface began as a copy of the web interface of [AgentScope](https://github.com/agentscope-ai/agentscope), which is licensed under Apache-2.0.

## License

This repository is licensed under the [GNU Affero General Public License v3.0](LICENSE).
