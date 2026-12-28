# BrainLattice backend

A FastAPI service that turns PDFs into knowledge graphs and Obsidian vaults. To run it locally, follow the [self-hosting guide](../docs/self-hosting.md).

## How it works

1. **Upload**: the client uploads the PDF straight to R2, and the API queues a job. See `routers/ingest.py`.
2. **Extraction**: the job parses and chunks the PDF, extracts concepts and links, cleans them up, and saves the graph to Postgres. See `services/ingestion_processor.py`.
3. **Export**: a second job writes a note for each concept and saves the vault to R2 as a zip. See `services/export_processor.py`.

Cloud Tasks sends each job to `/worker`. Without a queue, jobs run inside the backend process.

AI steps use the provider and key sent with each request, so the server needs no key of its own. `services/llm/model_resolver.py` sets the model for each provider. Embeddings run on the server with `BAAI/bge-small-en-v1.5`.

## Tests

Run `make test-backend` from the repo root. Some tests need Postgres, so it starts a temporary one and removes it afterwards. To use your own throwaway database instead, set `MIGRATE_TEST_DATABASE_URL`.

You can also run `uv run pytest` from `backend/`, which skips the tests that need Postgres. Either way, `tests/conftest.py` sets a database address that can't connect, so the tests never reach the database in `backend/.env`.

## Scripts

Run these from `backend/` with `uv run python`.

| Script                           | Purpose                                             |
| -------------------------------- | --------------------------------------------------- |
| `scripts/migrate.py`             | Apply pending migrations in order                   |
| `scripts/test_local_pipeline.py` | Send a PDF to a local backend and save the graph    |
| `scripts/parse_pdf.py`           | Extract Markdown from a PDF, without an LLM         |
| `scripts/reembed_chunks.py`      | Re-embed chunks written by an older embedding model |

- `migrate.py` uses `MIGRATION_DATABASE_URL` if set, otherwise `DATABASE_URL`. Use a direct connection string, not a pooled one. Add `--list-pending` to preview.
- `test_local_pipeline.py` needs `LLM_PROVIDER` (`anthropic`, `openai`, `gemini` or `openrouter`) and `LLM_API_KEY` in `backend/.env`.

## Deployment

The backend runs on Cloud Run from the `Dockerfile`, with Cloud Tasks as the job queue. Set these variables on the service:

| Variable                                                                   | Value                                                                       |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `DATABASE_URL`                                                             | Pooled Postgres connection string, starting with `postgresql://`            |
| `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_S3_API_URL`   | R2 bucket and API token. The service won't start without all four           |
| `CLERK_JWKS_URL`                                                           | Clerk's JWKS URL. The service won't start without it or `CLERK_ISSUER`      |
| `CORS_ALLOW_ORIGINS`                                                       | Frontend origins, separated by commas                                       |
| `GCP_PROJECT_ID`, `CLOUD_TASKS_QUEUE`, `CLOUD_TASKS_LOCATION`              | The job queue                                                               |
| `WORKER_PUBLIC_URL`                                                        | Full URL of the `/worker` route                                             |
| `CLOUD_TASKS_INVOKER_SA`                                                   | Service account the queue signs requests as. `/worker` rejects other callers |
| `CLOUD_TASKS_MAX_ATTEMPTS`                                                 | Must match the queue's `--max-attempts`. Defaults to 3                      |

The R2 bucket's CORS policy must allow `PUT` from the frontend's origin.

If the server dies partway through a job, the job is marked as failed after 45 minutes without progress. This check runs in the background when a client asks for progress, at most every 5 minutes.

### Automatic deploys

`.github/workflows/deploy.yml` runs on every merge to `main` that touches `backend/`:

1. Run the tests, then build and push the image.
2. If there are new migrations, snapshot the Neon database and apply them.
3. Deploy the new version without traffic and check `/health`.
4. Send it all traffic, and roll back if the health check fails.
5. Delete the snapshot and old images. A failed run keeps its snapshot, so you can restore it.

It signs in to Google Cloud with workload identity federation, so there is no key file. Set these in the GitHub repo:

- **Variables**: `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT`, `CLOUD_RUN_SERVICE`, `NEON_PROJECT_ID`
- **Optional variables**: `GCP_PROJECT_ID`, `GCP_REGION`, `ARTIFACT_REPOSITORY`, `IMAGE_NAME`, `NEON_PARENT_BRANCH_ID`
- **Secrets**: `MIGRATION_DATABASE_URL`, `NEON_API_KEY`
