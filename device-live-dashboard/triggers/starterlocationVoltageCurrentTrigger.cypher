CALL apoc.trigger.drop('neo4j', 'set_starterlocation_default_voltage_current');

CALL apoc.trigger.install(
  'neo4j',
  'set_starterlocation_default_voltage_current',
  '
    UNWIND $createdNodes AS n
    WITH n
    WHERE "StarterLocation" IN labels(n)
    SET
      n.maxVoltage  = coalesce(n.maxVoltage, 480),
      n.minVoltage  = coalesce(n.minVoltage, 350),
      n.maxCurrents = coalesce(n.maxCurrents, 10)
  ',
  { phase: 'afterAsync' }
);
