"""the one-off re-embed pages through stale chunks, committing each page, and tags them with the model."""

import uuid

from db import models
from scripts.reembed_chunks import reembed


# Not the shared fake: each fetch returns the next page of stale chunks
class FakeQuery:
    def __init__(self, db):
        self.db = db
        self.page_size = None

    def filter(self, *args):
        return self

    def order_by(self, *args):
        return self

    def limit(self, n):
        self.page_size = n
        return self

    def all(self):
        # stands in for keyset paging: each fetch returns the next page after the last one
        page = self.db.stale[self.db.offset : self.db.offset + self.page_size]
        self.db.offset += len(page)
        return page


class FakeDB:
    def __init__(self, stale):
        self.stale = stale
        self.offset = 0
        self.updates = []
        self.commits = 0

    def query(self, *entities):
        return FakeQuery(self)

    def bulk_update_mappings(self, mapper, mappings):
        assert mapper is models.Chunk
        self.updates.append(list(mappings))

    def commit(self):
        self.commits += 1


class FakeEmbedder:
    model_name = "local-model"

    def __init__(self):
        self.calls = []

    def get_embeddings(self, texts):
        self.calls.append(list(texts))
        return [[float(len(t))] for t in texts]


def test_every_stale_chunk_is_reembedded_and_tagged():
    stale = [(uuid.uuid4(), f"chunk {i}") for i in range(5)]
    db, embedder = FakeDB(stale), FakeEmbedder()

    assert reembed(db, embedder, page_size=2) == 5

    assert embedder.calls == [["chunk 0", "chunk 1"], ["chunk 2", "chunk 3"], ["chunk 4"]]
    assert db.commits == 3
    rows = [row for page in db.updates for row in page]
    assert [row["id"] for row in rows] == [chunk_id for chunk_id, _ in stale]
    assert {row["embedding_model"] for row in rows} == {"local-model"}
    assert rows[0]["embedding_384"] == [7.0]


def test_nothing_stale_commits_nothing():
    db = FakeDB([])
    assert reembed(db, FakeEmbedder()) == 0
    assert db.commits == 0
