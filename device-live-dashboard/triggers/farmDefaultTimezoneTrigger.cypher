CALL apoc.trigger.drop('neo4j', 'farmDefaultTimezoneTrigger');

CALL apoc.trigger.install(
  'neo4j',
  'farmDefaultTimezoneTrigger',
  '  // Listen ONLY for newly created Farm nodes
  UNWIND $createdNodes AS n
  WITH n
  WHERE "Farm" IN labels(n)

  // Apply default timezone values, without overwriting anything set at creation time
  SET n.timezone = coalesce(n.timezone, "America/Guayaquil"),
      n.farmtimeZoneOffset = coalesce(n.farmtimeZoneOffset, -18000000)
  ',
  {phase: 'afterAsync'}
);
