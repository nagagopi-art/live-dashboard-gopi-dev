#!/usr/bin/env python3
"""
Copy a single Farm's child hierarchy from one Neo4j database to another.
Scope matches:
    MATCH (n:Company {name: "Company"})-[:COMPANY_CONTAINS]->(f:Farm {id: "HLSXk3btL4c50-kppOOE0"})

The Company node and the COMPANY_CONTAINS relationship are included so the
migrated Farm stays attached to its Company on the target. Traversal then walks
every outgoing relationship under the Farm to any depth.

Connection env vars:
    SOURCE_NEO_HOST, SOURCE_NEO_HOST_USER, SOURCE_NEO_HOST_PASSWORD
    TARGET_NEO_HOST, TARGET_NEO_HOST_USER, TARGET_NEO_HOST_PASSWORD

TARGET_NEO_* falls back to the app's NEO_HOST, NEO_HOST_USER, and NEO_HOST_PASSWORD.
"""

from __future__ import annotations

import argparse
import os
import sys
from collections import deque
from dataclasses import dataclass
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


DEFAULT_COMPANY_NAME = "Company"
DEFAULT_FARM_ID = "HLSXk3btL4c50-kppOOE0"
MIGRATION_NODE_KEY = "_migration_source_element_id"
MIGRATION_REL_KEY = "_migration_source_element_id"
SKIP_LABELS = {"Tester"}


@dataclass(frozen=True)
class NodeSnapshot:
    source_element_id: str
    labels: tuple[str, ...]
    properties: dict[str, Any]


@dataclass(frozen=True)
class RelationshipSnapshot:
    source_element_id: str
    start_element_id: str
    end_element_id: str
    rel_type: str
    properties: dict[str, Any]


def cypher_identifier(name: str) -> str:
    if not name:
        raise ValueError("Neo4j label/type cannot be empty")
    return f"`{name.replace('`', '``')}`"


