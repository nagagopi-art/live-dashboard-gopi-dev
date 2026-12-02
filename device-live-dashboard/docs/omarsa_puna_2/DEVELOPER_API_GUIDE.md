# NextVue Developer API Guide

This guide covers the APIs available for external developers to integrate with the NextVue platform. It walks through authentication, device discovery, and feed data retrieval.

---

## Base URL

```
https://api-omarsa.nextvue.io/api
```

---

## Step-by-Step Integration Flow

```
1. Login                         →  Receive Authentication Token
2. Get Organisation Profile      →  Save client_id & client_secret
3. Re-generate Token             →  Use on token expiry (no login needed)
4. Get Farms                     →  Discover farmId(s) & farmName(s) you have access to
5. Get Devices                   →  Discover deviceId, pondId, etc.
6. Get Dispensed Feed Grouped    →  Fetch mode-wise feed data
7. Get Alarms List               →  Fetch alarms for a time range
8. Get Water Pumps               →  Discover water pump (pumpmon) devices
9. Get Water Pump Run Sessions   →  Fetch per-run pump sessions for a time range
10. Get Water Pump Readings      →  Fetch raw pump sensor readings for a time range

Account management (optional):
  11. Update Password            →  Change account password
  12. Regenerate Client Secret   →  Rotate client secret
```

---

## 1. Login

Authenticate with your organisation credentials to receive an Authentication Token.

**Endpoint**

```
POST /api/auth-platform/organizations/login
```

**Request Body** (`application/json`)

| Field        | Type   | Required | Description                       |
|--------------|--------|----------|-----------------------------------|
| `identifier` | string | Yes      | Your registered email or org name |
| `password`   | string | Yes      | Your account password             |

**Example Request**

```json
{
  "identifier": "puna2.omarsa@ax.com",
  "password": "OmarsaPuna2"
}
```

**Success Response** `200 OK`

```json
{
  "organization": {
    "id": 1,
    "org_name": "Your Organisation",
    "email": "your-email@example.com",
    "is_active": true
  },
  "client_id": "aq_xxxxxxxxxxxxxxxx",
  "token": "<Authentication Token>",
  "expires_in": "24h",
  "token_type": "Bearer",
  "message": "Login successful. Use the token for API access."
}
```

**Error Responses**

| Status | Meaning                            |
|--------|------------------------------------|
| `400`  | Missing `identifier` or `password` |
| `401`  | Invalid credentials                |
| `403`  | Organisation account is inactive   |

> **Note:** After login, call **Get Organisation Profile** (§2) to retrieve and save your `client_id` and `client_secret` for token renewal.

---

## 2. Get Organisation Profile

Returns your organisation details and API client credentials (`client_id` and `client_secret`). Call this once after your first login and store the credentials securely.

**Endpoint**

```
GET /api/auth-platform/organizations/profile
```

**Headers**

```
Authorization: Bearer <token>
```

**Success Response** `200 OK`

```json
{
  "organization": {
    "id": 1,
    "org_name": "Your Organisation",
    "email": "your-email@example.com",
    "is_active": true,
    "created_at": "2025-01-15T10:00:00.000Z",
    "updated_at": "2025-01-15T10:00:00.000Z"
  },
  "client": {
    "client_id": "aq_xxxxxxxxxxxxxxxx",
    "client_secret": "cs_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    "app_name": "Hydrophone",
    "is_active": true,
    "created_at": "2025-01-15T10:00:00.000Z",
    "updated_at": "2025-01-15T10:00:00.000Z"
  }
}
```

> **Important:** Store `client_id` and `client_secret` securely. These are used to renew your Authentication Token without logging in again (see §3).

**Error Responses**

| Status | Meaning                                    |
|--------|--------------------------------------------|
| `401`  | Token missing, invalid, or expired         |

---

## 3. Re-generate Token (Client Credentials)

Use your `client_id` and `client_secret` to get a fresh token when the current one expires, without prompting the user to log in again.

**Endpoint**

```
POST /api/auth-platform/client/generateToken
```

**Request Body** (`application/json`)

