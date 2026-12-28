from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # clerk auth (jwt verification). set at least one of these in production;
    # without them the backend cannot verify identity.
    CLERK_JWKS_URL: str | None = None
    CLERK_ISSUER: str | None = None

    # comma-separated list of allowed browser origins. "*" only for local dev.
    CORS_ALLOW_ORIGINS: str = "*"

    DATABASE_URL: str

    R2_BUCKET: str | None = None
    R2_ACCESS_KEY_ID: str | None = None
    R2_SECRET_ACCESS_KEY: str | None = None
    R2_S3_API_URL: str | None = None

    GCP_PROJECT_ID: str | None = None
    CLOUD_TASKS_QUEUE: str | None = None
    CLOUD_TASKS_LOCATION: str = "us-central1"
    # service account the queue mints oidc tokens as; the worker verifies it
    CLOUD_TASKS_INVOKER_SA: str | None = None
    # must match the queue's --max-attempts, or the last attempt is misjudged and the job never reads failed
    CLOUD_TASKS_MAX_ATTEMPTS: int = 3

    # full url of the /worker route: the queue's delivery target and the oidc audience
    WORKER_PUBLIC_URL: str | None = None

    model_config = SettingsConfigDict(env_file=".env", case_sensitive=True, extra="ignore")


@lru_cache
def get_settings():
    return Settings()
