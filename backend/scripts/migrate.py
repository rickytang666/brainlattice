"""
Apply new files in migrations/ in order, recording each one in schema_migrations.

Reads MIGRATION_DATABASE_URL, falling back to DATABASE_URL (env or backend/.env).
Use a direct (non-pooled) connection string.

Usage:
  python scripts/migrate.py                 # apply pending migrations
  python scripts/migrate.py --list-pending  # print pending filenames, change nothing
  python scripts/migrate.py --no-baseline   # empty database: run 001 onward too
"""
import argparse
import os
import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

import psycopg2

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"
TABLE = "schema_migrations"
# 001 to 009 were applied to prod by hand before this table existed
BASELINE_THROUGH = 9
NAME_RE = re.compile(r"^(\d{3})_[\w-]+\.sql$")

CREATE_TABLE = f"""
create table if not exists {TABLE} (
    filename text primary key,
    applied_at timestamptz not null default now(),
    baselined boolean not null default false
)
"""


class MigrationError(Exception):
    pass


def number(name: str) -> int:
    return int(name[:3])


def discover(directory: Path) -> list[str]:
    seen: dict[int, str] = {}
    for path in directory.glob("*.sql"):
        if not NAME_RE.match(path.name):
            raise MigrationError(f"bad migration filename: {path.name} (want NNN_name.sql)")
        n = number(path.name)
        if n in seen:
            raise MigrationError(f"duplicate migration number {n:03d}: {seen[n]}, {path.name}")
        seen[n] = path.name
    return [seen[n] for n in sorted(seen)]


def baseline_names(names: list[str], through: int = BASELINE_THROUGH) -> list[str]:
    return [n for n in names if number(n) <= through]


def plan(names: list[str], applied: set[str]) -> list[str]:
    pending = [n for n in names if n not in applied]
    numbered = [number(n) for n in applied if NAME_RE.match(n)]
    if pending and numbered:
        latest = max(numbered)
        early = [n for n in pending if number(n) < latest]
        if early:
            # a file numbered below an applied one usually means a renumbering or merge mistake
            raise MigrationError(
                f"pending migrations sort before applied {latest:03d}: {', '.join(early)}"
            )
    return pending


def table_exists(conn) -> bool:
    with conn.cursor() as cur:
        cur.execute("select to_regclass(%s)", (TABLE,))
        return cur.fetchone()[0] is not None


def applied_names(conn) -> set[str]:
    with conn.cursor() as cur:
        cur.execute(f"select filename from {TABLE}")
        return {row[0] for row in cur.fetchall()}


def pending_migrations(conn, names: list[str], baseline: bool, through: int = BASELINE_THROUGH) -> list[str]:
    if table_exists(conn):
        applied = applied_names(conn)
    else:
        applied = set(baseline_names(names, through)) if baseline else set()
    return plan(names, applied)


def create_table(conn, names: list[str], baseline: bool, through: int = BASELINE_THROUGH) -> list[str]:
    marked = baseline_names(names, through) if baseline else []
    try:
        with conn.cursor() as cur:
            cur.execute(CREATE_TABLE)
            for name in marked:
                cur.execute(
                    f"insert into {TABLE} (filename, baselined) values (%s, true)", (name,)
                )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return marked


def apply_one(conn, directory: Path, name: str) -> None:
    sql = (directory / name).read_text()
    try:
        with conn.cursor() as cur:
            # psycopg2 can't execute an empty query string
            if sql.strip():
                cur.execute(sql)
            cur.execute(f"insert into {TABLE} (filename) values (%s)", (name,))
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def migrate(conn, directory: Path, baseline: bool, through: int = BASELINE_THROUGH, log=print) -> list[str]:
    names = discover(directory)
    if not table_exists(conn):
        marked = create_table(conn, names, baseline, through)
        log(f"created {TABLE}")
        for name in marked:
            log(f"baselined {name}")
    pending = plan(names, applied_names(conn))
    for name in pending:
        log(f"applying {name}")
        apply_one(conn, directory, name)
    log(f"applied {len(pending)} migration(s)")
    return pending


def database_url() -> str:
    url = os.environ.get("MIGRATION_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not url:
        from dotenv import load_dotenv

        load_dotenv(Path(__file__).resolve().parent.parent / ".env")
        url = os.environ.get("MIGRATION_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not url:
        raise MigrationError("set MIGRATION_DATABASE_URL or DATABASE_URL")
    # libpq rejects sqlalchemy driver suffixes like postgresql+psycopg2://
    return re.sub(r"^postgres(?:ql)?\+\w+://", "postgresql://", url)


def redact(message: str, url: str) -> str:
    # libpq echoes malformed dsn tokens, and log masking only hides the whole secret, not a password inside it
    try:
        password = urlsplit(url).password
    except ValueError:
        password = None
    if not password:
        return message
    for secret in {password, unquote(password)}:
        message = message.replace(secret, "***")
    return message


def main() -> int:
    parser = argparse.ArgumentParser(description="apply pending sql migrations in order")
    parser.add_argument("--list-pending", action="store_true", help="print pending filenames and exit")
    parser.add_argument("--no-baseline", action="store_true", help="don't mark 001-009 as applied on first run")
    parser.add_argument("--dir", type=Path, default=MIGRATIONS_DIR, help="migrations directory")
    args = parser.parse_args()
    baseline = not args.no_baseline

    def log(msg: str) -> None:
        print(msg, file=sys.stderr)

    url = ""
    try:
        url = database_url()
        conn = psycopg2.connect(url)
        try:
            if args.list_pending:
                for name in pending_migrations(conn, discover(args.dir), baseline):
                    print(name)
            else:
                migrate(conn, args.dir, baseline, log=log)
        finally:
            conn.close()
    except (MigrationError, psycopg2.Error) as e:
        log(f"migration failed: {redact(str(e), url)}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
