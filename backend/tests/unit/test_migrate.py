import os
import sys
import uuid

import pytest

sys.path.append(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from scripts import migrate as m


def write(directory, files):
    for name, sql in files.items():
        (directory / name).write_text(sql)
    return directory


def test_discover_orders_by_number(tmp_path):
    write(tmp_path, {"010_c.sql": "", "002_b.sql": "", "001_a.sql": ""})
    (tmp_path / "notes.txt").write_text("ignored")
    assert m.discover(tmp_path) == ["001_a.sql", "002_b.sql", "010_c.sql"]


def test_discover_rejects_bad_name(tmp_path):
    write(tmp_path, {"1_a.sql": ""})
    with pytest.raises(m.MigrationError, match="bad migration filename"):
        m.discover(tmp_path)


def test_discover_rejects_duplicate_number(tmp_path):
    write(tmp_path, {"003_a.sql": "", "003_b.sql": ""})
    with pytest.raises(m.MigrationError, match="duplicate migration number 003"):
        m.discover(tmp_path)


def test_real_migrations_dir_is_valid():
    names = m.discover(m.MIGRATIONS_DIR)
    assert names[0].startswith("001_")
    assert m.baseline_names(names) == names[:9]


def test_baseline_names_stops_at_009():
    names = ["001_a.sql", "009_b.sql", "010_c.sql"]
    assert m.baseline_names(names) == ["001_a.sql", "009_b.sql"]


def test_plan_returns_only_new_in_order():
    names = ["001_a.sql", "002_b.sql", "003_c.sql"]
    assert m.plan(names, {"001_a.sql"}) == ["002_b.sql", "003_c.sql"]
    assert m.plan(names, set(names)) == []


def test_plan_rejects_pending_below_applied():
    names = ["001_a.sql", "002_b.sql", "003_c.sql"]
    with pytest.raises(m.MigrationError, match="sort before applied 003"):
        m.plan(names, {"001_a.sql", "003_c.sql"})


def test_database_url_strips_driver_suffix(monkeypatch):
    monkeypatch.delenv("MIGRATION_DATABASE_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg2://u:p@h/db")
    assert m.database_url() == "postgresql://u:p@h/db"


def test_migration_url_wins(monkeypatch):
    monkeypatch.setenv("MIGRATION_DATABASE_URL", "postgresql://direct/db")
    monkeypatch.setenv("DATABASE_URL", "postgresql://pooled/db")
    assert m.database_url() == "postgresql://direct/db"


def test_redact_hides_password():
    url = "postgresql://u:s3cr%zz@h/db"
    assert m.redact('invalid percent-encoded token: "s3cr%zz"', url) == 'invalid percent-encoded token: "***"'
    assert m.redact("p%40ss and p@ss", "postgresql://u:p%40ss@h/db") == "*** and ***"
    assert m.redact("no secret here", "postgresql://h/db") == "no secret here"


def test_main_does_not_log_password(monkeypatch, capsys):
    monkeypatch.setenv("MIGRATION_DATABASE_URL", "postgresql://u:s3cr%zz@h/db")
    monkeypatch.setattr(sys, "argv", ["migrate.py", "--list-pending"])
    assert m.main() == 1
    err = capsys.readouterr().err
    assert "migration failed" in err
    assert "s3cr" not in err


# runs against a real postgres only when one is provided (ci sets it)
TEST_DB = os.environ.get("MIGRATE_TEST_DATABASE_URL")
needs_db = pytest.mark.skipif(not TEST_DB, reason="MIGRATE_TEST_DATABASE_URL not set")


@pytest.fixture
def conn():
    import psycopg2

    c = psycopg2.connect(TEST_DB)
    schema = f"migrate_test_{uuid.uuid4().hex[:8]}"
    with c.cursor() as cur:
        cur.execute(f"create schema {schema}")
        cur.execute(f"set search_path to {schema}")
    c.commit()
    yield c
    c.rollback()
    with c.cursor() as cur:
        cur.execute(f"drop schema {schema} cascade")
    c.commit()
    c.close()


def tables(conn):
    with conn.cursor() as cur:
        cur.execute("select table_name from information_schema.tables where table_schema = current_schema()")
        return {r[0] for r in cur.fetchall()}


@needs_db
def test_first_run_baselines_without_running(conn, tmp_path):
    write(
        tmp_path,
        {
            "001_a.sql": "create table a (id int);",
            "002_b.sql": "create table b (id int);",
            "003_c.sql": "create table c (id int);",
        },
    )
    assert m.pending_migrations(conn, m.discover(tmp_path), baseline=True, through=2) == ["003_c.sql"]

    applied = m.migrate(conn, tmp_path, baseline=True, through=2, log=lambda _: None)

    assert applied == ["003_c.sql"]
    assert tables(conn) == {"schema_migrations", "c"}
    with conn.cursor() as cur:
        cur.execute("select filename, baselined from schema_migrations order by filename")
        assert cur.fetchall() == [("001_a.sql", True), ("002_b.sql", True), ("003_c.sql", False)]


@needs_db
def test_second_run_applies_only_new(conn, tmp_path):
    write(tmp_path, {"001_a.sql": "create table a (id int);"})
    m.migrate(conn, tmp_path, baseline=False, log=lambda _: None)
    write(tmp_path, {"002_b.sql": "create table b (id int);"})

    assert m.migrate(conn, tmp_path, baseline=False, log=lambda _: None) == ["002_b.sql"]
    assert m.migrate(conn, tmp_path, baseline=False, log=lambda _: None) == []
    assert tables(conn) == {"schema_migrations", "a", "b"}


@needs_db
def test_failed_migration_is_not_recorded(conn, tmp_path):
    write(
        tmp_path,
        {
            "001_a.sql": "create table a (id int);",
            "002_bad.sql": "create table b (id int); select * from missing_table;",
            "003_c.sql": "create table c (id int);",
        },
    )
    import psycopg2

    with pytest.raises(psycopg2.Error):
        m.migrate(conn, tmp_path, baseline=False, log=lambda _: None)

    # 002 rolled back as a whole and 003 never ran
    assert tables(conn) == {"schema_migrations", "a"}
    assert m.applied_names(conn) == {"001_a.sql"}
    assert m.pending_migrations(conn, m.discover(tmp_path), baseline=False) == ["002_bad.sql", "003_c.sql"]


@needs_db
def test_file_with_its_own_transaction(conn, tmp_path):
    write(tmp_path, {"001_tx.sql": "BEGIN;\ncreate table t (id int);\nCOMMIT;\n"})
    assert m.migrate(conn, tmp_path, baseline=False, log=lambda _: None) == ["001_tx.sql"]
    assert m.applied_names(conn) == {"001_tx.sql"}
