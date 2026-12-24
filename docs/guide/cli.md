# Command line guide

**English** · [简体中文](cli.zh-CN.md)

The command line runs the same engine as Covey Desktop. It needs no Covey account, only a model service. Install the repository first, as described in the [README](../../README.md#run-from-source).

The examples use `npm run covey --`, which always works in the CoveyAI folder. To work in another project, go to that folder and run `node /path/to/CoveyAI/packages/cli/src/index.js` with the same arguments.

The interface of the command line is in Chinese.

## Connect a model

```bash
npm run covey -- config          # setup wizard
npm run covey -- config --list   # show the current settings, key hidden
npm run covey -- models          # find Ollama, LM Studio or vLLM on this computer
```

The wizard saves the settings to `~/.tora/config.json`. Environment variables take priority over that file:

| Variable | Meaning |
|---|---|
| `TORA_BASE_URL` | Address of the model service, such as `https://api.deepseek.com/v1` |
| `TORA_API_KEY` | API key |
| `TORA_MODEL` | Model name |
| `TORA_PROTOCOL` | `openai_chat`, `openai_responses`, `anthropic_messages` or `gemini_generate` |
| `TORA_HOME` | Data folder, instead of `~/.tora` |

## Run tasks

```bash
npm run covey                                              # interactive session
npm run covey -- "Explain how this project starts"         # one-off task
npm run covey -- --permission explore "Review the tests"   # read-only
npm run covey -- sessions                                  # list past sessions
npm run covey -- -s <id> "Continue"                        # continue one
```

Use `npm run covey -- --help` for every option.

## Permissions

| Mode | Behavior |
|---|---|
| `default` | Reads freely, asks before it edits files or runs commands. Used by interactive sessions |
| `accept_edits` | Also edits files without asking |
| `explore` | Read-only |
| `dont_ask` | Refuses anything that would need a question |
| `bypass` | Does not ask. Used by one-off tasks unless you choose another mode |

Set the mode for one run with `--permission`, or in a session with `/mode`, which also saves it. Rules that you set to deny still apply in every mode.

Except in `bypass`, commands run in a sandbox that limits writing to the working folder and blocks the network. The sandbox works on macOS, and on Linux with `bubblewrap` installed. It is not available on Windows.

## Commands in a session

| Command | What it does |
|---|---|
| `/new`, `/sessions`, `/load <id>` | Start, list and open sessions |
| `/model <name>` | Change the model |
| `/mode [mode]` | Show or change the permission mode |
| `/rules` | Show and edit the list of allowed actions |
| `/checkpoints`, `/restore <turn>` | List checkpoints and restore the folder to one |
| `/compact` | Shorten the context now |
| `/repomap`, `/index [words]` | Show the code outline, rebuild or search the code index |
| `/commands`, `/hooks`, `/lsp`, `/tools` | Show what is available |
| `/export [md\|json]` | Save the session to the current folder |
| `/help`, `/exit` | Help and quit |

`/restore` overwrites changed files and deletes files created after the checkpoint.