| Field           | Type   | Required | Description                                            |
|-----------------|--------|----------|--------------------------------------------------------|
| `client_id`     | string | Yes      | Retrieved from the Get Organisation Profile endpoint   |
| `client_secret` | string | Yes      | Retrieved from the Get Organisation Profile endpoint   |

**Example Request**

```json
{
  "client_id": "aq_xxxxxxxxxxxxxxxx",
  "client_secret": "cs_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
}
```

**Success Response** `200 OK`

```json
{
  "token": "<Authentication Token>",
  "expires_in": "24h",
  "token_type": "Bearer"
}
```

**Error Responses**

| Status | Meaning                                    |
|--------|--------------------------------------------|
| `400`  | Missing `client_id` or `client_secret`     |
| `401`  | Invalid client credentials                 |
| `403`  | Client or organisation account is inactive |

---

## Authentication Header

All endpoints below require the Authentication Token in the `Authorization` header:

```
Authorization: Bearer <token>
```

---

## Farm Access

Each API client can be granted access to one or more farms (`farm_ids`). Endpoints that return farm-scoped data (`Get Devices`, `Get Dispensed Feed Grouped`, `Get Alarms List`, `Get Water Pumps`, `Get Water Pump Run Sessions`) require a `farmId` query parameter:

- `farmId` must be one of the farms your client has been granted access to, otherwise the request is rejected with `403`.
- If your client has not been granted access to any farm, these endpoints return `403`.

Use **Get Farms** (§4) to discover which `farmId`(s) your client can use.

---

## 4. Get Farms

Returns the list of farms (with names) your API client has been granted access to.

**Endpoint**

```
GET /api/auth-platform/client/farms
```

**Headers**

```
Authorization: Bearer <token>
```

**Success Response** `200 OK`

```json
{
  "farms": [
    { "farmId": "G0GPpMJoRjk5qPmp2rrlE", "farmName": "Omarsa Puna 2" }
  ]
}
```

**Response Fields**

| Field              | Type   | Description                                     |
|--------------------|--------|--------------------------------------------------|
| `farms[].farmId`   | string | Unique ID of the farm                           |
| `farms[].farmName` | string | Name of the farm                                |

**Error Responses**

| Status | Meaning                                    |
|--------|--------------------------------------------|
| `401`  | Token missing, invalid, or expired         |

---

## 5. Get Devices

Returns all Feeder and Feedmon devices linked to your farm, along with their associated pond details.

**Endpoint**

```
GET /api/devices/
```

**Headers**

```
Authorization: Bearer <token>
```

**Query Parameters**

| Parameter | Type   | Required | Description                                                                 |
|-----------|--------|----------|-------------------------------------------------------------------------------|
| `farmId`  | string | Yes      | One of the farm IDs from §4.                                              |

**Success Response** `200 OK`

```json
[
  {
    "deviceId": "FEEDER_MAC_001",
    "pondName": "Pond A",
    "deviceType": "Feeder",
    "pondId": "pond-uuid-001"
  },
  {
    "deviceId": "FEEDMON_MAC_001",
    "pondName": "Pond A",
    "deviceType": "Feedmon",
    "pondId": "pond-uuid-001"
  }
]
```

**Response Fields**

| Field        | Type   | Description                                     |
|--------------|--------|-------------------------------------------------|
| `deviceId`   | string | Unique MAC-based ID of the device               |
| `pondName`   | string | Name of the pond the device belongs to          |
| `deviceType` | string | `"Feeder"` or `"Feedmon"` (hydrophone/feedmon)  |
| `pondId`     | string | Unique ID of the pond                           |

**Error Responses**

| Status | Meaning                                                  |
|--------|-----------------------------------------------------------|
| `400`  | Missing `farmId` query parameter                         |
| `401`  | Token missing, invalid, or expired                       |
| `403`  | No farms assigned, or `farmId` not in your accessible farms |

---

## 6. Get Dispensed Feed Grouped

Returns mode-wise feed dispensed by each feeder device for a given time range, grouped by device and pond.

**Endpoint**

```
GET /api/feeder-sensor/getDispensedFeedGrouped
```

**Headers**

```
Authorization: Bearer <token>
```

**Query Parameters**

