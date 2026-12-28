"""a failed save must not put pdf or note text in the error, since errors are logged and shown to the user."""

import os
import traceback
import uuid

import pytest
from sqlalchemy import event, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from db import models
from db.session import _keep_first_line_only, create_private_engine
from db.session import engine as app_engine

TEST_DB = os.environ.get("MIGRATE_TEST_DATABASE_URL")
needs_db = pytest.mark.skipif(not TEST_DB, reason="MIGRATE_TEST_DATABASE_URL not set")

PDF_TEXT = "Rubisco fixes carbon"


@pytest.fixture
def engine():
    schema = f"private_errors_test_{uuid.uuid4().hex[:8]}"
    engine = create_private_engine(TEST_DB, connect_args={"options": f"-csearch_path={schema}"})
    with engine.begin() as conn:
        conn.execute(text(f"create schema {schema}"))
        # built by hand because the test database has no vector extension
        conn.execute(
            text(
                "create table chunks (id uuid primary key, file_id uuid not null, content text, embedding_384 text,"
                " embedding_model text, chunk_metadata jsonb default '{}', created_at timestamptz default now())"
            )
        )
    yield engine
    with engine.begin() as conn:
        conn.execute(text(f"drop schema {schema} cascade"))
    engine.dispose()


def test_the_app_uses_a_private_engine():
    assert app_engine.hide_parameters
    assert event.contains(app_engine, "handle_error", _keep_first_line_only)


@needs_db
@pytest.mark.parametrize(
    "chunk, reason",
    [
        ({"content": PDF_TEXT}, "null value in column"),
        (
            {"file_id": uuid.uuid4(), "content": PDF_TEXT, "chunk_metadata": {"h1": f"{PDF_TEXT}\x00"}},
            "unsupported Unicode escape sequence",
        ),
    ],
    ids=["row quoted in detail", "json quoted in context"],
)
def test_a_failed_chunk_insert_names_the_problem_but_not_the_text(engine, chunk, reason):
    with Session(engine) as session:
        session.add(models.Chunk(**chunk))
        with pytest.raises(DBAPIError) as caught:
            session.commit()

    logged = "".join(traceback.format_exception(caught.value))
    assert reason in str(caught.value)
    assert PDF_TEXT not in str(caught.value)
    assert PDF_TEXT not in logged
