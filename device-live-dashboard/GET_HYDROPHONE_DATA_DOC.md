# API Endpoint Documentation: /getHydrophoneData

## Get Hydrophone Data

Retrieve aggregated hydrophone sensor data with time-bucketing and statistical calculations.

### Endpoint
```
GET /api/hydrophone-sensor/getHydrophoneData
```

### Authentication
**Required:** JWT token in Authorization header (must be generated from `/client/generateToken`)
```
Authorization: Bearer <jwt_token>
```

### Query Parameters
All parameters are required:

- `deviceid` (string) - Device identifier for the hydrophone sensor
- `startepoch` (integer) - Start timestamp in Unix epoch format
- `endepoch` (integer) - End timestamp in Unix epoch format
- `frequency` (string) - Frequency band for the readings
- `points` (integer, optional) - Number of data points to return (default: 100)
- `algo` (string, optional) - Algorithm type (default: "FMC")

### Example Request
```bash
curl -X GET "http://localhost:3000/api/hydrophone-sensor/getHydrophoneData?deviceid=DEVICE_123&startepoch=1734567890&endepoch=1734654290&frequency=25kHz&points=50&algo=FMC" \
  -H "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
```

### Success Response (200)
Returns an array of time-bucketed hydrophone data points:

```json
[
  {
    "bucket": "2024-12-19 10:00:00+00",
    "avg": 15.25,
    "min": 12.5,
    "max": 18.8,
    "stddev": 2.34,
    "variance": 5.48
  },
  {
    "bucket": "2024-12-19 10:15:00+00",
    "avg": 14.87,
    "min": 11.2,
    "max": 17.9,
    "stddev": 2.12,
    "variance": 4.49
  }
]
```

### Response Fields
- `bucket` (string) - Time bucket timestamp
- `avg` (number) - Average reading value (rounded to 2 decimal places)
- `min` (number) - Minimum reading value
- `max` (number) - Maximum reading value
- `stddev` (number) - Standard deviation (rounded to 2 decimal places, null if insufficient data)
- `variance` (number) - Variance (rounded to 3 decimal places, null if insufficient data)

### Error Responses
- `400` - Missing required fields
- `401` - Missing or invalid JWT token
- `400` - Error while getting data (database or processing error)