| Parameter | Type   | Required | Description                                                              |
|-----------|--------|----------|--------------------------------------------------------------------------|
| `start`   | string | Yes      | Start of the time range — ISO 8601 datetime, e.g. `2025-05-01T00:00:00` |
| `end`     | string | Yes      | End of the time range — ISO 8601 datetime, e.g. `2025-05-07T23:59:59`   |
| `farmId`  | string | Yes      | One of the farm IDs from §4.                                              |

**Example Request**

```
GET /api/feeder-sensor/getDispensedFeedGrouped?start=2025-05-01T00:00:00&end=2025-05-07T23:59:59
Authorization: Bearer <token>
```

**Success Response** `200 OK`

```json
[
  {
    "deviceId": "FEEDER_MAC_001",
    "pond_name": "Pond A",
    "pond_id": "pond-uuid-001",
    "feedData": [
      { "mode": "schedule",   "dispensed_feed": 12.500 },
      { "mode": "checktray",  "dispensed_feed": 4.200 },
      { "mode": "hydrophone", "dispensed_feed": 7.850 }
    ]
  },
  {
    "deviceId": "FEEDER_MAC_002",
    "pond_name": "Pond B",
    "pond_id": "pond-uuid-002",
    "feedData": [
      { "mode": "schedule", "dispensed_feed": 9.100 }
    ]
  }
]
```

**Response Fields**

| Field                       | Type   | Description                                         |
|-----------------------------|--------|-----------------------------------------------------|
| `deviceId`                  | string | Feeder device identifier                            |
| `pond_name`                 | string | Name of the pond                                    |
| `pond_id`                   | string | Unique ID of the pond                               |
| `feedData`                  | array  | List of mode-wise feed entries                      |
| `feedData[].mode`           | string | Feed mode: `schedule`, `checktray`, or `hydrophone` |
| `feedData[].dispensed_feed` | number | Feed dispensed in this mode (kg), rounded to 3 dp  |

**Error Responses**

| Status | Meaning                                                  |
|--------|-------------------------------------------------------------|
| `400`  | Missing `start`, `end`, or `farmId` query parameter      |
| `401`  | Token missing, invalid, or expired                        |
| `403`  | No farms assigned, or `farmId` not in your accessible farms |
| `500`  | Internal server error                                     |

---

## 7. Get Alarms List

Returns all alarms for your farm within a given timestamp range.

**Endpoint**

```
GET /api/alarms/list
```

**Headers**

```
Authorization: Bearer <token>
```

**Query Parameters**

| Parameter | Type   | Required | Description                                                              |
|-----------|--------|----------|--------------------------------------------------------------------------|
| `start`   | string | Yes      | Start of the time range — ISO 8601 datetime, e.g. `2025-05-01T00:00:00` |
| `end`     | string | Yes      | End of the time range — ISO 8601 datetime, e.g. `2025-05-07T23:59:59`   |
| `farmId`  | string | Yes      | One of the farm IDs from §4.                                              |

**Example Request**

```
GET /api/alarms/list?start=2025-05-01T00:00:00&end=2025-05-07T23:59:59
Authorization: Bearer <token>
```

**Success Response** `200 OK`

```json
[
  {
    "id": 4231,
    "deviceId": "28:05:A5:78:E7:40",
    "sensorType": "feeder",
    "sensorLocationId": "eMD-Hn3zScGk4mkPvG-9V",
    "sensorLocationName": "T1",
    "farmId": "G0GPpMJoRjk5qPmp2rrlE",
    "farmName": "Omarsa Puna 2 ",
    "pondId": "jw4QCUtjRiijfVSG8GIu-",
    "pondName": "PD126",
    "alarmTypeId": 4,
    "alarmType": "Spinner Stopped",
    "severity": "Critical",
    "category": "FDS",
    "subCategory": "Spinner Motor Under Voltage",
    "alarmOccurredAt": "2026-06-17T04:40:59.000Z",
    "faultValue": "",
    "isAlarmResolved": false,
    "date": "2026-06-16",
    "epoch": 1781671264,
    "createdAt": "2026-06-17T04:41:04.275Z",
    "resolvedBy": null,
    "resolvedAt": null
  }
]
```

**Response Fields**

