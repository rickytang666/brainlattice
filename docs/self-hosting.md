# Self-hosting

Run BrainLattice on your own machine. You don't need a Google Cloud project or a sign-in service.

You need an API key from Anthropic, OpenAI, Gemini or OpenRouter.

There are two ways to run it. Docker is the quickest. Use the manual setup to work on the code, or to use your own database and storage.

## With Docker

Install [Docker](https://docs.docker.com/get-started/get-docker/), then run this from the repo root:

```bash
docker compose up
```

The first run takes a few minutes, because it builds the app and downloads the embedding model. It needs about 4 GB of disk space, and ports 5173, 8000 and 9000 must be free.

Open `http://localhost:5173`, click the key icon, add your API key and upload a PDF.

Your projects and files are kept when you stop it. To delete them too:

```bash
docker compose down --volumes
```

After pulling new code, rebuild. New migrations run on their own:

```bash
docker compose up --build
```

Only your own machine can reach it, and it has no sign-in. To add accounts, use the manual setup.

## Manual setup

You need:

- [uv](https://docs.astral.sh/uv/), Node.js 24 and [pnpm](https://pnpm.io)
- Postgres with [pgvector](https://github.com/pgvector/pgvector)
- A [Cloudflare R2](https://developers.cloudflare.com/r2/) bucket, which stores the PDFs and finished vaults

### 1. Set up the database

Create a free [Neon](https://neon.tech) project, or run Postgres in Docker:

```bash
docker run -d --name brainlattice-db -e POSTGRES_PASSWORD=postgres -p 5432:5432 pgvector/pgvector:pg17
```

### 2. Set up storage

Create an R2 bucket, and an R2 API token that can read and write its objects.

The browser uploads PDFs straight to the bucket, so add this CORS policy in the bucket's settings:

```json
[
  {
    "AllowedOrigins": ["http://localhost:5173"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["Content-Type"]
  }
]
```

### 3. Start the backend

Create `backend/.env`:

```bash
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
R2_BUCKET=your_bucket
R2_ACCESS_KEY_ID=your_access_key_id
R2_SECRET_ACCESS_KEY=your_secret_access_key
R2_S3_API_URL=https://<account_id>.r2.cloudflarestorage.com
```

The database URL above matches the Docker command. If you use Neon, paste its connection string and make sure it starts with `postgresql://`, not `postgres://`.

Install the dependencies and create the tables:

```bash
cd backend
uv sync
uv run python scripts/migrate.py --no-baseline
```

Only use `--no-baseline` on a new, empty database. Without it, the first run skips migrations 001 to 009.

Start the server:

```bash
uv run uvicorn main:app --reload
```

The first PDF takes longer, because the backend downloads a 70 MB embedding model.

### 4. Start the frontend

In a second terminal:

```bash
cd frontend
pnpm install
pnpm dev
```

Open `http://localhost:5173`, click the key icon, add your API key and upload a PDF.

If your backend isn't at `http://localhost:8000/api`, set `VITE_API_BASE_URL` in `frontend/.env`.

### Updating

After pulling new code, run `uv sync` and `uv run python scripts/migrate.py` in `backend/`, and `pnpm install` in `frontend/`.

## Using the CLI

Point the CLI at your backend when you start it:

```bash
BRAINLATTICE_API_URL=http://localhost:8000/api brainlattice
```

Skip the `login` command, since it always goes through the hosted site.

## Adding sign-in

Without sign-in, projects belong to the browser that created them. To add accounts, create a [Clerk](https://clerk.com) app and set both of these:

- `VITE_CLERK_PUBLISHABLE_KEY` in `frontend/.env`
- `CLERK_JWKS_URL` in `backend/.env`

Do this before putting the backend on the internet. Without Clerk, it trusts whatever user ID a request sends.

To deploy it, see the [backend README](../backend/README.md).
