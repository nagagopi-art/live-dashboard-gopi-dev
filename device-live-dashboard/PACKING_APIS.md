# Packing Related APIs

This document provides comprehensive documentation for all packing-related APIs in the AquaEx Device Live Dashboard.

## Base URL
All APIs are prefixed with `/api/processingplant`

## Packing Device Configuration

### GET /getPackingConfig
Get packing device configuration for weighing scales.

**Request:**
- Method: GET
- Headers: None
- Query Parameters: None

**Response:**
```json
{
  "version": "hash_string",
  "config": {
    "netWeight": 16000,
    "tolerance": 200,
    "deviceType": "packingWeighingScale"
  }
}
```

**Notes:**
- For `packingStyle = "Chilled"`: netWeight = 16000, tolerance = 200
- For `packingStyle = "Frozen"`: netWeight = 2500, tolerance = 20

## Packing Weight Readings

### POST /createPackingReading
Create a new packing weight reading and broadcast it via socket.

**Request:**
- Method: POST
- Headers: Content-Type: application/json
- Body:
```json
{
  "deviceId": "string",
  "locationId": "string",
  "locationName": "string",
  "sessionId": "integer",
  "clientId": "string",
  "packingSectionId": "string",
  "packingStyle": "chilled|frozen",
  "netWeight": 16000,
  "tolerance": 200,
  "epoch": 1640995200,
  "weight": 15950.5,
  "fault": 0
}
```

**Response:**
```json
{
  "message": "Packing weight reading created successfully",
  "data": {
    "id": 123,
    "deviceId": "WEIGH_SCALE_001",
    "locationId": "PACKING_AREA_1",
    "locationName": "Main Packing Area",
    "sessionId": 456,
    "clientId": "CLIENT_001",
    "packingSectionId": "SECTION_A",
    "packingStyle": "chilled",
    "netWeight": 16000,
    "tolerance": 200,
    "epoch": 1640995200,
    "epochDate": "2022-01-01T00:00:00.000Z",
    "weight": 15950.5,
    "fault": 0,
    "createdAt": "2022-01-01T00:00:00.000Z"
  }
}
```

**Broadcast Event:**
- Channel: `processingPlant`
- Event: `packingWeighingScaleReadings`
- Data: Same as response data above

## Packing Sessions

### POST /packing
Create or update a packing session.

**Request:**
- Method: POST
- Headers: Content-Type: application/json
- Body (for creation):
```json
{
  "harvestPlanningId": 123,
  "packingType": "chilled",
  "kgs": "25kg",
  "gradeId": 1,
  "packingArea": "Main Packing Area",
  "quality": "A",
  "status": "Created"
}
```

**Body (for update - include id):**
```json
{
  "id": 456,
  "status": "Inprogress",
  "packingArea": "Updated Packing Area"
}
```

**Response (Success):**
```json
{
  "message": "Packing session created successfully",
  "data": {
    "id": 456,
    "harvestPlanningId": 123,
    "packingType": "chilled",
    "kgs": "25kg",
    "gradeId": 1,
    "packingArea": "Main Packing Area",
    "quality": "A",
    "status": "Created",
    "createdAt": "2022-01-01T00:00:00.000Z",
    "updatedAt": "2022-01-01T00:00:00.000Z"
  }
}
```

**Error Response:**
```json
{
  "error": "Missing required field: harvest_planning_id"
}
```

**Validation Rules:**
- Required fields for creation: `harvest_planning_id`, `packing_type`, `kgs`
- Allowed `packing_type` values: `["frozen", "chilled"]`
- Allowed `status` values: `["Created", "Started", "Inprogress", "Paused", "Closed"]`
- Cannot create session if harvest planning is marked as `is_packing_completed = true`

### GET /packing/sessions
Get packing sessions by type, optionally filtered by harvest planning ID.

**Request:**
- Method: GET
- Headers: None
- Query Parameters:
  - `packing_type` (required): "chilled" or "frozen"
  - `harvest_planning_id` (optional): integer

**Response:**
```json
[
  {
    "id": 456,
    "harvestPlanningId": 123,
    "packingType": "chilled",
    "kgs": "25kg",
    "gradeId": 1,
    "grade": "Grade A",
    "packingArea": "Main Packing Area",
    "quality": "A",
    "status": "Inprogress",
    "createdAt": "2022-01-01T00:00:00.000Z",
    "updatedAt": "2022-01-01T00:00:00.000Z",
    "lotId": "LOT_20220101",
    "pondName": "Pond Alpha",
    "totalWeight": 15950.5,
    "boxes": 25
  }
]
```