| Field                | Type    | Description                                                                              |
|----------------------|---------|------------------------------------------------------------------------------------------|
| `id`                 | integer | Unique alarm record ID                                                                   |
| `deviceId`           | string  | MAC address of the device that triggered the alarm (e.g. `28:05:A5:78:E7:40`)           |
| `sensorType`         | string  | Type of sensor — `feeder` or `feedmon`                                                   |
| `sensorLocationId`   | string  | Unique ID of the sensor location                                                         |
| `sensorLocationName` | string  | Short name of the sensor location (e.g. `T1`)                                            |
| `farmId`             | string  | Unique ID of the farm                                                                    |
| `farmName`           | string  | Name of the farm                                                                         |
| `pondId`             | string  | Unique ID of the pond                                                                    |
| `pondName`           | string  | Name of the pond (e.g. `PD126`)                                                          |
| `alarmTypeId`        | integer | ID of the alarm type in the catalog                                                      |
| `alarmType`          | string  | Human-readable alarm name (e.g. `Spinner Stopped`)                                      |
| `severity`           | string  | Alarm severity — `Critical`, `Warning`, or `Info`                                        |
| `category`           | string  | Alarm category (e.g. `FDS`)                                                              |
| `subCategory`        | string  | Specific fault within the category (e.g. `Spinner Motor Under Voltage`)                  |
| `alarmOccurredAt`    | string  | ISO 8601 timestamp when the alarm was triggered                                          |
| `faultValue`         | string  | Sensor reading that triggered the alarm; empty string `""` if not applicable             |
| `isAlarmResolved`    | boolean | `true` if the alarm has been resolved, `false` if still active                           |
| `date`               | string  | Local date of the alarm in `YYYY-MM-DD` format                                           |
| `epoch`              | number  | Unix timestamp (seconds) of the alarm                                                    |
| `createdAt`          | string  | ISO 8601 timestamp when the record was inserted                                          |
| `resolvedBy`         | string  | Name of who resolved the alarm; `"Automatic"` if system-resolved; `null` if unresolved  |
| `resolvedAt`         | string  | ISO 8601 timestamp of resolution; `null` if unresolved                                   |

**Error Responses**

| Status | Meaning                                                  |
|--------|-------------------------------------------------------------|
| `400`  | Missing `start`, `end`, or `farmId` query parameter      |
| `401`  | Token missing, invalid, or expired                        |
| `403`  | No farms assigned, or `farmId` not in your accessible farms |
| `500`  | Internal server error                                     |

---

## 8. Get Water Pumps

Returns all water pump (pumpmon) devices linked to your farm, walking the
`Water Pumping Station → Water Pump Location → Water Pump` hierarchy.

**Endpoint**

```
GET /api/water-pumps/
```

**Headers**

```
Authorization: Bearer <token>
```

**Query Parameters**

| Parameter | Type   | Required | Description                    |
|-----------|--------|----------|--------------------------------|
| `farmId`  | string | Yes      | One of the farm IDs from §4.   |

**Success Response** `200 OK`

```json
[
  {
    "deviceId": "10:06:1C:07:D4:B0",
    "pumpId": "wpl-uuid-001",
    "pumpName": "Pump 1",
    "pumpingStationId": "wps-uuid-001",
    "pumpingStationName": "Main Pumping Station"
  }
]
```

**Response Fields**

| Field                | Type   | Description                                          |
|----------------------|--------|------------------------------------------------------|
| `deviceId`           | string | Unique MAC-based ID of the water pump device        |
| `pumpId`             | string | Unique ID of the water pump location                |
| `pumpName`           | string | Name of the water pump location (e.g. `Pump 1`)     |
| `pumpingStationId`   | string | Unique ID of the pumping station                    |
| `pumpingStationName` | string | Name of the pumping station                         |

**Error Responses**

| Status | Meaning                                                     |
|--------|------------------------------------------------------------|
| `401`  | Token missing, invalid, or expired                        |
| `403`  | No farms assigned, or `farmId` not in your accessible farms |
| `500`  | Internal server error                                     |

---

## 9. Get Water Pump Run Sessions

Returns per-run pumping sessions for every water pump on your farm within a
local-date range. Each session is one continuous pump run, with duration, water
pumped and engine stats. Backed by the same aggregation as the internal
`getWaterpumpSummary/v2`.

