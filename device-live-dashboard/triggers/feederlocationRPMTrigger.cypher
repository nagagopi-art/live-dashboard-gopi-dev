CALL apoc.trigger.drop('neo4j', 'set_feederlocation_default_rpm');

CALL apoc.trigger.install(
  'neo4j',
  'set_feederlocation_default_rpm',
  '
    UNWIND $createdNodes AS n
    WITH n
    WHERE "FeederLocation" IN labels(n)
    SET
      n.spinnerMotorRpm  = coalesce(n.spinnerMotorRpm, 4500),
      n.augerMotorRpm    = coalesce(n.augerMotorRpm, 120),
      n.gramsPerRotation = coalesce(n.gramsPerRotation, 25),
      n.ampsLimit        = coalesce(n.ampsLimit, 5.5)
  ',
  { phase: 'afterAsync' }
);
