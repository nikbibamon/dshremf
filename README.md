# dshremf

A local-first AI coding agent for VS Code that talks **directly** to your model
provider. No account, no gateway, no service in the middle: the extension sends
requests from your editor to OpenRouter, DeepSeek, a local Ollama instance or any
OpenAI-compatible endpoint you point it at.

Keys live in VS Code **SecretStorage**. Workspace files never contain them, and
nothing is uploaded anywhere except the provider you chose.

## Features

- **Chat** inside the activity bar, with conversation history kept locally.
- **Agent mode** — a bounded loop that can list, read, search, edit and run
  commands inside the opened folder. Every write and command asks for
  confirmation unless you opt into `dshremf.fullAccess`.
- **SHA-256 rewind** — before each edit the previous file content is stored
  locally (the storage is outside the workspace, files are hashed and pruned
  automatically). `dshremf: Rewind last edit` restores it, `dshremf: Rewind
  history` lets you pick a run and step.
- **Direct providers** — OpenRouter, DeepSeek, Ollama and any custom
  OpenAI-compatible base URL.

## Install

### From a release

Download the `.vsix` from the [releases page](https://github.com/nikbibamon/dshremf/releases)
and run:

```bash
code --install-extension dshremf-<version>.vsix
```

### From source

```bash
git clone https://github.com/nikbibamon/dshremf.git
cd dshremf
npx --yes @vscode/vsce@3 package --no-dependencies
code --install-extension dshremf-0.1.0.vsix
```

## Configure a provider

Open the **dshremf** view in the activity bar, press **Key**, pick the provider
and paste the API key. The key is stored with VS Code `SecretStorage` and can be
replaced or removed at any time.

| Provider | Base URL | Default model | Key |
| --- | --- | --- | --- |
| `openrouter` | `https://openrouter.ai/api/v1` | `deepseek/deepseek-chat` | required |
| `deepseek` | `https://api.deepseek.com/v1` | `deepseek-chat` | required |
| `ollama` | `http://127.0.0.1:11434/v1` | `llama3.2:3b` | not needed |
| `custom` | `dshremf.baseUrl` | `dshremf.model` | stored as `custom` |

For a custom provider, set the base URL first:

```jsonc
{
  "dshremf.provider": "custom",
  "dshremf.baseUrl": "http://127.0.0.1:1234/v1",
  "dshremf.model": "your-model-id"
}
```

`https` is required for remote hosts; plain `http` is accepted only for
`localhost`, `127.0.0.1` and `[::1]`.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `dshremf.provider` | `openrouter` | Provider to call. |
| `dshremf.model` | `""` | Model id; empty uses the provider default. |
| `dshremf.baseUrl` | `""` | Base URL for the `custom` provider. |
| `dshremf.agentMode` | `true` | Agent loop with tools; off is plain chat. |
| `dshremf.maxSteps` | `20` | Maximum agent steps per request (1–200). |
| `dshremf.fullAccess` | `false` | Apply edits and run commands without per-step confirmation. Shell chains stay disabled. |

## Agent tools

The agent can call only these local tools:

- `list_dir`, `read_file`, `search` — read-only inspection of the opened folder.
- `write_file`, `replace_in_file` — bounded edits (max 128 KiB per step), with a
  confirmation unless `fullAccess` is on.
- `run_command` — a single literal command, no `&&`, pipes, substitutions or
  `sudo`; destructive commands are refused before a shell starts.
- `finish` — ends the run with a status and a summary.

Paths are resolved inside the workspace; secrets, `.git`, `.ssh`, `.aws` and
credential files are refused.

## Rewind

Each edit captures the previous file bytes in the extension's global storage
(outside the workspace) together with a SHA-256 hash. Two commands use it:

- `dshremf: Rewind last edit` — restore the most recent run to its first step.
- `dshremf: Rewind history` — choose a run and a step.

Restore verifies the stored checksum and the current file before writing. If the
file changed since the edit, you are asked before it is overwritten. Snapshots
expire automatically (7 days) and are capped in size.

## Privacy

- The extension has no telemetry, no update check and no remote configuration.
- Requests go only to the base URL of the selected provider.
- API keys are read from SecretStorage at request time and are never written to
  settings, logs, the workspace or the rewind storage.
- Conversation history is kept in memory for the current session only.

## Development

No build step and no runtime dependencies. The test suite uses `node:test`:

```bash
node --test --test-timeout=60000 test/
```

Layout:

```
extension.js        activation, chat webview, commands, rewind wiring
lib/providers.js    OpenAI-compatible provider client
lib/agent.js        bounded agent loop
lib/local-tools.js  workspace tools and command policy
lib/checkpoints.js  SHA-256 rewind storage
```

## Release

Pushing a tag `v*` runs `.github/workflows/release.yml`, executes the tests,
packages the `.vsix` and attaches it to the GitHub release.

## License

MIT — see [LICENSE](LICENSE).
