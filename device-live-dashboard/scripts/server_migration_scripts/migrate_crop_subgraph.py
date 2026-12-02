#!/usr/bin/env python3
"""
Copy the Crop hierarchy (Crop + Stocking/Harvest/Netting/Shifting) for every
Pond under a Farm from one Neo4j database to another.

migrate_farm_subgraph.py only walks outgoing relationships starting at Farm,
so it never reaches Crop: Crop points AT Pond (`(Crop)-[:HAS]->(Pond)`, not
the reverse), and Crop's real parent is a per-Tenant singleton container,
not anything under Farm:

    (Tenant)-[:TENANT_CONTAINS]->(Crops)-[:CROPS_CONTAINS]->(Crop)-[:HAS]->(Pond)
    (Crop)-[:HAS]->(Stocking | Harvest | Netting | Shifting | ...)

This script fills that gap. Run migrate_farm_subgraph.py first — it assumes
the Farm's Tenant and Ponds already exist on the target.

Connection env vars:
    SOURCE_NEO_HOST, SOURCE_NEO_USER, SOURCE_NEO_PASSWORD
    DEST_NEO_HOST, DEST_NEO_USER, DEST_NEO_PASSWORD
"""

from __future__ import annotations

import argparse
import os
import sys
from collections import deque
from pathlib import Path
from typing import Any

try:
    from dotenv import load_dotenv
except ImportError:  # dotenv is optional; environment variables still work.
    load_dotenv = None

try:
    from neo4j import GraphDatabase
except ImportError:
    print(
        "Missing dependency: neo4j. Install it with `pip install neo4j python-dotenv`.",
        file=sys.stderr,
    )
    raise

sys.path.insert(0, str(Path(__file__).resolve().parent))
from migrate_farm_subgraph import (  # noqa: E402
    NodeSnapshot,
    RelationshipSnapshot,
    merge_node,
    merge_relationship,
    node_identity,
    node_match_pattern,
    primary_label,
    require_connection_arg,
    should_skip_node,
    snapshot_node,
    snapshot_relationship,
)

DEFAULT_TENANT_ID = "ax"
DEFAULT_FARM_ID = "HLSXk3btL4c50-kppOOE0"


def find_farm_pond_ids(session: Any, farm_id: str) -> list[str]:
    result = session.run(
        """
        MATCH (:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
        RETURN DISTINCT p.id AS pondId
        """,
        farmId=farm_id,
    )
    return [record["pondId"] for record in result if record["pondId"] is not None]


def find_crop_roots(session: Any, pond_ids: list[str]) -> list[Any]:
    if not pond_ids:
        return []
    result = session.run(
        """
        MATCH (p:Pond)
        WHERE p.id IN $pondIds
        MATCH (p)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        RETURN DISTINCT c
        """,
        pondIds=pond_ids,
    )
    return [record["c"] for record in result]


def collect_crop_subgraph(
    driver: Any, farm_id: str
) -> tuple[dict[str, NodeSnapshot], dict[str, RelationshipSnapshot], set[str], set[str], list[str]]:
    nodes: dict[str, NodeSnapshot] = {}
    relationships: dict[str, RelationshipSnapshot] = {}
    visited: set[str] = set()
    queue: deque[str] = deque()
    # Ponds are reachable from Crop (Crop -[:HAS]-> Pond) but already exist on
    # the target from migrate_farm_subgraph.py — keep them for relationship
    # endpoint matching, skip re-writing, and don't expand past them.
    skip_write_element_ids: set[str] = set()
    crop_element_ids: set[str] = set()

    with driver.session() as session:
        pond_ids = find_farm_pond_ids(session, farm_id)
        if not pond_ids:
            raise RuntimeError(f'No Ponds found under Farm id "{farm_id}".')

        for crop_node in find_crop_roots(session, pond_ids):
            snapshot = snapshot_node(crop_node)
            nodes[snapshot.source_element_id] = snapshot
            crop_element_ids.add(snapshot.source_element_id)
            queue.append(snapshot.source_element_id)

        while queue:
            element_id = queue.popleft()
            if element_id in visited:
                continue
            visited.add(element_id)

            result = session.run(
                """
                MATCH (parent)-[rel]->(child)
                WHERE elementId(parent) = $elementId
                RETURN rel, child
                """,
                elementId=element_id,
            )

            for record in result:
                rel_snapshot = snapshot_relationship(record["rel"])
                child_snapshot = snapshot_node(record["child"])
                if should_skip_node(child_snapshot):
                    continue

                relationships[rel_snapshot.source_element_id] = rel_snapshot
                if child_snapshot.source_element_id not in nodes:
                    nodes[child_snapshot.source_element_id] = child_snapshot

                if "Pond" in child_snapshot.labels:
                    skip_write_element_ids.add(child_snapshot.source_element_id)
                    continue

                if child_snapshot.source_element_id not in visited:
                    queue.append(child_snapshot.source_element_id)

    return nodes, relationships, skip_write_element_ids, crop_element_ids, pond_ids


def resolve_or_create_target_crops_node(session: Any, tenant_id: str) -> str:
    result = session.run(
        """
        MATCH (t:Tenant {id: $tenantId})
        MERGE (t)-[:TENANT_CONTAINS]->(cps:Crops)
        RETURN elementId(cps) AS cropsElementId
        """,
        tenantId=tenant_id,
    )
    record = result.single()
    if not record:
        raise RuntimeError(
            f'Could not resolve or create a Crops container for Tenant id "{tenant_id}" on the target. '
            "Does that Tenant exist there? (migrate_farm_subgraph.py assumes it does.)"
        )
    return record["cropsElementId"]