**Endpoint**

```
GET /api/water-pumps/run-sessions
```

**Headers**

```
Authorization: Bearer <token>
```

**Query Parameters**

| Parameter | Type   | Required | Description                                                        |
|-----------|--------|----------|-------------------------------------------------------------------|
| `start`   | string | Yes      | Start of the range — local date `YYYY-MM-DD`, e.g. `2025-05-01`   |
| `end`     | string | Yes      | End of the range — local date `YYYY-MM-DD`, e.g. `2025-05-07`     |
| `farmId`  | string | Yes      | One of the farm IDs from §4.                                       |

Dates are bucketed in the farm's configured timezone. `start` and `end` are both inclusive.

**Example Request**

```
GET /api/water-pumps/run-sessions?start=2025-05-01&end=2025-05-07&farmId=G0GPpMJoRjk5qPmp2rrlE
Authorization: Bearer <token>
```

**Success Response** `200 OK`

```json
[
  {
    "deviceId": "10:06:1C:07:D4:B0",
    "pumpId": "wpl-uuid-001",
    "pumpName": "Pump 1",
    "pumpingStationId": "wps-uuid-001",
    "pumpingStationName": "Main Pumping Station",
    "sessionStart": "2025-05-03T06:12:44.000Z",
    "startEpoch": 1746252764,
    "endEpoch": 1746270764,
    "durationSeconds": 24312,
    "durationHours": 6.753333333333333,
    "totalDieselConsumed": 473.5,
    "dieselConsumptionPerHour": 70.11640821027518,
    "maxRpm": 1820,
    "avgRpm": 1755.4,
    "maxEngineTemp": 88,
    "avgEngineTemp": 79.6
  }
]
```

**Response Fields**

| Field                | Type   | Description                                                     |
|----------------------|--------|---------------------------------------------------------------|
| `deviceId`           | string | Water pump device identifier                                   |
| `pumpId`             | string | Unique ID of the water pump location                           |
| `pumpName`           | string | Name of the water pump location (e.g. `Pump 1`)                |
| `pumpingStationId`   | string | Unique ID of the pumping station                               |
| `pumpingStationName` | string | Name of the pumping station                                    |
| `sessionStart`       | string | ISO 8601 timestamp of the session's first reading              |
| `startEpoch`         | number | Unix timestamp (seconds) of the session start                  |
| `endEpoch`           | number | Unix timestamp (seconds) of the session end                    |
| `durationSeconds`         | number | Session duration in seconds                                       |
| `durationHours`           | number | Session duration in hours (`durationSeconds / 3600`)              |
| `totalDieselConsumed`     | number | Volume metered during the session (litres)                        |
| `dieselConsumptionPerHour`| number | `totalDieselConsumed` per hour of run time (litres/h)             |
| `maxRpm`                  | number | Peak engine RPM during the session                               |
| `avgRpm`                  | number | Average engine RPM (non-zero readings)                           |
| `maxEngineTemp`           | number | Peak engine temperature during the session                       |
| `avgEngineTemp`           | number | Average engine temperature (non-zero readings)                   |

**Error Responses**

| Status | Meaning                                                     |
|--------|------------------------------------------------------------|
| `400`  | Missing `start`, `end`, or `farmId` query parameter       |
| `401`  | Token missing, invalid, or expired                        |
| `403`  | No farms assigned, or `farmId` not in your accessible farms |
| `500`  | Internal server error                                     |

---

## 10. Get Water Pump Readings

Returns raw sensor readings for water pumps on your farm within a datetime
range, one row per reading. Optionally scope to a single device.

**Endpoint**

```
GET /api/water-pumps/readings
```

**Headers**

```
Authorization: Bearer <token>
```

**Query Parameters**

| Parameter  | Type   | Required | Description                                                              |
|------------|--------|----------|---------------------------------------------------------------------------|
| `farmId`   | string | Yes      | One of the farm IDs from §4.                                              |
| `deviceId` | string | No       | Water pump device ID from §8, to scope results to a single pump.        |
| `start`    | string | Yes      | Start of the time range — ISO 8601 datetime, e.g. `2025-05-01T00:00:00` |
| `end`      | string | Yes      | End of the time range — ISO 8601 datetime, e.g. `2025-05-07T23:59:59`   |

