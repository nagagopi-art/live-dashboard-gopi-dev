// =============================================================================
// AeratorLocation.type trigger (APOC)
//
// Whenever an OPERATES relationship is created into an AeratorLocation, stamp
// the aerator with the kind of controller that drives it:
//
//   (:DASLocation)-[:OPERATES]->(al:AeratorLocation)      => al.type = 'DAS'
//   (:StarterLocation)-[:OPERATES]->(al:AeratorLocation)  => al.type = 'STARTER'
//
// Runs in the 'before' phase, i.e. inside the same transaction that creates the
// relationship, so the type is committed together with the link.
//
// Requirements: APOC installed and, in conf/apoc.conf,
//   apoc.trigger.enabled=true
// (restart Neo4j after changing it).
//
// scripts/link-das-aerator-locations.js --install-trigger installs this for you
// (it detects the Neo4j version). To install by hand use ONE of the blocks below.
// =============================================================================

// ---- Neo4j 5.x + APOC 5 : run against the `system` database --------------
// :use system
CALL apoc.trigger.install(
  'neo4j',                         // the database the trigger watches
  'setAeratorLocationType',
  'UNWIND $createdRelationships AS r
   WITH startNode(r) AS loc, endNode(r) AS al, type(r) AS relType
   WHERE relType = "OPERATES" AND al:AeratorLocation
   SET al.type = CASE
       WHEN loc:DASLocation     THEN "DAS"
       WHEN loc:StarterLocation THEN "STARTER"
       ELSE al.type END',
  {phase: 'before'}
);

// ---- Neo4j 4.x + APOC 4 : run against the graph database -----------------
// CALL apoc.trigger.add(
//   'setAeratorLocationType',
//   'UNWIND $createdRelationships AS r
//    WITH startNode(r) AS loc, endNode(r) AS al, type(r) AS relType
//    WHERE relType = "OPERATES" AND al:AeratorLocation
//    SET al.type = CASE
//        WHEN loc:DASLocation     THEN "DAS"
//        WHEN loc:StarterLocation THEN "STARTER"
//        ELSE al.type END',
//   {phase: 'before'}
// );

// ---- Check ------------------------------------------------------------------
// 5.x:  :use system  then  CALL apoc.trigger.show('neo4j');
// 4.x:  CALL apoc.trigger.list();
//
// ---- Remove -----------------------------------------------------------------
// 5.x:  CALL apoc.trigger.drop('neo4j', 'setAeratorLocationType');   (on system)
// 4.x:  CALL apoc.trigger.remove('setAeratorLocationType');
