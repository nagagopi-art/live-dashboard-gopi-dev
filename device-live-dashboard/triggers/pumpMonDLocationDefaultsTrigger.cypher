CALL apoc.trigger.drop('neo4j', 'pumpMonDLocationDefaultsTrigger');

CALL apoc.trigger.install(
  'neo4j',
  'pumpMonDLocationDefaultsTrigger',
  '  // Listen ONLY for newly created PumpMonDLocation nodes
  UNWIND $createdNodes AS n
  WITH n
  WHERE "PumpMonDLocation" IN labels(n)

  // Apply default config values, without overwriting anything set at creation time.
  // farmId, locationId, locationName and pumpingStationId are read live from the graph.
  SET n.periodicIntervalSec = coalesce(n.periodicIntervalSec, 60),
      n.tzHr                = coalesce(n.tzHr, 5),
      n.tzMin               = coalesce(n.tzMin, 30),
      n.pumpModel           = coalesce(n.pumpModel, ""),
      n.shutdownArmed       = coalesce(n.shutdownArmed, n.shutdownEnabled, false),

      // Neo4j cannot store nested maps, so these are saved as JSON strings
      n.thresholds = coalesce(n.thresholds, apoc.convert.toJson({
        minRPM: 1000,
        maxRPM: 2000,
        startDetectRPM: 1500,
        maxTemp: 95,
        overHeatTemp: 105,
        minPressure: 30,
        maxPressure: 70,
        highFuelRate: 20,
        serviceHrs: 400
      })),

      n.calibration = coalesce(n.calibration, apoc.convert.toJson({
        rpmFactor: 0.98,
        rpmTeeth: 136,
        pressureCh: 1,
        pressureRefOhm: 165,
        pressureR0: 2003,
        pressureRH: 1000,
        pressurePSIH: 30,
        pressureSlope: -33.433,
        tempCh: 1,
        tempRefTemp: 24.5,
        tempRefVolt: 1.49,
        tempSlope: 0.05,
        dieselInPL: 860,
        dieselOutPL: 860,
        ignitionStarterIdx: 0,
        ignitionFuelIdx: 1,
        ignitionPrimeSec: 5,
        ignitionCrankSec: 3
      }))
  ',
  {phase: 'afterAsync'}
);