**Example Request**

```
GET /api/water-pumps/readings?farmId=G0GPpMJoRjk5qPmp2rrlE&start=2025-05-01T00:00:00&end=2025-05-07T23:59:59
Authorization: Bearer <token>
```

**Success Response** `200 OK`

```json
[
  {
    "deviceId": "10:06:1C:07:D4:B0",
    "pumpId": "wpl-uuid-001",
    "pumpName": "Pump 1",
    "farmId": "G0GPpMJoRjk5qPmp2rrlE",
    "dateTime": "2025-05-03T06:12:44.000Z",
    "engineRpm": 1820,
    "runHours": 1452.6,
    "flow": 68.4,
    "gallonsUse": 12043.8,
    "gallonsIn": 6100.2,
    "gallonsOut": 5943.6,
    "oilPressure": 42,
    "engineTemp": 82
  }
]
```

**Response Fields**

| Field         | Type   | Description                                        |
|---------------|--------|-----------------------------------------------------|
| `deviceId`    | string | Water pump device identifier                        |
| `pumpId`      | string | Unique ID of the water pump location                |
| `pumpName`    | string | Name of the water pump location (e.g. `Pump 1`)     |
| `farmId`      | string | Unique ID of the farm                               |
| `dateTime`    | string | ISO 8601 timestamp of the reading                   |
| `engineRpm`   | number | Engine RPM at the time of the reading               |
| `runHours`    | number | Cumulative engine run hours                         |
| `flow`        | number | Instantaneous flow rate                             |
| `gallonsUse`  | number | Cumulative volume used/metered                       |
| `gallonsIn`   | number | Cumulative volume in                                 |
| `gallonsOut`  | number | Cumulative volume out                                |
| `oilPressure` | number | Engine oil pressure                                  |
| `engineTemp`  | number | Engine temperature                                   |

**Error Responses**

| Status | Meaning                                                     |
|--------|--------------------------------------------------------------|
| `400`  | Missing `start` or `end` query parameter                    |
| `401`  | Token missing, invalid, or expired                          |
| `403`  | No farms assigned, or `farmId` not in your accessible farms |
| `500`  | Internal server error                                       |

---

## 11. Update Password

Change your organisation account password. Requires your current password for verification.

**Endpoint**

```
PUT /api/auth-platform/organizations/password
```

**Headers**

```
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body**

| Field              | Type   | Required | Description             |
|--------------------|--------|----------|-------------------------|
| `current_password` | string | Yes      | Your current password   |
| `new_password`     | string | Yes      | The new password to set |

Password requirements: minimum 8 characters, at least one uppercase letter, one lowercase letter, one number, and one special character.

**Example Request**

```json
{
  "current_password": "OldPassword123!",
  "new_password": "NewPassword456@"
}

```

**Success Response** `200 OK`

```json
{
  "message": "Password updated successfully"
}
```

**Error Responses**

| Status | Meaning                                         |
|--------|-------------------------------------------------|
| `400`  | Missing fields or new password fails validation |
| `401`  | Current password is incorrect, or token invalid |

---

## 12. Regenerate Client Secret

Rotate your `client_secret`. The old secret is immediately invalidated. Requires your account password to confirm the action.

**Endpoint**

```
POST /api/auth-platform/client/regenerate-secret
```

**Headers**

```
Authorization: Bearer <token>
Content-Type: application/json
```

**Request Body**

| Field      | Type   | Required | Description                                  |
|------------|--------|----------|----------------------------------------------|
| `password` | string | Yes      | Your current account password (confirmation) |

**Example Request**

```json
{
  "password": "YourPassword123!"
}
```

**Success Response** `200 OK`

```json
{
  "client_id": "aq_xxxxxxxxxxxxxxxx",
  "client_secret": "cs_yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy",
  "message": "Client secret regenerated successfully. Please save it securely, it will not be shown again."
}
```

> **Important:** The new `client_secret` is shown only once in this response. Save it immediately — it cannot be retrieved again (only regenerated). The old secret stops working right away.

**Error Responses**

| Status | Meaning                                 |
|--------|-----------------------------------------|
| `400`  | Missing `password`                      |
| `401`  | Password is incorrect, or token invalid |

---

## Token Lifecycle

```
┌─────────────────────────┐
│  POST /organizations/   │  ← §1: Login once
│       login             │
└────────────┬────────────┘
             │ token (valid 24h)
             ▼