def normalize_value(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: normalize_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [normalize_value(item) for item in value]
    return value


def snapshot_node(node: Any) -> NodeSnapshot:
    return NodeSnapshot(
        source_element_id=node.element_id,
        labels=tuple(sorted(node.labels)),
        properties={key: normalize_value(value) for key, value in dict(node).items()},
    )


def snapshot_relationship(rel: Any) -> RelationshipSnapshot:
    return RelationshipSnapshot(
        source_element_id=rel.element_id,
        start_element_id=rel.start_node.element_id,
        end_element_id=rel.end_node.element_id,
        rel_type=rel.type,
        properties={key: normalize_value(value) for key, value in dict(rel).items()},
    )


def should_skip_node(node: NodeSnapshot) -> bool:
    return any(label in SKIP_LABELS for label in node.labels)


def node_identity(node: NodeSnapshot) -> tuple[str, Any]:
    if node.properties.get("id") is not None:
        return "id", node.properties["id"]
    if node.properties.get("deviceId") is not None:
        return "deviceId", node.properties["deviceId"]
    if "Company" in node.labels and node.properties.get("name") is not None:
        return "name", node.properties["name"]
    return MIGRATION_NODE_KEY, node.source_element_id


def primary_label(node: NodeSnapshot) -> str:
    if not node.labels:
        raise ValueError(f"Source node {node.source_element_id} has no labels")
    return node.labels[0]


def node_match_pattern(variable: str, node: NodeSnapshot) -> str:
    key, _ = node_identity(node)
    return f"({variable}:{cypher_identifier(primary_label(node))} {{{cypher_identifier(key)}: ${variable}_key}})"


def find_start_scope(session: Any, company_name: str, farm_id: str) -> tuple[list[Any], list[Any], list[str], str | None]:
    result = session.run(
        """
        MATCH (company:Company {name: $companyName})-[rel:COMPANY_CONTAINS]->(farm:Farm {id: $farmId})
        RETURN company, rel, farm
        """,
        companyName=company_name,
        farmId=farm_id,
    )
    record = result.single()
    if not record:
        return [], [], [], None
    company = record["company"]
    farm = record["farm"]
    return [company, farm], [record["rel"]], [farm.element_id], company.element_id


def collect_subgraph(driver: Any, company_name: str, farm_id: str) -> tuple[dict[str, NodeSnapshot], dict[str, RelationshipSnapshot], set[str]]:
    nodes: dict[str, NodeSnapshot] = {}
    relationships: dict[str, RelationshipSnapshot] = {}
    visited: set[str] = set()
    queue: deque[str] = deque()
    # Nodes that already exist on the target and must not be re-written (only
    # referenced when resolving relationship endpoints). The Company is created
    # up front on the target, so we keep it in `nodes` for the COMPANY_CONTAINS
    # edge but skip merging it.
    skip_write_element_ids: set[str] = set()

    with driver.session() as session:
        start_nodes, start_relationships, traversal_roots, company_element_id = find_start_scope(session, company_name, farm_id)
        if not start_nodes:
            raise RuntimeError(
                f'No source graph found for Company "{company_name}" with Farm id "{farm_id}".'
            )
        if company_element_id is not None:
            skip_write_element_ids.add(company_element_id)

        for node in start_nodes:
            snapshot = snapshot_node(node)
            nodes[snapshot.source_element_id] = snapshot
        for relationship in start_relationships:
            snapshot = snapshot_relationship(relationship)
            relationships[snapshot.source_element_id] = snapshot
        for element_id in traversal_roots:
            queue.append(element_id)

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
                    queue.append(child_snapshot.source_element_id)

    return nodes, relationships, skip_write_element_ids


def merge_node(session: Any, node: NodeSnapshot) -> None:
    key, key_value = node_identity(node)
    label = cypher_identifier(primary_label(node))
    extra_labels = "".join(
        f" SET n:{cypher_identifier(label_name)}"
        for label_name in node.labels
        if label_name != primary_label(node)
    )

    properties = dict(node.properties)
    if key == MIGRATION_NODE_KEY:
        properties[MIGRATION_NODE_KEY] = node.source_element_id

    query = (
        f"MERGE (n:{label} {{{cypher_identifier(key)}: $keyValue}}) "
        "SET n += $properties"
        f"{extra_labels}"
    )
    session.run(query, keyValue=key_value, properties=properties)


def merge_relationship(
    session: Any,
    relationship: RelationshipSnapshot,
    nodes: dict[str, NodeSnapshot],
) -> None:
    start_node = nodes[relationship.start_element_id]
    end_node = nodes[relationship.end_element_id]
    _, start_key_value = node_identity(start_node)
    _, end_key_value = node_identity(end_node)
    rel_type = cypher_identifier(relationship.rel_type)
    properties = dict(relationship.properties)
    properties[MIGRATION_REL_KEY] = relationship.source_element_id

    query = (
        f"MATCH {node_match_pattern('start', start_node)} "
        f"MATCH {node_match_pattern('end', end_node)} "
        f"MERGE (start)-[rel:{rel_type} {{{cypher_identifier(MIGRATION_REL_KEY)}: $relSourceElementId}}]->(end) "
        "SET rel += $properties"
    )
    session.run(
        query,
        start_key=start_key_value,
        end_key=end_key_value,
        relSourceElementId=relationship.source_element_id,
        properties=properties,
    )


def apply_subgraph(
    driver: Any,
    nodes: dict[str, NodeSnapshot],
    relationships: dict[str, RelationshipSnapshot],
    skip_write_element_ids: set[str],
) -> None:
    with driver.session() as session:
        tx = session.begin_transaction()
        try:
            for element_id, node in nodes.items():
                if element_id in skip_write_element_ids:
                    continue
                merge_node(tx, node)
            for relationship in relationships.values():
                merge_relationship(tx, relationship, nodes)
            tx.commit()
        except Exception:
            tx.rollback()
            raise


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Migrate a single Farm's Neo4j child hierarchy (scoped by Farm id) to another Neo4j server.")
    parser.add_argument("--company-name", default=os.getenv("MIGRATE_COMPANY_NAME", DEFAULT_COMPANY_NAME))
    parser.add_argument(
        "--farm-id",
        default=os.getenv("MIGRATE_FARM_ID", DEFAULT_FARM_ID),
        help="Farm id to scope under the company.",
    )
    parser.add_argument("--source-uri", default=os.getenv("SOURCE_NEO_HOST"))
    parser.add_argument("--source-user", default=os.getenv("SOURCE_NEO_HOST_USER"))
    parser.add_argument("--source-password", default=os.getenv("SOURCE_NEO_HOST_PASSWORD"))
    parser.add_argument("--target-uri", default=os.getenv("TARGET_NEO_HOST", os.getenv("NEO_HOST")))
    parser.add_argument("--target-user", default=os.getenv("TARGET_NEO_HOST_USER", os.getenv("NEO_HOST_USER")))
    parser.add_argument("--target-password", default=os.getenv("TARGET_NEO_HOST_PASSWORD", os.getenv("NEO_HOST_PASSWORD")))
    parser.add_argument("--apply", action="store_true", help="Write to the target database. Without this flag the script only prints counts.")
    return parser


def require_connection_arg(value: str | None, arg_name: str, env_name: str) -> str:
    if value:
        return value
    raise RuntimeError(f"Missing {arg_name}. Set {env_name} in .env or pass {arg_name} on the command line.")


def main() -> int:
    if load_dotenv:
        load_dotenv()

    args = build_arg_parser().parse_args()

    if not args.farm_id:
        raise RuntimeError("Missing --farm-id. Set MIGRATE_FARM_ID in .env or pass --farm-id on the command line.")

    source_uri = require_connection_arg(args.source_uri, "--source-uri", "SOURCE_NEO_HOST")
    source_user = require_connection_arg(args.source_user, "--source-user", "SOURCE_NEO_HOST_USER")
    source_password = require_connection_arg(args.source_password, "--source-password", "SOURCE_NEO_HOST_PASSWORD")
    target_uri = require_connection_arg(args.target_uri, "--target-uri", "TARGET_NEO_HOST or NEO_HOST")
    target_user = require_connection_arg(args.target_user, "--target-user", "TARGET_NEO_HOST_USER or NEO_HOST_USER")
    target_password = require_connection_arg(args.target_password, "--target-password", "TARGET_NEO_HOST_PASSWORD or NEO_HOST_PASSWORD")

    source_driver = GraphDatabase.driver(source_uri, auth=(source_user, source_password))
    target_driver = GraphDatabase.driver(target_uri, auth=(target_user, target_password))

    try:
        print(f"Source: {source_uri}")
        print(f"Target: {target_uri}")
        print(f'Company: "{args.company_name}"')
        print(f'Farm id: "{args.farm_id}"')

        nodes, relationships, skip_write_element_ids = collect_subgraph(source_driver, args.company_name, args.farm_id)
        write_node_count = len(nodes) - len(skip_write_element_ids)
        print(f"Collected {len(nodes)} nodes and {len(relationships)} relationships.")
        print(f"Will write {write_node_count} nodes ({len(skip_write_element_ids)} pre-existing node(s) skipped, e.g. Company).")

        if not args.apply:
            print("Dry run only. Re-run with --apply to write to the target database.")
            return 0

        apply_subgraph(target_driver, nodes, relationships, skip_write_element_ids)
        print(f"Migrated {write_node_count} nodes and {len(relationships)} relationships successfully.")
        return 0
    finally:
        source_driver.close()
        target_driver.close()


if __name__ == "__main__":
    raise SystemExit(main())
