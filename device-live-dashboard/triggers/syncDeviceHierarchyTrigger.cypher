CALL apoc.trigger.drop('neo4j', 'syncDeviceHierarchyTrigger');

CALL apoc.trigger.install(
  'neo4j',
  'syncDeviceHierarchyTrigger',
  '
  // 1. Handle Created Nodes
  WITH
    [n IN $createdNodes
     WHERE "DO" IN labels(n) OR "Feeder" IN labels(n) OR "Hydrophone" IN labels(n)
     | {new: n.deviceId, old: null}] AS created,

  // 2. Handle deviceId property updates
    [prop IN coalesce($assignedNodeProperties.deviceId, [])
     WHERE "DO" IN labels(prop.node) OR "Feeder" IN labels(prop.node) OR "Hydrophone" IN labels(prop.node)
     | {new: prop.new, old: prop.old}] AS updated

  WITH created + updated AS allChanges

  // 3. Process and Call API
  UNWIND allChanges AS c
  WITH DISTINCT c WHERE c.new IS NOT NULL
  CALL apoc.load.jsonParams(
    "http://34.93.69.40:3000/api/neo4j-sync/sync-device-hierarchy", 
    {`Content-Type`: "application/json"}, 
    apoc.convert.toJson({deviceId: c.new, oldDeviceId: c.old})
  ) 
  YIELD value 
  RETURN value
  ',
  {phase: 'afterAsync'}
);