┌─────────────────────────┐
│  GET /organizations/    │  ← §2: Fetch & save client_id
│       profile           │        and client_secret
└────────────┬────────────┘
             │
             ▼
┌─────────────────────────┐
│  Use token in           │
│  Authorization header   │
└────────────┬────────────┘
             │ token expires
             ▼
┌─────────────────────────┐
│  POST /client/          │  ← §3: Use client_id + client_secret
│  generateToken          │        (no user interaction needed)
└────────────┬────────────┘
             │ new token (valid 24h)
             ▼
         (continue)
```

---

## Feed Modes Reference

| Mode         | Description                                                    |
|--------------|----------------------------------------------------------------|
| `schedule`   | Feed dispensed as per a time-based routine schedule            |
| `checktray`  | Feed dispensed based on checktray (plate) feedback             |
| `hydrophone` | Feed dispensed based on hydrophone (underwater sound) feedback |

---

## Quick Code Example (JavaScript / fetch)

```js
const BASE = 'https://api-omarsa.nextvue.io/api';

// Step 1: Login
const loginRes = await fetch(`${BASE}/auth-platform/organizations/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'puna2.omarsa@ax.com', password: 'OmarsaPuna2' })
}).then(r => r.json());
const token = loginRes.token;

// Step 2: Get profile — save client_id & client_secret for token renewal
const profile = await fetch(`${BASE}/auth-platform/organizations/profile`, {
  headers: { Authorization: `Bearer ${token}` }
}).then(r => r.json());
const { client_id, client_secret } = profile.client;

// Step 3 (on expiry): Re-generate token using client credentials
const { token: newToken } = await fetch(`${BASE}/auth-platform/client/generateToken`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_id, client_secret })
}).then(r => r.json());

// Step 4: Get farms your client has access to
const { farms } = await fetch(`${BASE}/auth-platform/client/farms`, {
  headers: { Authorization: `Bearer ${token}` }
}).then(r => r.json());
const farmId = farms[0]?.farmId; // required on all farm-scoped endpoints below

// Step 5: Get devices (requires farmId)
const devices = await fetch(`${BASE}/devices/?farmId=${farmId}`, {
  headers: { Authorization: `Bearer ${token}` }
}).then(r => r.json());

// Step 6: Get feed data (requires farmId)
const feedData = await fetch(
  `${BASE}/feeder-sensor/getDispensedFeedGrouped?start=2025-05-01T00:00:00&end=2025-05-07T23:59:59&farmId=${farmId}`,
  { headers: { Authorization: `Bearer ${token}` } }
).then(r => r.json());

// Step 7: Get alarms list (requires farmId)
const alarms = await fetch(
  `${BASE}/alarms/list?start=2025-05-01T00:00:00&end=2025-05-07T23:59:59&farmId=${farmId}`,
  { headers: { Authorization: `Bearer ${token}` } }
).then(r => r.json());

// Step 8: Get water pumps (requires farmId)
const waterPumps = await fetch(`${BASE}/water-pumps/?farmId=${farmId}`, {
  headers: { Authorization: `Bearer ${token}` }
}).then(r => r.json());

// Step 9: Get water pump run sessions (requires farmId)
const pumpSessions = await fetch(
  `${BASE}/water-pumps/run-sessions?start=2025-05-01&end=2025-05-07&farmId=${farmId}`,
  { headers: { Authorization: `Bearer ${token}` } }
).then(r => r.json());

// Step 10: Get water pump readings (requires farmId)
const pumpReadings = await fetch(
  `${BASE}/water-pumps/readings?start=2025-05-01T00:00:00&end=2025-05-07T23:59:59&farmId=${farmId}`,
  { headers: { Authorization: `Bearer ${token}` } }
).then(r => r.json());
```

---

*For access credentials or support, contact the NextVue team.*