**Notes:**
- `totalWeight`: Sum of all weights from packing_readings for this session
- `boxes`: Count of packing_readings for this session

## Packing Weights (Readings)

### GET /packing/sessions/:sessionId/readings
Get all packing readings for a specific session by session ID.

**Request:**
- Method: GET
- Headers: None
- URL Parameters:
  - `sessionId` (required): integer - The session ID to get readings for

**Response:**
```json
[
  {
    "id": 123,
    "sessionId": 456,
    "timeRecorded": 1640995200,
    "device": "WEIGH_SCALE_001",
    "netWeight": 15950.5,
    "createdAt": "2022-01-01T00:00:00.000Z",
    "packingType": "chilled",
    "lotId": "LOT_20220101",
    "pondName": "Pond Alpha"
  }
]
```

**Error Responses:**
```json
{
  "error": "Missing required parameter: sessionId"
}
```
```json
{
  "error": "Invalid sessionId: must be a number"
}
```

**Notes:**
- Returns an empty array if no readings exist for the session
- Includes session metadata (packing type, lot info) for each reading

## Packing Session Summary

### GET /packing/summary
Get detailed summary of packing sessions for lots.

**Request:**
- Method: GET
- Headers: None
- Query Parameters:
  - `harvest_planning_id` (optional): integer
  - `packing_type` (optional): "chilled" or "frozen"

**Response (Single Lot):**
```json
{
  "harvestPlanningId": 123,
  "gradeWise": [
    {
      "packingType": "chilled",
      "grade": "Grade A",
      "totalKgs": "25kg",
      "weightEntries": 25,
      "totalNetWeight": 397500.0
    }
  ],
  "chilledTotal": {
    "totalWeight": 397500.0,
    "totalEntries": 25
  },
  "frozenTotal": {
    "totalWeight": 0,
    "totalEntries": 0
  },
  "gradeTotals": [
    {
      "grade": "Grade A",
      "totalWeight": 397500.0,
      "totalEntries": 25
    }
  ],
  "grandTotal": {
    "totalWeight": 397500.0,
    "totalEntries": 25
  }
}
```

**Response (Multiple Lots):**
```json
[
  {
    "harvestPlanningId": 123,
    "lotId": "LOT_20220101",
    "pondName": "Pond Alpha",
    "gradeWise": [...],
    "chilledTotal": {...},
    "frozenTotal": {...},
    "gradeTotals": [...],
    "grandTotal": {...}
  }
]
```

## Packing Weight Summary by Lot

### GET /packing/weightsummary
Get weight summary for all lots with packing data.

**Request:**
- Method: GET
- Headers: None
- Query Parameters: None

**Response:**
```json
[
  {
    "harvestPlanningId": 123,
    "lotId": "LOT_20220101",
    "pondName": "Pond Alpha",
    "isPackingCompleted": false,
    "packSize": "25kg",
    "harvestDate": "2022-01-01",
    "harvestTime": "08:00:00",
    "chilledEntries": 25,
    "chilledWeight": 397500.0,
    "frozenEntries": 0,
    "frozenWeight": 0,
    "totalWeight": 397500.0
  }
]
```

## Error Responses

All APIs return errors in the following format:

```json
{
  "error": "Error message description"
}
```

**Common HTTP Status Codes:**
- `200`: Success
- `400`: Bad Request (validation errors)
- `500`: Internal Server Error

## Data Types and Constraints

### Packing Types
- `chilled`: For chilled packing operations
- `frozen`: For frozen packing operations

### Status Values
- `Created`: Session created but not started
- `Started`: Session has begun
- `Inprogress`: Session is actively running
- `Paused`: Session is temporarily paused
- `Closed`: Session is completed

### Validation Rules
- All numeric fields must be valid numbers
- String fields are trimmed automatically
- Epoch timestamps are converted to ISO date strings
- Foreign key constraints are enforced at database level
- Sessions cannot be created for completed harvest plans

## Database Tables

### packing_sessions
- Stores packing session metadata
- Links to harvest_planning and grades tables

### packing_readings
- Stores individual weight measurements
- Links to packing_sessions table
- Contains device and location information

## Socket Events

### packingWeighingScaleReadings
- Emitted on `processingPlant` channel
- Contains complete reading data
- Used for real-time dashboard updates