def verify_preexisting_nodes(tx: Any, nodes: dict[str, NodeSnapshot], element_ids: set[str]) -> None:
    missing = []
    for element_id in element_ids:
        node = nodes[element_id]
        key, key_value = node_identity(node)
        result = tx.run(f"MATCH {node_match_pattern('n', node)} RETURN count(n) AS cnt", n_key=key_value)
        if result.single()["cnt"] == 0:
            missing.append(f"{primary_label(node)}({key}={key_value})")
    if missing:
        raise RuntimeError(
            f"{len(missing)} node(s) referenced by this Crop subgraph are missing on the target "
            f"(expected to already exist -- run migrate_farm_subgraph.py first): {', '.join(missing)}"
        )


def apply_crop_subgraph(
    driver: Any,
    nodes: dict[str, NodeSnapshot],
    relationships: dict[str, RelationshipSnapshot],
    skip_write_element_ids: set[str],
    crop_element_ids: set[str],
    tenant_id: str,
) -> None:
    with driver.session() as session:
        tx = session.begin_transaction()
        try:
            verify_preexisting_nodes(tx, nodes, skip_write_element_ids)

            crops_element_id = resolve_or_create_target_crops_node(tx, tenant_id)

            for element_id, node in nodes.items():
                if element_id in skip_write_element_ids:
                    continue
                merge_node(tx, node)
            for relationship in relationships.values():
                merge_relationship(tx, relationship, nodes)

            for crop_element_id in crop_element_ids:
                crop_node = nodes[crop_element_id]
                _, crop_key_value = node_identity(crop_node)
                tx.run(
                    f"""
                    MATCH (cps) WHERE elementId(cps) = $cropsElementId
                    MATCH {node_match_pattern('c', crop_node)}
                    MERGE (cps)-[:CROPS_CONTAINS]->(c)
                    """,
                    cropsElementId=crops_element_id,
                    c_key=crop_key_value,
                )

            tx.commit()
        except Exception:
            tx.rollback()
            raise


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Migrate Crop nodes (and their Stocking/Harvest/Netting/Shifting sub-nodes) for every "
            "Pond under a Farm to another Neo4j server. Run migrate_farm_subgraph.py first."
        )
    )
    parser.add_argument("--tenant-id", default=os.getenv("MIGRATION_TENANT_ID", DEFAULT_TENANT_ID))
    parser.add_argument("--farm-id", default=os.getenv("MIGRATION_FARM_ID", DEFAULT_FARM_ID))
    parser.add_argument("--source-uri", default=os.getenv("SOURCE_NEO_HOST"))
    parser.add_argument("--source-user", default=os.getenv("SOURCE_NEO_USER"))
    parser.add_argument("--source-password", default=os.getenv("SOURCE_NEO_PASSWORD"))
    parser.add_argument("--target-uri", default=os.getenv("DEST_NEO_HOST"))
    parser.add_argument("--target-user", default=os.getenv("DEST_NEO_USER"))
    parser.add_argument("--target-password", default=os.getenv("DEST_NEO_PASSWORD"))
    parser.add_argument("--apply", action="store_true", help="Write to the target database. Without this flag the script only prints counts.")
    return parser


def main() -> int:
    if load_dotenv:
        load_dotenv()

    args = build_arg_parser().parse_args()

    if not args.farm_id:
        raise RuntimeError("Missing --farm-id. Set MIGRATION_FARM_ID in .env or pass --farm-id on the command line.")

    source_uri = require_connection_arg(args.source_uri, "--source-uri", "SOURCE_NEO_HOST")
    source_user = require_connection_arg(args.source_user, "--source-user", "SOURCE_NEO_USER")
    source_password = require_connection_arg(args.source_password, "--source-password", "SOURCE_NEO_PASSWORD")
    target_uri = require_connection_arg(args.target_uri, "--target-uri", "DEST_NEO_HOST")
    target_user = require_connection_arg(args.target_user, "--target-user", "DEST_NEO_USER")
    target_password = require_connection_arg(args.target_password, "--target-password", "DEST_NEO_PASSWORD")

    source_driver = GraphDatabase.driver(source_uri, auth=(source_user, source_password))
    target_driver = GraphDatabase.driver(target_uri, auth=(target_user, target_password))

    try:
        print(f"Source: {source_uri}")
        print(f"Target: {target_uri}")
        print(f'Tenant id: "{args.tenant_id}"')
        print(f'Farm id: "{args.farm_id}"')

        nodes, relationships, skip_write_element_ids, crop_element_ids, pond_ids = collect_crop_subgraph(
            source_driver, args.farm_id
        )
        write_node_count = len(nodes) - len(skip_write_element_ids)
        print(f"Farm has {len(pond_ids)} pond(s); found {len(crop_element_ids)} Crop node(s) attached to them.")
        print(f"Collected {len(nodes)} nodes and {len(relationships)} relationships.")
        print(f"Will write {write_node_count} nodes ({len(skip_write_element_ids)} pre-existing Pond node(s) skipped).")

        if not args.apply:
            print("Dry run only. Re-run with --apply to write to the target database.")
            return 0

        apply_crop_subgraph(target_driver, nodes, relationships, skip_write_element_ids, crop_element_ids, args.tenant_id)
        print(
            f"Migrated {write_node_count} nodes and {len(relationships)} relationships, "
            f"and attached {len(crop_element_ids)} Crop node(s) to the target's Crops container."
        )
        return 0
    finally:
        source_driver.close()
        target_driver.close()


if __name__ == "__main__":
    raise SystemExit(main())
