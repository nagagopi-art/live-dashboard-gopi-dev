#!/usr/bin/env python3
"""
Migrate all tables in the live_feed schema between two PostgreSQL databases.

The data path uses PostgreSQL COPY in binary format:
    COPY schema.table (columns...) TO STDOUT WITH (FORMAT binary)
    COPY schema.table (columns...) FROM STDIN WITH (FORMAT binary)

Required connection config:
    SOURCE_PG_DSN=postgresql://user:password@34.93.69.40:5432/dbname
    TARGET_PG_DSN=postgresql://user:password@34.14.172.240:5432/dbname

Optional:
    python scripts/migrate_live_feed_copy.py --schema live_feed --check-only
    python scripts/migrate_live_feed_copy.py --schema live_feed --dry-run
    python scripts/migrate_live_feed_copy.py --schema live_feed --create-target-schema --dry-run
    python scripts/migrate_live_feed_copy.py --schema live_feed --truncate
    python scripts/migrate_live_feed_copy.py --schema iot --tables feeder_readings,feeder_readings_lr --farm-id FARM_ID --replace-filtered
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from typing import Iterable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

try:
    from dotenv import load_dotenv
except ImportError:  # python-dotenv is optional.
    load_dotenv = None

try:
    import psycopg
    from psycopg import sql
except ImportError as exc:
    psycopg = None
    sql = None
    PSYCOPG_IMPORT_ERROR = exc
else:
    PSYCOPG_IMPORT_ERROR = None


DEFAULT_SCHEMA = "live_feed"
DEFAULT_SOURCE_HOST = "34.93.69.40"
DEFAULT_TARGET_HOST = "34.14.172.240"
DEFAULT_CONNECT_TIMEOUT_SECONDS = 10


@dataclass(frozen=True)
class TableRef:
    schema: str
    name: str

    @property
    def label(self) -> str:
        return f"{self.schema}.{self.name}"


def env_dsn(prefix: str, default_host: str) -> str | None:
    dsn = os.getenv(f"{prefix}_PG_DSN")
    if dsn:
        return dsn

    database = (
        os.getenv(f"{prefix}_PGDATABASE")
        or os.getenv(f"{prefix}_PG_DB")
        or os.getenv(f"{prefix}_PG_DATABASE")
        or os.getenv("PG_DATABASE")
    )
    user = os.getenv(f"{prefix}_PGUSER") or os.getenv(f"{prefix}_PG_USER") or os.getenv("PG_USER")
    password = (
        os.getenv(f"{prefix}_PGPASSWORD")
        or os.getenv(f"{prefix}_PG_PASSWORD")
        or os.getenv("PG_PASSWORD")
    )
    host = os.getenv(f"{prefix}_PGHOST") or os.getenv(f"{prefix}_PG_HOST") or default_host
    port = os.getenv(f"{prefix}_PGPORT") or os.getenv(f"{prefix}_PG_PORT") or "5432"

    if not all([database, user, password]):
        return None

    return (
        f"host={host} port={port} dbname={database} "
        f"user={user} password={password}"
    )


def with_connect_timeout(dsn: str, timeout_seconds: int) -> str:
    if "connect_timeout=" in dsn:
        return dsn

    split = urlsplit(dsn)
    if split.scheme:
        query = dict(parse_qsl(split.query, keep_blank_values=True))
        query.setdefault("connect_timeout", str(timeout_seconds))
        return urlunsplit((split.scheme, split.netloc, split.path, urlencode(query), split.fragment))

    return f"{dsn} connect_timeout={timeout_seconds}"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Stream-copy every table in a PostgreSQL schema from source to target."
    )
    parser.add_argument("--schema", default=DEFAULT_SCHEMA, help="Schema to migrate.")
    parser.add_argument(
        "--tables",
        default=None,
        help="Comma-separated table names to migrate. Defaults to every base table in the schema.",
    )
    parser.add_argument(
        "--farm-id",
        default=None,
        help=(
            "Copy only rows for this farm. Uses farm_id when the table has it; "
            "otherwise uses pond_id from live_feed.routine_template."
        ),
    )
    parser.add_argument(
        "--filter-column",
        default=None,
        help="Column to filter on when --filter-value is provided, for example farm_id or pond_id.",
    )
    parser.add_argument("--filter-value", default=None, help="Value for --filter-column.")
    parser.add_argument("--source-dsn", default=None, help="Source PostgreSQL DSN.")
    parser.add_argument("--target-dsn", default=None, help="Target PostgreSQL DSN.")
    parser.add_argument(
        "--connect-timeout",
        type=int,
        default=DEFAULT_CONNECT_TIMEOUT_SECONDS,
        help="PostgreSQL connection timeout in seconds.",
    )
    parser.add_argument(
        "--truncate",
        action="store_true",
        help="TRUNCATE target schema tables before copying. Uses CASCADE.",
    )
    parser.add_argument(
        "--replace-filtered",
        action="store_true",
        help="Delete matching target rows before copying filtered source rows.",
    )
    parser.add_argument(
        "--create-target-schema",
        action="store_true",
        help="Create missing target schema/tables/indexes/constraints from source metadata before copying.",
    )
    parser.add_argument(
        "--disable-triggers",
        action="store_true",
        help=(
            "Set session_replication_role=replica on the target while copying. "
            "Requires sufficient PostgreSQL privileges."
        ),
    )
    parser.add_argument(
        "--continue-on-error",
        action="store_true",
        help="Continue copying later tables if one table fails.",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="Only verify source/target connections and schema visibility; do not copy data.",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print copy order only.")
    return parser.parse_args()


def qname(table: TableRef) -> sql.Composed:
    return sql.SQL(".").join([sql.Identifier(table.schema), sql.Identifier(table.name)])


def get_tables(conn: psycopg.Connection, schema: str) -> list[TableRef]:
    rows = conn.execute(
        """
        SELECT table_schema, table_name
        FROM information_schema.tables
        WHERE table_schema = %s
          AND table_type = 'BASE TABLE'
        ORDER BY table_name
        """,
        (schema,),
    ).fetchall()
    return [TableRef(schema=row[0], name=row[1]) for row in rows]


def parse_tables_arg(schema: str, tables_arg: str | None) -> list[TableRef] | None:
    if not tables_arg:
        return None
    table_names = [name.strip() for name in tables_arg.split(",") if name.strip()]
    if not table_names:
        return None
    return [TableRef(schema=schema, name=name) for name in table_names]


def column_exists(conn: psycopg.Connection, table: TableRef, column_name: str) -> bool:
    return conn.execute(
        """
        SELECT EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = %s
              AND table_name = %s
              AND column_name = %s
        )
        """,
        (table.schema, table.name, column_name),
    ).fetchone()[0]


def table_exists(conn: psycopg.Connection, table: TableRef) -> bool:
    return conn.execute(
        """
        SELECT EXISTS (
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = %s
              AND table_name = %s
              AND table_type = 'BASE TABLE'
        )
        """,
        (table.schema, table.name),
    ).fetchone()[0]


def get_table_columns(conn: psycopg.Connection, table: TableRef) -> list[dict[str, str | bool]]:
    rows = conn.execute(
        """
        SELECT
            a.attname,
            pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
            a.attnotnull,
            pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expr
        FROM pg_catalog.pg_attribute a
        JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = %s
          AND c.relname = %s
          AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY a.attnum
        """,
        (table.schema, table.name),
    ).fetchall()
    return [
        {
            "name": row[0],
            "data_type": row[1],
            "not_null": row[2],
            "default_expr": row[3],
        }
        for row in rows
    ]


def get_sequences(conn: psycopg.Connection, schema: str) -> list[dict[str, str | int | bool]]:
    rows = conn.execute(
        """
        SELECT
            c.relname,
            pg_catalog.format_type(s.seqtypid, NULL) AS seq_type,
            s.seqstart,
            s.seqincrement,
            s.seqmin,
            s.seqmax,
            s.seqcache,
            s.seqcycle
        FROM pg_catalog.pg_sequence s
        JOIN pg_catalog.pg_class c ON c.oid = s.seqrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = %s
        ORDER BY c.relname
        """,
        (schema,),
    ).fetchall()
    return [
        {
            "name": row[0],
            "type": row[1],
            "start": row[2],
            "increment": row[3],
            "min": row[4],
            "max": row[5],
            "cache": row[6],
            "cycle": row[7],
        }
        for row in rows
    ]


def get_constraints(
    conn: psycopg.Connection,
    schema: str,
    contypes: tuple[str, ...],
    tables: Iterable[TableRef] | None = None,
) -> list[dict[str, str]]:
    table_names = [table.name for table in tables] if tables is not None else None
    rows = conn.execute(
        """
        SELECT
            con.conname,
            child_ns.nspname,
            child.relname,
            pg_catalog.pg_get_constraintdef(con.oid, true)
        FROM pg_catalog.pg_constraint con
        JOIN pg_catalog.pg_class child ON child.oid = con.conrelid
        JOIN pg_catalog.pg_namespace child_ns ON child_ns.oid = child.relnamespace
        WHERE child_ns.nspname = %s
          AND con.contype = ANY(%s)
          AND (%s::text[] IS NULL OR child.relname = ANY(%s::text[]))
        ORDER BY child.relname, con.conname
        """,
        (schema, list(contypes), table_names, table_names),
    ).fetchall()
    return [
        {
            "name": row[0],
            "schema": row[1],
            "table": row[2],
            "definition": row[3],
        }
        for row in rows
    ]


def get_indexes(
    conn: psycopg.Connection,
    schema: str,
    tables: Iterable[TableRef] | None = None,
) -> list[str]:
    table_names = [table.name for table in tables] if tables is not None else None
    rows = conn.execute(
        """
        SELECT pg_catalog.pg_get_indexdef(i.indexrelid)
        FROM pg_catalog.pg_index i
        JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
        JOIN pg_catalog.pg_class tbl ON tbl.oid = i.indrelid
        JOIN pg_catalog.pg_namespace ns ON ns.oid = tbl.relnamespace
        LEFT JOIN pg_catalog.pg_constraint con ON con.conindid = i.indexrelid
        WHERE ns.nspname = %s
          AND con.oid IS NULL
          AND (%s::text[] IS NULL OR tbl.relname = ANY(%s::text[]))
        ORDER BY tbl.relname, idx.relname
        """,
        (schema, table_names, table_names),
    ).fetchall()
    return [row[0] for row in rows]


def connection_info(conn: psycopg.Connection) -> dict[str, str | int | bool]:
    row = conn.execute(
        """
        SELECT
            current_database(),
            current_user,
            inet_server_addr()::text,
            inet_server_port(),
            version()
        """
    ).fetchone()
    writable = conn.execute("SELECT NOT pg_is_in_recovery()").fetchone()[0]
    return {
        "database": row[0],
        "user": row[1],
        "server_addr": row[2] or "local/unix-socket",
        "server_port": row[3],
        "version": row[4].splitlines()[0],
        "writable": writable,
    }


def schema_exists(conn: psycopg.Connection, schema: str) -> bool:
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = %s)",
        (schema,),
    ).fetchone()[0]


def log_connection_check(
    label: str,
    conn: psycopg.Connection,
    schema: str,
    expected_host: str,
) -> list[TableRef]:
    info = connection_info(conn)
    exists = schema_exists(conn, schema)
    tables = get_tables(conn, schema) if exists else []

    print(f"{label} connection OK")
    print(f"  server:   {info['server_addr']}:{info['server_port']}")
    print(f"  expected: {expected_host}")
    print(f"  database: {info['database']}")
    print(f"  user:     {info['user']}")
    print(f"  writable: {info['writable']}")
    print(f"  schema:   {schema} {'found' if exists else 'missing'}")
    print(f"  tables:   {len(tables)}")
    print(f"  version:  {info['version']}")

    return tables


def get_copy_columns(conn: psycopg.Connection, table: TableRef) -> list[str]:
    rows = conn.execute(
        """
        SELECT a.attname
        FROM pg_catalog.pg_attribute a
        JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = %s
          AND c.relname = %s
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND a.attgenerated = ''
        ORDER BY a.attnum
        """,
        (table.schema, table.name),
    ).fetchall()
    return [row[0] for row in rows]


def ensure_target_has_matching_columns(
    source_conn: psycopg.Connection,
    target_conn: psycopg.Connection,
    tables: Iterable[TableRef],
) -> dict[TableRef, list[str]]:
    copy_columns: dict[TableRef, list[str]] = {}

    for table in tables:
        source_columns = get_copy_columns(source_conn, table)
        target_columns = get_copy_columns(target_conn, table)

        if not target_columns:
            raise RuntimeError(f"Target table {table.label} does not exist or has no copyable columns.")

        missing = [column for column in source_columns if column not in target_columns]
        extra = [column for column in target_columns if column not in source_columns]
        if missing or extra:
            raise RuntimeError(
                f"Column mismatch for {table.label}. "
                f"Missing on target: {missing or 'none'}; extra on target: {extra or 'none'}"
            )

        copy_columns[table] = source_columns

    return copy_columns


def create_target_schema_from_source(
    source_conn: psycopg.Connection,
    target_conn: psycopg.Connection,
    schema: str,
    requested_tables: list[TableRef] | None = None,
) -> None:
    source_tables = requested_tables or get_tables(source_conn, schema)
    if not source_tables:
        raise RuntimeError(f"Source schema {schema!r} has no base tables to clone.")

    target_tables = get_tables(target_conn, schema) if schema_exists(target_conn, schema) else []
    existing_requested_tables = [table for table in source_tables if table in set(target_tables)]
    if existing_requested_tables:
        raise RuntimeError(
            f"Target already has requested table(s): "
            f"{', '.join(table.label for table in existing_requested_tables)}. "
            "Refusing to recreate existing tables."
        )

    print(f"Creating target schema objects for {len(source_tables)} table(s) in {schema} from source metadata...")
    target_conn.execute(sql.SQL("CREATE SCHEMA IF NOT EXISTS {}").format(sql.Identifier(schema)))

    for sequence in get_sequences(source_conn, schema):
        statement = sql.SQL(
            "CREATE SEQUENCE IF NOT EXISTS {} AS {} "
            "INCREMENT BY {} MINVALUE {} MAXVALUE {} START WITH {} CACHE {} {}"
        ).format(
            sql.SQL(".").join([sql.Identifier(schema), sql.Identifier(sequence["name"])]),
            sql.SQL(str(sequence["type"])),
            sql.Literal(sequence["increment"]),
            sql.Literal(sequence["min"]),
            sql.Literal(sequence["max"]),
            sql.Literal(sequence["start"]),
            sql.Literal(sequence["cache"]),
            sql.SQL("CYCLE") if sequence["cycle"] else sql.SQL("NO CYCLE"),
        )
        target_conn.execute(statement)

    for table in source_tables:
        column_defs = []
        for column in get_table_columns(source_conn, table):
            column_def = sql.SQL("{} {}").format(
                sql.Identifier(column["name"]),
                sql.SQL(str(column["data_type"])),
            )
            if column["default_expr"]:
                column_def += sql.SQL(" DEFAULT ") + sql.SQL(str(column["default_expr"]))
            if column["not_null"]:
                column_def += sql.SQL(" NOT NULL")
            column_defs.append(column_def)

        target_conn.execute(
            sql.SQL("CREATE TABLE {} ({})").format(
                qname(table),
                sql.SQL(", ").join(column_defs),
            )
        )

    # Add non-FK constraints first, then FKs after every table exists.
    for constraint in get_constraints(source_conn, schema, ("p", "u", "c", "x"), source_tables):
        target_conn.execute(
            sql.SQL("ALTER TABLE {} ADD CONSTRAINT {} {}").format(
                sql.SQL(".").join([sql.Identifier(constraint["schema"]), sql.Identifier(constraint["table"])]),
                sql.Identifier(constraint["name"]),
                sql.SQL(constraint["definition"]),
            )
        )

    for index_definition in get_indexes(source_conn, schema, source_tables):
        target_conn.execute(sql.SQL(index_definition))

    for constraint in get_constraints(source_conn, schema, ("f",), source_tables):
        target_conn.execute(
            sql.SQL("ALTER TABLE {} ADD CONSTRAINT {} {}").format(
                sql.SQL(".").join([sql.Identifier(constraint["schema"]), sql.Identifier(constraint["table"])]),
                sql.Identifier(constraint["name"]),
                sql.SQL(constraint["definition"]),
            )
        )

    target_conn.commit()
    print(f"Created {len(source_tables)} target table(s) in schema {schema}.")


def get_foreign_key_edges(conn: psycopg.Connection, schema: str) -> set[tuple[TableRef, TableRef]]:
    rows = conn.execute(
        """
        SELECT
            child_ns.nspname AS child_schema,
            child.relname AS child_table,
            parent_ns.nspname AS parent_schema,
            parent.relname AS parent_table
        FROM pg_catalog.pg_constraint con
        JOIN pg_catalog.pg_class child ON child.oid = con.conrelid
        JOIN pg_catalog.pg_namespace child_ns ON child_ns.oid = child.relnamespace
        JOIN pg_catalog.pg_class parent ON parent.oid = con.confrelid
        JOIN pg_catalog.pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
        WHERE con.contype = 'f'
          AND child_ns.nspname = %s
          AND parent_ns.nspname = %s
        """,
        (schema, schema),
    ).fetchall()
    return {
        (
            TableRef(schema=row[2], name=row[3]),
            TableRef(schema=row[0], name=row[1]),
        )
        for row in rows
    }


def ordered_tables(conn: psycopg.Connection, tables: list[TableRef], schema: str) -> list[TableRef]:
    table_set = set(tables)
    edges = {
        (parent, child)
        for parent, child in get_foreign_key_edges(conn, schema)
        if parent in table_set and child in table_set and parent != child
    }
    children: dict[TableRef, set[TableRef]] = defaultdict(set)
    indegree: dict[TableRef, int] = {table: 0 for table in tables}

    for parent, child in edges:
        if child not in children[parent]:
            children[parent].add(child)
            indegree[child] += 1

    ready = deque(sorted((table for table in tables if indegree[table] == 0), key=lambda item: item.label))
    ordered: list[TableRef] = []

    while ready:
        table = ready.popleft()
        ordered.append(table)
        for child in sorted(children[table], key=lambda item: item.label):
            indegree[child] -= 1
            if indegree[child] == 0:
                ready.append(child)

    if len(ordered) != len(tables):
        remaining = sorted((table for table in tables if table not in ordered), key=lambda item: item.label)
        print(
            "Warning: foreign-key cycle detected; appending remaining tables alphabetically. "
            "Use --disable-triggers if constraints block the copy.",
            file=sys.stderr,
        )
        ordered.extend(remaining)

    return ordered


def truncate_target(conn: psycopg.Connection, tables: list[TableRef]) -> None:
    if not tables:
        return
    conn.execute(
        sql.SQL("TRUNCATE {} RESTART IDENTITY CASCADE").format(
            sql.SQL(", ").join(qname(table) for table in tables)
        )
    )


def count_rows(conn: psycopg.Connection, table: TableRef, predicate: sql.Composable | None = None) -> int:
    statement = sql.SQL("SELECT count(*) FROM {}").format(qname(table))
    if predicate is not None:
        statement += sql.SQL(" WHERE ") + predicate
    return conn.execute(statement).fetchone()[0]


def filter_predicate(
    conn: psycopg.Connection,
    table: TableRef,
    farm_id: str | None,
    filter_column: str | None,
    filter_value: str | None,
) -> sql.Composable | None:
    if filter_column or filter_value:
        if not filter_column or filter_value is None:
            raise RuntimeError("--filter-column and --filter-value must be provided together.")
        if not column_exists(conn, table, filter_column):
            raise RuntimeError(f"{table.label} does not have filter column {filter_column!r}.")
        return sql.SQL("{} = {}").format(sql.Identifier(filter_column), sql.Literal(filter_value))

    if not farm_id:
        return None

    if column_exists(conn, table, "farm_id"):
        return sql.SQL("{} = {}").format(sql.Identifier("farm_id"), sql.Literal(farm_id))

    if column_exists(conn, table, "pond_id"):
        return sql.SQL(
            "{} IN (SELECT DISTINCT pond_id FROM live_feed.routine_template WHERE farm_id = {})"
        ).format(sql.Identifier("pond_id"), sql.Literal(farm_id))

    raise RuntimeError(
        f"{table.label} cannot be farm-filtered: it has neither farm_id nor pond_id."
    )


def delete_target_rows(
    conn: psycopg.Connection,
    table: TableRef,
    predicate: sql.Composable,
) -> int:
    cursor = conn.execute(
        sql.SQL("DELETE FROM {} WHERE {}").format(qname(table), predicate)
    )
    return cursor.rowcount


def copy_table(
    source_conn: psycopg.Connection,
    target_conn: psycopg.Connection,
    table: TableRef,
    columns: list[str],
    predicate: sql.Composable | None = None,
) -> int:
    column_sql = sql.SQL(", ").join(sql.Identifier(column) for column in columns)
    if predicate is None:
        copy_to = sql.SQL("COPY {} ({}) TO STDOUT WITH (FORMAT binary)").format(qname(table), column_sql)
    else:
        copy_to = sql.SQL("COPY (SELECT {} FROM {} WHERE {}) TO STDOUT WITH (FORMAT binary)").format(
            column_sql,
            qname(table),
            predicate,
        )
    copy_from = sql.SQL("COPY {} ({}) FROM STDIN WITH (FORMAT binary)").format(qname(table), column_sql)

    with source_conn.cursor() as source_cursor, target_conn.cursor() as target_cursor:
        with source_cursor.copy(copy_to) as source_copy:
            with target_cursor.copy(copy_from) as target_copy:
                for block in source_copy:
                    target_copy.write(block)

    return count_rows(target_conn, table, predicate)


def reset_owned_sequences(conn: psycopg.Connection, schema: str, tables: Iterable[TableRef]) -> None:
    for table in tables:
        columns = conn.execute(
            """
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = %s
              AND table_name = %s
            ORDER BY ordinal_position
            """,
            (table.schema, table.name),
        ).fetchall()

        for (column_name,) in columns:
            sequence_name = conn.execute(
                "SELECT pg_get_serial_sequence(%s, %s)",
                (table.label, column_name),
            ).fetchone()[0]
            if not sequence_name:
                continue

            max_value = conn.execute(
                sql.SQL("SELECT max({}) FROM {}").format(sql.Identifier(column_name), qname(table))
            ).fetchone()[0]
            if max_value is None:
                continue

            conn.execute("SELECT setval(%s, %s, true)", (sequence_name, max_value))


def print_connection_error(label: str, host: str, timeout_seconds: int, exc: Exception) -> None:
    print(f"Could not connect to {label} PostgreSQL at {host}:5432 within {timeout_seconds}s.", file=sys.stderr)
    print(f"Error: {exc}", file=sys.stderr)
    print(
        "Check VM firewall/security group, PostgreSQL listen_addresses, pg_hba.conf, "
        "and whether port 5432 is reachable from this machine.",
        file=sys.stderr,
    )


def run_migration(
    args: argparse.Namespace,
    source_conn: psycopg.Connection,
    target_conn: psycopg.Connection,
    started_at: float,
) -> int:
    source_conn.execute("SET statement_timeout = 0")
    target_conn.execute("SET statement_timeout = 0")
    requested_tables = parse_tables_arg(args.schema, args.tables)

    if args.create_target_schema:
        create_target_schema_from_source(source_conn, target_conn, args.schema, requested_tables)

    source_tables = log_connection_check("Source", source_conn, args.schema, DEFAULT_SOURCE_HOST)
    target_tables = log_connection_check("Target", target_conn, args.schema, DEFAULT_TARGET_HOST)
    if requested_tables is not None:
        source_tables = requested_tables
        target_tables = [table for table in requested_tables if table_exists(target_conn, table)]
        missing_source = [table.label for table in requested_tables if not table_exists(source_conn, table)]
        if missing_source:
            raise RuntimeError(f"Source is missing requested table(s): {', '.join(missing_source)}")

    if args.check_only:
        if not source_tables:
            print(f"Source schema {args.schema!r} has no base tables.", file=sys.stderr)
            return 1
        if not target_tables:
            print(f"Target schema {args.schema!r} has no base tables.", file=sys.stderr)
            return 1
        if args.farm_id or args.filter_value:
            for table in source_tables:
                predicate = filter_predicate(
                    source_conn,
                    table,
                    args.farm_id,
                    args.filter_column,
                    args.filter_value,
                )
                print(f"  {table.label}: {count_rows(source_conn, table, predicate)} matching source rows")
        print("Connection check complete; no data copied.")
        return 0

    tables = source_tables
    if not tables:
        print(f"No base tables found in source schema {args.schema!r}.")
        return 0

    tables = ordered_tables(source_conn, tables, args.schema)
    copy_columns = ensure_target_has_matching_columns(source_conn, target_conn, tables)

    print(f"Schema: {args.schema}")
    print(f"Tables: {len(tables)}")
    for index, table in enumerate(tables, start=1):
        print(f"{index:>3}. {table.label} ({len(copy_columns[table])} columns)")

    if args.dry_run:
        if args.farm_id or args.filter_value:
            print("Matching source rows:")
            for table in tables:
                predicate = filter_predicate(
                    source_conn,
                    table,
                    args.farm_id,
                    args.filter_column,
                    args.filter_value,
                )
                print(f"  {table.label}: {count_rows(source_conn, table, predicate)}")
        print("Dry run complete; no data copied.")
        return 0

    if args.truncate:
        print("Truncating target tables...")
        truncate_target(target_conn, tables)
        target_conn.commit()
    elif args.replace_filtered:
        print("Deleting matching target rows before copy...")
        for table in tables:
            predicate = filter_predicate(
                target_conn,
                table,
                args.farm_id,
                args.filter_column,
                args.filter_value,
            )
            if predicate is None:
                raise RuntimeError("--replace-filtered requires --farm-id or --filter-column/--filter-value.")
            deleted = delete_target_rows(target_conn, table, predicate)
            print(f"Deleted {deleted} matching row(s) from {table.label}")
        target_conn.commit()

    if args.disable_triggers:
        target_conn.execute("SET session_replication_role = replica")

    failures: list[tuple[TableRef, Exception]] = []
    try:
        for index, table in enumerate(tables, start=1):
            table_started_at = time.perf_counter()
            source_predicate = filter_predicate(
                source_conn,
                table,
                args.farm_id,
                args.filter_column,
                args.filter_value,
            )
            target_predicate = filter_predicate(
                target_conn,
                table,
                args.farm_id,
                args.filter_column,
                args.filter_value,
            )
            source_count = count_rows(source_conn, table, source_predicate)
            print(f"[{index}/{len(tables)}] Copying {table.label}: {source_count} rows...")

            try:
                copied_count = copy_table(source_conn, target_conn, table, copy_columns[table], source_predicate)
                target_conn.commit()
            except Exception as exc:
                target_conn.rollback()
                failures.append((table, exc))
                print(f"Failed {table.label}: {exc}", file=sys.stderr)
                if not args.continue_on_error:
                    raise
                continue

            elapsed = time.perf_counter() - table_started_at
            target_count = count_rows(target_conn, table, target_predicate)
            print(f"Done {table.label}: target now has {target_count} matching rows in {elapsed:.1f}s")
    finally:
        if args.disable_triggers:
            target_conn.execute("SET session_replication_role = DEFAULT")
            target_conn.commit()

    reset_owned_sequences(target_conn, args.schema, tables)
    target_conn.commit()

    total_elapsed = time.perf_counter() - started_at
    if failures:
        print(f"Completed with {len(failures)} failed table(s) in {total_elapsed:.1f}s.", file=sys.stderr)
        return 1

    print(f"Migration completed successfully in {total_elapsed:.1f}s.")
    return 0


def main() -> int:
    if load_dotenv:
        load_dotenv()

    args = parse_args()
    if PSYCOPG_IMPORT_ERROR:
        print(
            "Missing dependency: psycopg. Install it with `pip install \"psycopg[binary]\" python-dotenv`.",
            file=sys.stderr,
        )
        return 2

    source_dsn = args.source_dsn or env_dsn("SOURCE", DEFAULT_SOURCE_HOST)
    target_dsn = args.target_dsn or env_dsn("TARGET", DEFAULT_TARGET_HOST)

    if not source_dsn or not target_dsn:
        print(
            "Provide SOURCE_PG_DSN and TARGET_PG_DSN, or SOURCE_/TARGET_ PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD env vars. "
            "The script can also use the app's PG_DATABASE, PG_USER, and PG_PASSWORD as fallbacks.",
            file=sys.stderr,
        )
        return 2

    source_dsn = with_connect_timeout(source_dsn, args.connect_timeout)
    target_dsn = with_connect_timeout(target_dsn, args.connect_timeout)

    started_at = time.perf_counter()
    print(f"Connecting to source PostgreSQL at {DEFAULT_SOURCE_HOST}...")
    try:
        source_conn = psycopg.connect(source_dsn)
    except Exception as exc:
        print_connection_error("source", DEFAULT_SOURCE_HOST, args.connect_timeout, exc)
        return 1

    with source_conn:
        print(f"Connecting to target PostgreSQL at {DEFAULT_TARGET_HOST}...")
        try:
            target_conn = psycopg.connect(target_dsn)
        except Exception as exc:
            print_connection_error("target", DEFAULT_TARGET_HOST, args.connect_timeout, exc)
            return 1

        try:
            return run_migration(args, source_conn, target_conn, started_at)
        finally:
            target_conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
