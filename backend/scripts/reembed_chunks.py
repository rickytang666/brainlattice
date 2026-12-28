"""re-embeds every chunk the current local model hasn't embedded yet; safe to interrupt and rerun"""

import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import or_

from db import models
from db.session import SessionLocal
from services.embedding_service import EmbeddingService

# rows per commit, so an interrupted run keeps what it finished
PAGE_SIZE = 64


def stale_filter():
    return or_(
        models.Chunk.embedding_384.is_(None),
        models.Chunk.embedding_model.is_distinct_from(EmbeddingService.model_name),
    )


def reembed(db, embedder, page_size: int = PAGE_SIZE) -> int:
    done = 0
    last_id = None
    while True:
        query = db.query(models.Chunk.id, models.Chunk.content).filter(stale_filter())
        if last_id is not None:
            # keyset paging, so a row whose update didn't stick can't be fetched forever
            query = query.filter(models.Chunk.id > last_id)
        rows = query.order_by(models.Chunk.id).limit(page_size).all()
        if not rows:
            return done
        vectors = embedder.get_embeddings([content for _, content in rows])
        db.bulk_update_mappings(
            models.Chunk,
            [
                {"id": chunk_id, "embedding_384": vector, "embedding_model": embedder.model_name}
                for (chunk_id, _), vector in zip(rows, vectors)
            ],
        )
        db.commit()
        done += len(rows)
        last_id = rows[-1][0]
        print(f"re-embedded {done} chunks")


def main():
    db = SessionLocal()
    try:
        total = db.query(models.Chunk.id).filter(stale_filter()).count()
        print(f"{total} chunks to re-embed with {EmbeddingService.model_name}")
        start = time.time()
        done = reembed(db, EmbeddingService())
        print(f"re-embedded {done} chunks in {time.time() - start:.1f}s")
    finally:
        db.close()


if __name__ == "__main__":
    main()
