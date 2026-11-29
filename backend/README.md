# brainlattice backend

fastapi-based extraction engine. ingests pdfs, extracts unified knowledge graphs via per-chunk OpenRouter extraction, and stores the topological structures.

## local development

**mandatory keys** (`backend/.env`):

- `DATABASE_URL`: required for persistence. The application heavily utilizes `pgvector` and `JSONB` for storing text embeddings and complex extraction logic. **SQLite is completely unsupported.**
  - **Local development:** Use a managed postgres database like [Neon](https://neon.tech) or a local Postgres instance. Create a database, configure `pgvector`, and set your connection string.
    - `DATABASE_URL=postgres://user:password@host/neondb?sslmode=require`

**note:** no AI API keys are required in the backend environment _for the web app_. the frontend web app strictly uses keys provided by the client in the request headers (BYOK). **however**, if you want to run the local test script (`test_local_pipeline.py`), you must provide `GEMINI_API_KEY` and `OPENROUTER_API_KEY` in `backend/.env`.

chunks are embedded on the server with `BAAI/bge-small-en-v1.5` through `fastembed`, so embeddings need no key. the first local run downloads the model (~70 MB) to fastembed's cache; the docker image ships with it.

other keys (R2, Cloud Tasks) are optional for local dev. without a queue configured, jobs run as in-process background tasks.

**run database migrations (if using postgres):**

```bash
# applies new files in migrations/ in order and records them in schema_migrations
# on a database that has never run migrations, pass --no-baseline so 001 to 009 run too
uv run python scripts/migrate.py --no-baseline
# preview without changing anything
uv run python scripts/migrate.py --list-pending
```

without `--no-baseline`, the first run marks 001 to 009 as applied without running them, since prod got those by hand. `MIGRATION_DATABASE_URL` overrides `DATABASE_URL`; use a direct (non-pooled) connection string.

**run local server:**

```bash
uv sync
uv run uvicorn main:app --reload
```

**run tests:**

```bash
# plain `uv run pytest` can't import `core`
uv run python -m pytest tests/unit -v
```

**run local pipeline (e2e):**

```bash
# 1. start backend: uv run uvicorn main:app --reload
# 2. run:
uv run python scripts/test_local_pipeline.py --file path/to/doc.pdf
```

**scripts:**

| script                           | purpose                                  |
| -------------------------------- | ---------------------------------------- |
| `scripts/test_local_pipeline.py` | e2e: upload PDF → poll → save graph json |
| `scripts/parse_pdf.py`           | extract markdown from PDF (debug, no LLM) |
| `scripts/clear_gemini_caches.py` | delete lingering Gemini context caches   |
| `scripts/migrate.py`             | apply pending migrations in order        |
| `scripts/reembed_chunks.py`      | re-embed chunks written by an older embedding model |

## production deployment

the backend runs as a container (`Dockerfile`) on cloud run, with cloud tasks as the job queue.

### 1. neon (postgres)

- create a project on [neon.tech](https://neon.tech)
- copy the pooled connection string
- add to `.env` as `DATABASE_URL`
- migrations run from CI on every deploy (`scripts/migrate.py`)

#### moving chunks to local embeddings

existing chunks hold 1536-dim provider vectors; the app now reads `embedding_384`. in order:

1. apply `migrations/011_local_embeddings.sql` (an automatic deploy runs pending migrations before step 2 on its own). it only adds columns, so the old revision keeps working
2. deploy the new image
3. run `uv run python scripts/reembed_chunks.py` against prod. until it finishes, exporting a project ingested before step 2 fails with a "needs re-embedding" message
4. once it reports 0 chunks left, add `scripts/drop_1536_embeddings.sql` to `migrations/` as the next number, in its own pr. it refuses to run while any chunk lacks `embedding_384`, and after it runs a revision from before step 2 can't serve chunks

the drop stays out of `migrations/` until then because anything in it runs before every deploy, and the guard would fail that deploy

### 2. cloudflare r2 (object storage)

- create an r2 bucket on your cloudflare dashboard
- generate an api token (with admin read/write)
- add to `.env`:
  - `R2_BUCKET` (bucket name)
  - `R2_ACCOUNT_ID`
  - `R2_ACCESS_KEY_ID`
  - `R2_SECRET_ACCESS_KEY`
  - `R2_S3_API_URL` (looks like `https://<account_id>.r2.cloudflarestorage.com`)

### 3. google cloud tasks (job queue)

- `GCP_PROJECT_ID`, `CLOUD_TASKS_QUEUE`, `CLOUD_TASKS_LOCATION`: the queue jobs are published to
- `CLOUD_TASKS_INVOKER_SA`: the service account the queue signs oidc tokens as. `/worker` rejects every other caller, and returns 503 if a queue is configured without it
- `WORKER_PUBLIC_URL`: the full url of the `/worker` route, also the token audience

### 4. automatic deploys

`.github/workflows/deploy.yml` runs on every merge to `main` that touches `backend/`: unit tests, image build and push, then, only if `scripts/migrate.py --list-pending` finds new files, a neon snapshot branch and the migrations. The new revision deploys with no traffic, passes `/health`, then takes all traffic; if the service check fails, traffic rolls back to the previous revision. After a healthy deploy it deletes the snapshot branch and every registry image except the one serving. A failed run keeps the snapshot branch for a restore and deletes its own unused image, so the serving image stays the registry's newest.

it authenticates with workload identity federation (no key file) and reads:

- variables: `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT`, `CLOUD_RUN_SERVICE`, `NEON_PROJECT_ID`, optional `GCP_PROJECT_ID`, `GCP_REGION`, `ARTIFACT_REPOSITORY`, `IMAGE_NAME`, `NEON_PARENT_BRANCH_ID`
- secrets: `MIGRATION_DATABASE_URL` (direct, non-pooled), `NEON_API_KEY`

## internal pipeline tracking

1. **api (`ingest.py`)**: takes pdf -> dumps to storage -> enqueues async job.
2. **processing (`ingestion_processor.py`)**: chunks + embeds -> extracts seed from headers (OpenRouter) -> per-chunk extraction (OpenRouter) -> entity resolution -> concept validation filter -> connects orphan components -> orphan link completion -> persists to postgres.
3. **persistence (`persistence_service.py`)**: commits nodes/links to postgres.
4. **dead-letter sweeper (`internal.py`)**: manually sweep and kill stuck processing jobs by sending a POST request to `/api/internal/sweep-jobs` with header `x-internal-key: <INTERNAL_SECRET_KEY>`.

## codebase mapping

- `main.py`: fastapi root
- `core/config.py`: env var validation
- `services/llm/`: seed extraction, chunk extraction (OpenRouter), concept validation, orphan link completion, note generation (Gemini).
- `services/llm/model_resolver.py`: every llm model id as a Pydantic AI `provider:model` string; change one there to switch that step's model.
- `services/`: contains decoupled components (storage, job tracking, queueing) and the core processor logic.
