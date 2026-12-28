<div align="center">

<a href="https://brainlattice.rickytang.dev"><img src="https://raw.githubusercontent.com/rickytang666/brainlattice/refs/heads/main/assets/logo.png" alt="BrainLattice Logo" width="300"></a>

</div>

# BrainLattice CLI

BrainLattice is a CLI tool that automatically turns your dense PDFs (textbooks, course notes, papers, etc.) into fully linked Obsidian vaults. Instead of spending hours manually extracting concepts and drawing boxes, you can run a single command to generate a structured knowledge graph right into your workflow.

Learn more at our [site](https://brainlattice.rickytang.dev).

## Installation

```bash
npm i -g brainlattice
```

## Quick Start

Requires one API key from [Anthropic](https://platform.claude.com/settings/keys), [OpenAI](https://platform.openai.com/api-keys), [Gemini](https://aistudio.google.com/apikey) or [OpenRouter](https://openrouter.ai/settings/keys).

```bash
brainlattice
> config
> gen path/to/textbook.pdf
```

## Commands

| Command  | Description                                                                                                         |
| :------- | :------------------------------------------------------------------------------------------------------------------ |
| `login`  | Authenticate your terminal via the BrainLattice dashboard. Projects you made while signed out move to your account. |
| `whoami` | Display current authenticated user and project usage stats.                                                         |
| `config` | Interactive setup for your AI provider, API key and default Obsidian vault. Your key is never shown.                |
| `list`   | List all your remote projects with their IDs. `--json` prints them for scripts.                                     |
| `delete` | Delete a project by ID or title. `--yes` skips the confirmation.                                                    |
| `info`   | Display info of this project and repository link.                                                                   |
| `gen`    | Upload, extract, and download a vault directly to your Obsidian folder.                                             |
| `export` | Download any previously generated project by ID or title, or pick one from a list.                                  |
| `status` | Verify your local configuration and backend connectivity. `--json` prints it for scripts.                           |
| `logout` | Clear local session data and disconnect from the backend.                                                           |
| `help`   | Details of all commands.                                                                                            |
| `exit`   | Exit the interactive shell mode.                                                                                    |

## Features

- **BYOK (Bring Your Own Key)**: Zero SaaS lock-in. Your data, your keys, your Obsidian vault.
- **Interactive Shell Mode**: Running `brainlattice` with no arguments opens a persistent REPL.
- **Drag and Drop**: Drop a PDF into the shell to run `gen` on it.
- **Resilient Loop**: Prompt stays open after errors, and Ctrl+C stops the current command, not the shell.
- **Guided Steps**: `config`, `gen` and `export` show each step as it happens, with how long it took and how many notes are written.
- **Clear Results**: `gen` ends with the number of concepts and links, and where your vault is.
- **Plain Output When Piped**: No animation in scripts and logs, and no color with `NO_COLOR`.
- **Resilient Matching**: `export` and `delete` accept titles, full IDs, or the short IDs that `list` shows.
- **Update Notifier**: Automatic 24-hour checks to ensure you're always on the latest version.
- **Project Info**: Quick access to repo links and contribution info via `info`.

## Contributions and License

Please refer to [our main readme](https://github.com/rickytang666/brainlattice) for more details!
