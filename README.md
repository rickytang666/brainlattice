<div align="center">

<a href="https://brainlattice.rickytang.dev"><img src="assets/logo.png" alt="BrainLattice Logo" width="250"></a>

<br>

**PDFs → Living Knowledge Networks**

![Obsidian Support](https://img.shields.io/badge/Obsidian-Support-101010?logo=obsidian&logoColor=7C3AED&labelColor=101010) [![NPM Version](https://img.shields.io/npm/v/brainlattice?color=069eb9&logo=npm)](https://www.npmjs.com/package/brainlattice) ![visitor badge](https://visitor-badge.laobi.icu/badge?page_id=rickytang666.brainlattice&left_text=visits)

Upload a PDF. Get an Obsidian vault. BrainLattice extracts concepts, maps relationships, and writes all the notes automatically.

</div>

---

## Demo

https://github.com/user-attachments/assets/765c4959-ead3-4b88-8e18-a7f09d6d923e

https://github.com/user-attachments/assets/57beb200-7493-40d0-ae18-031e1415e752

Or watch it on [YouTube](https://youtu.be/T3rIfQf7UWE).

## The Problem

PDFs are linear, but knowledge is a network. Tools like NotebookLM or ChatPDF are great for quick Q & A, but they lock your data inside their SaaS ecosystems.

Turning a 200+ page textbook into a structured system of notes, links, and concepts in your own Obsidian vault is manual work that most people never finish.

## The Solution

BrainLattice reads the PDF and does all of it automatically: extracts concepts, maps relationships, and writes full markdown notes. Drop it into Obsidian and you're way ahead in learning the contents.

- **Obsidian Vaults**: Auto-generated notes with `[[backlinks]]` ready to open in Obsidian.
- **Interactive Knowledge Graph**: Searchable force graph. See the whole textbook in one canvas.
- **Source-grounded Notes**: Every note is written from the matching passages in your PDF.
- **Concept Hierarchy**: Ancestors (prerequisites) and descendants for every node.
- **CLI Workflow**: `brainlattice` -> `config` -> `gen path/to/pdf`, done.
- **BYOK**: Our server keeps your API key only while a job runs, never in the database.

## Tech Stack

- **Frontend**: React, Vite, Tailwind
- **Backend**: FastAPI, Pydantic AI
- **Database**: Neon Postgres
- **Infra**: Google Cloud Run, Cloudflare R2
- **CLI**: Node.js

## How to use

Requires one API key from [Anthropic](https://platform.claude.com/settings/keys), [OpenAI](https://platform.openai.com/api-keys), [Gemini](https://aistudio.google.com/apikey) or [OpenRouter](https://openrouter.ai/settings/keys).

### BrainLattice Web App

1. Open [BrainLattice web app](https://brainlattice.rickytang.dev).
2. Pick your provider and add its API key by clicking the key icon in the top navigation bar.
3. (Optional) Sign up for an account to sync your projects across devices. Without one, they are stored on our server, but only the browser you used can open them.
4. Upload a PDF.
5. Wait for the graph generation to complete.
6. Click on any node to view the LLM-generated notes.
7. If you want an Obsidian vault with full notes, click "Export vault", then "Download" once it's ready. Unzip the file and open it in Obsidian (File > Open Vault > Open Folder as Vault).

### BrainLattice CLI

Install it, then start an interactive session:

```bash
npm i -g brainlattice
brainlattice
```

Set your provider, API key and vault:

```bash
config
```

Generate a vault from a PDF:

```bash
gen path/to/pdf
```

To sync projects across devices, run `login` first. See the [CLI documentation](cli/README.md) for every command.

## Architecture

![Architecture](assets/arch.png)

## Self-hosting

To run BrainLattice on your own machine, follow the [self-hosting guide](docs/self-hosting.md). For deployment and how the pipeline works, see the [backend README](backend/README.md).

## Development

You need `uv`, `pnpm`, Node.js, Postgres and Make. Run these from the repo root:

| Command                    | Purpose                                                       |
| -------------------------- | ------------------------------------------------------------- |
| `make setup`               | Install dependencies and turn on the commit hook              |
| `make dev`                 | Run the app locally with live reload and sample projects      |
| `make dev-cli ARGS="list"` | Run the CLI you're working on against it                      |
| `make check`               | Check lint, formatting and types, also run before each commit |
| `make fix`                 | Fix formatting and simple lint errors                         |
| `make test`                | Run the server and CLI tests                                  |
| `make ci`                  | Run the checks, tests and builds, before a push               |
| `make doctor`              | Run React Doctor on the website                               |

For one part, add its name, such as `make check-backend` or `make test-cli`.

`make dev` also needs Docker, but no accounts, API key or `.env` files. Open `http://127.0.0.1:5300`, since `localhost` won't work. It uses ports 5300 and 5301, and deletes its data when you stop it.

## Contributions

Please open an issue or submit a pull request!

## License

MIT
