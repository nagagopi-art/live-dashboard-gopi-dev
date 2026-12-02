export class DeviceLog {
    constructor({
        deviceId = null,
        deviceName = null,
        deviceType = null,
        locationId = null,
        farmId = null,
        farmName = null,
        pondId = null,
        pondName = null,
        zoneId = null,
        zoneName = null,
        userId = null,
        userName = null,
        action = null,
        rawPacket = null,
    } = {}) {
        this.deviceId = deviceId;
        this.deviceName = deviceName;
        this.deviceType = deviceType;
        this.locationId = locationId;
        this.farmId = farmId;
        this.farmName = farmName;
        this.pondId = pondId;
        this.pondName = pondName;
        this.zoneId = zoneId;
        this.zoneName = zoneName;
        this.userId = userId;
        this.userName = userName;
        this.action = action;
        this.rawPacket = rawPacket;
    }

    toJSON() {
        return {
            deviceId: this.deviceId,
            deviceName: this.deviceName,
            deviceType: this.deviceType,
            locationId: this.locationId,
            farmId: this.farmId,
            farmName: this.farmName,
            pondId: this.pondId,
            pondName: this.pondName,
            zoneId: this.zoneId,
            zoneName: this.zoneName,
            userId: this.userId,
            userName: this.userName,
            action: this.action,
            rawPacket: this.rawPacket,
        };
    }
}
