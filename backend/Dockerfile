FROM python:3.13-slim

COPY --from=ghcr.io/astral-sh/uv:latest /uv /bin/uv

WORKDIR /app

# dependency layer first so source edits don't rebuild the whole install
COPY pyproject.toml uv.lock /app/
RUN uv sync --frozen --no-dev --no-install-project

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONPATH="/app" \
    PYTHONUNBUFFERED=1 \
    FASTEMBED_CACHE_PATH=/opt/fastembed

# baked in because cloud run scales from zero with no disk, so a runtime download would repeat on every cold start
COPY services/embedding_service.py /tmp/bake/embedding_service.py
RUN python -c "import sys; sys.path.insert(0, '/tmp/bake'); import embedding_service; embedding_service.load_model()" \
    && rm -rf /tmp/bake
# a missing model now fails at load instead of downloading, and loading happens at startup
ENV HF_HUB_OFFLINE=1 \
    PRELOAD_EMBEDDING_MODEL=1

# compiling a huge file freezes every request, even off the event loop; doing it for all packages would add 50 MB to the image
RUN find .venv/lib -name "*.py" -size +200k ! -path "*/tests/*" | python -m compileall -q -i -

COPY . /app/

# cloud run supplies PORT; one worker because the pipeline is already async
CMD exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1
