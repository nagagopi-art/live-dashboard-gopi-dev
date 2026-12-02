import neo4j from "neo4j-driver";
import { config } from "dotenv";
config();

export const driver = neo4j.driver("bolt://localhost:7687", neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD || "123123123"), { disableLosslessIntegers: true });
const migrationScript = [

    `CREATE CONSTRAINT Tenant_id IF NOT EXISTS FOR (n:Tenant) REQUIRE n.id IS UNIQUE;`,
    `CREATE CONSTRAINT Company_id IF NOT EXISTS FOR (n:Company) REQUIRE n.id IS UNIQUE;`,
    `CREATE CONSTRAINT Farm_id IF NOT EXISTS FOR(n: Farm) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Sector_id IF NOT EXISTS FOR(n: Sector) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Pond_id IF NOT EXISTS FOR(n: Pond) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Aerators_id IF NOT EXISTS FOR(n: Aerators) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Aerator_id IF NOT EXISTS FOR(n: Aerator) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Hydrophone_id IF NOT EXISTS FOR(n: Hydrophone) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT HydrophoneLocation_id IF NOT EXISTS FOR(n: HydrophoneLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Feeder_id IF NOT EXISTS FOR(n: Feeder) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT StarterDevices_id IF NOT EXISTS FOR(n: StarterDevices) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Starter_id IF NOT EXISTS FOR(n: Starter) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT CommonDevices_id IF NOT EXISTS FOR(n: CommonDevices) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT AeratorLocation_id IF NOT EXISTS FOR(n: AeratorLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT PanelBoard_id IF NOT EXISTS FOR(n: PanelBoard) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Warehouse_id IF NOT EXISTS FOR(n: Warehouse) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Devices_id IF NOT EXISTS FOR(n: Devices) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Equipments_id IF NOT EXISTS FOR(n: Equipments) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT StarterLocation_id IF NOT EXISTS FOR(n: StarterLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT FeederLocation_id IF NOT EXISTS FOR(n: FeederLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Feeders_id IF NOT EXISTS FOR(n: Feeders) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Routine_id IF NOT EXISTS FOR(n: Routine) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT DoLocation_id IF NOT EXISTS FOR(n: DoLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT AquaBot_id IF NOT EXISTS FOR(n: AquaBot) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT AquaBotLocation_id IF NOT EXISTS FOR(n: AquaBotLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Nursery_id IF NOT EXISTS FOR(n: Nursery) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT DO_deviceId IF NOT EXISTS FOR(n: DO) REQUIRE n.deviceId IS UNIQUE; `,
    `CREATE CONSTRAINT Gate_id IF NOT EXISTS FOR(n: Gate) REQUIRE n.id IS UNIQUE; `,
    //####Org########
    `CREATE CONSTRAINT Organisation_id IF NOT EXISTS FOR(n: Organisation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Director_id IF NOT EXISTS FOR(n: Director) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT GeneralManager_id IF NOT EXISTS FOR(n: GeneralManager) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Manager_id IF NOT EXISTS FOR(n: Manager) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT AssitentManager_id IF NOT EXISTS FOR(n: AssitentManager) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Supervisor_id IF NOT EXISTS FOR(n: Supervisor) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Operator_id IF NOT EXISTS FOR(n: Operator) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT User_id IF NOT EXISTS FOR(n: User) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Widget_id IF NOT EXISTS FOR(n: Widget) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT DisplayDevice_id IF NOT EXISTS FOR(n: DisplayDevice) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Tester_id IF NOT EXISTS FOR(n: Tester) REQUIRE n.id IS UNIQUE; `,
    // hatchery
    `CREATE CONSTRAINT ProcessingPlant_id IF NOT EXISTS FOR(n: ProcessingPlant) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT ProcessingLine_id IF NOT EXISTS FOR(n: ProcessingLine) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT InwardArea_id IF NOT EXISTS FOR(n: InwardArea) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT OutwardArea_id IF NOT EXISTS FOR(n: OutwardArea) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT PackingArea_id IF NOT EXISTS FOR(n: PackingArea) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT WeighingMachine_id IF NOT EXISTS FOR(n: WeighingMachine) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT TemperatureSensor_id IF NOT EXISTS FOR(n: TemperatureSensor) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Hatcheries_id IF NOT EXISTS FOR(n: Hatcheries) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Hatchery_id IF NOT EXISTS FOR(n: Hatchery) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT HatcheryUnit_id IF NOT EXISTS FOR(n: HatcheryUnit) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT HatcherySection_id IF NOT EXISTS FOR(n: HatcherySection) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT HatcheryTank_id IF NOT EXISTS FOR(n: HatcheryTank) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Tank_id IF NOT EXISTS FOR(n: Tank) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT WeighingLocation_id IF NOT EXISTS FOR(n: WeighingLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT WeighingScale_id IF NOT EXISTS FOR(n: WeighingScale) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Zone_id IF NOT EXISTS FOR(n: Zone) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Powermon_id IF NOT EXISTS FOR(n: Powermon) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT PowermonLocation_id IF NOT EXISTS FOR(n: PowermonLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Shifting_id IF NOT EXISTS FOR(n: Shifting) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Client_id IF NOT EXISTS FOR(n: Client) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT ChilledSection_id IF NOT EXISTS FOR(n: ChilledSection) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT FrozenSection_id IF NOT EXISTS FOR(n: FrozenSection) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Floor_id IF NOT EXISTS FOR(n: Floor) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Sorting_id IF NOT EXISTS FOR(n: Sorting) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT FixedTemperatureLocation_id IF NOT EXISTS FOR(n: FixedTemperatureLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT FixedTemperatureDevice_id IF NOT EXISTS FOR(n: FixedTemperatureDevice) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT WaterLevelStation_id IF NOT EXISTS FOR(n: WaterLevelStation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT WaterLevelSensorLocation_id IF NOT EXISTS FOR(n: WaterLevelSensorLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT WaterLevelSensor_id IF NOT EXISTS FOR(n: WaterLevelSensor) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT APFCLocation_id IF NOT EXISTS FOR (n:APFCLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT APFC_id IF NOT EXISTS FOR (n:APFC) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT PowerStation_id IF NOT EXISTS FOR (n:PowerStation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT PumpMonDLocation_id IF NOT EXISTS FOR (n:PumpMonDLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT PumpMonD_id IF NOT EXISTS FOR (n:PumpMonD) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT CarrierLocation_id IF NOT EXISTS FOR (n:CarrierLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Carrier_id IF NOT EXISTS FOR (n:Carrier) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT Carrier_deviceId IF NOT EXISTS FOR (n:Carrier) REQUIRE n.deviceId IS UNIQUE; `,
    `CREATE CONSTRAINT MovingFeeder_id IF NOT EXISTS FOR (n:MovingFeeder) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT AquaBot2_id IF NOT EXISTS FOR (n:AquaBot2) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT AquaBot2_deviceId IF NOT EXISTS FOR (n:AquaBot2) REQUIRE n.deviceId IS UNIQUE; `,
    `CREATE CONSTRAINT AquaBot2Location_id IF NOT EXISTS FOR (n:AquaBot2Location) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT DASLocation_id IF NOT EXISTS FOR (n:DASLocation) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT DAS_id IF NOT EXISTS FOR (n:DAS) REQUIRE n.id IS UNIQUE; `,
    `CREATE CONSTRAINT DAS_deviceId IF NOT EXISTS FOR (n:DAS) REQUIRE n.deviceId IS UNIQUE; `,
    `CREATE CONSTRAINT Hydrophone_deviceId IF NOT EXISTS FOR (n:Hydrophone) REQUIRE n.deviceId IS UNIQUE; `,
    `CREATE CONSTRAINT CarrierPayload_id IF NOT EXISTS FOR (n:CarrierPayload) REQUIRE n.id IS UNIQUE; `
]
    ;

(async () => {
    const session = driver.session();
    try {
        const tx = session.beginTransaction();
        for (const query of migrationScript) {
            tx.run(query);
        }
        await tx.commit();
        console.log('Migration applied successfully')
    } catch (error) {
        console.error('Error applying migration:', error)
    }
    finally {
        await session.close();
        console.log('Session closed');
        process.exit(0)
    }
})()
