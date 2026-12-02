# Feeder Stats API

Pond feed-day statistics for one pond and one date. All endpoints are `GET`, mounted at `/api/feeder/stats`.

| # | Endpoint | Returns |
|---|---|---|
| 1 | [`pond-day-summary`](#1-pond-day-summary) | Dispensed vs plan, feed by mode, vs yesterday, variance, mode shifts, edits |
| 2 | [`pond-day-hourly`](#2-pond-day-hourly) | Hourly feed, pond → zone → feeder, by mode |
| 3 | [`pond-day-modewise-feed`](#3-pond-day-modewise-feed) | Dispensed vs target per zone and feeder, slot by slot |
| 4 | [`pond-day-routine-logs`](#4-pond-day-routine-logs) | Routine edits logged for the pond and date |

## Common

**Base URL** — `{{URL}}` is the server, e.g. `https://api-omarsa.nextvue.io` or `http://localhost:3000`.

**Query parameters**

| Param | Required | Format | Notes |
|---|---|---|---|
| `pondId` | Yes | string | |
| `date` | Endpoints 1–3: no<br>Endpoint 4: yes | `YYYY-MM-DD` | Defaults to the farm's current feed day |

**Feed day** — a feed day runs from `date` at the farm's reset time to the next day at the reset time, in the farm's timezone. For example, Omarsa Puna 2 resets at 08:00, so `date=2026-11-11` covers 2026-11-11 08:00 → 2026-11-12 08:00 (America/Guayaquil). Before the reset time, the current feed day is still yesterday's date.

**Units** — feed is in kg. Timestamps are ISO 8601 UTC unless a field says `local`.

**Errors**

| Status | When | Body |
|---|---|---|
| 400 | `pondId` missing | `{ "status": "error", "message": "pondId is required" }` |
| 400 | `date` not `YYYY-MM-DD` | `{ "status": "error", "message": "date must be YYYY-MM-DD" }` |
| 400 | `date` after the farm's current feed day (summary only) | `{ "status": "error", "message": "Date cannot be after the farm's current feed day (2026-11-11)" }` |
| 404 | Pond has no feeders in the graph (hourly) | `{ "status": "error", "message": "No feeders found for pond <pondId>" }` |
| 404 | Pond has no zones in the graph (modewise-feed) | `{ "status": "error", "message": "No zones found for pond <pondId>" }` |
| 500 | Unexpected error | `{ "status": "error", "message": "Internal server error" }` |

`pond-day-routine-logs` returns errors in the format of the existing routine-logs API: `{ "success": false, "message": "..." }`.

The examples below are for pond **PD228** (`fxxCsEgSzoNU8q81CxsXV`, Omarsa Puna 2) on **2026-11-11**. That day the pond fed in hydrophone mode until 16:46, when the hydrophone routine was deleted and a schedule routine was created.

---

## 1. pond-day-summary

```
GET {{URL}}/api/feeder/stats/pond-day-summary?pondId=fxxCsEgSzoNU8q81CxsXV&date=2026-11-11
```

The pond's header figures for one feed day.

**Where the numbers come from**

- `dispensed`, `byMode`, `vsYesterday`, `variance` — the same calculation as `GET /api/feeder/getTotalFeedDispensedByMode`. Past days use the slot dispensed feed (S frames); the current feed day also counts slots that are still running, from live packets.
  - `dispensed.total` = `totalFeedDispensed` (an adjusted feed entered for the day replaces it)
  - `dispensed.planned` = `maxFeed`
  - `byMode` = `feedByModes`, so only the modes the pond had that day
- `modeShifts`, `edits` — routine logs (`live_feed.routine_logs`) for the pond's routine date.

**Response**

```json
{
  "status": "success",
  "dispensed": {
    "total": 764.29,
    "planned": 806,
    "percentOfPlan": 94.83,
    "underPlan": 41.71
  },
  "byMode": [
    { "mode": "schedule", "dispensedFeed": 412.3, "percent": 53.95 },
    { "mode": "hydrophone", "dispensedFeed": 351.99, "percent": 46.05 }
  ],
  "vsYesterday": {
    "yesterdayDate": "2026-11-10",
    "yesterdayFeed": 727.59,
    "todayFeed": 764.29,
    "change": 36.7,
    "changePercent": 5.04
  },
  "variance": {
    "feed": -41.71,
    "percent": -5.17
  },
  "modeShifts": {
    "count": 1,
    "shifts": [
      {
        "action": "ROUTINE_CREATION",
        "level": "POND",
        "zoneId": null,
        "zoneName": null,
        "fromMode": "hydrophone",
        "toMode": "schedule",
        "userName": "Pablo computadora",
        "at": "2026-11-11T21:49:10.532Z",
        "localTime": "16:49"
      }
    ]
  },
  "edits": {
    "count": 6,
    "userCount": 1,
    "users": ["Pablo computadora"],
    "byCategory": {
      "modeSwitch": 0,
      "slotEdit": 3,
      "controlEdit": 0,
      "templateChange": 0,
      "planCreated": 2,
      "delete": 1
    }
  }
}
```

**Fields**

| Field | Meaning |
|---|---|
| `dispensed.total` | Feed dispensed in the feed day |
| `dispensed.planned` | Planned (max) feed for the day |
| `dispensed.percentOfPlan` | `total / planned × 100`; `null` when there is no plan |
| `dispensed.underPlan` | `planned − total`, or 0 when over plan |
| `byMode[].percent` | The mode's share of `dispensed.total` |
| `vsYesterday.change` / `changePercent` | Today minus yesterday, in kg and % of yesterday |
| `variance.feed` / `percent` | `total − planned`, in kg and % of plan (negative = under plan) |
| `modeShifts.shifts[]` | Each mode change. A shift is a `MODE_SWITCH` log, or any routine log whose mode differs from the routine before it for that pond / zone. Switches are often made by creating a routine in the new mode, which only logs `ROUTINE_CREATION` (as above). Deletes don't change the mode. |
| `modeShifts.shifts[].localTime` | When the change was logged, farm-local `HH:mm` |
| `edits.byCategory` | Routine logs counted by category (table below) |

| Category | Routine log actions |
|---|---|
| `modeSwitch` | `MODE_SWITCH`, `ZONE_SPLIT` |
| `slotEdit` | `SCHEDULE_SLOTS_UPDATED` |
| `controlEdit` | `ROUTINE_UPDATED` |
| `templateChange` | `ROUTINE_TEMPLATE_UPDATED` |
| `planCreated` | `ROUTINE_CREATION` |
| `delete` | `ROUTINE_DELETED` |

On the current feed day the variance compares feed so far with the whole day's plan, so it reads as under plan until the day's slots are done.

---

## 2. pond-day-hourly

```
GET {{URL}}/api/feeder/stats/pond-day-hourly?pondId=fxxCsEgSzoNU8q81CxsXV&date=2026-11-11
```

Hourly dispensed feed for one **calendar day** (local 00:00–23:59), from the feeders' hourly (H) frames in `iot.feeder_hourly_mode_feed`. Each hour is broken down pond → zone → feeder, with feed by mode at every level.

- The day is cut in the timezone from the `tz` request header if sent, else the farm's timezone.
- Each bucket keeps the same fields as `GET /api/feeder-hourly-dispensed-feed/pond`, plus `zones`.
- Only hours with feed are returned, and only the zones / feeders that dispensed in that hour.
- Feeders directly under the pond (not in a zone) are listed under `zoneId: null`.

**Response** (14 buckets, 10:00–23:00 local; one bucket shown — 16:00, the hour the pond switched from hydrophone to schedule)

```json
{
  "pondId": "fxxCsEgSzoNU8q81CxsXV",
  "startDate": "2026-11-11T05:00:00.000Z",
  "endDate": "2026-11-12T04:59:59.999Z",
  "buckets": [
    {
      "bucket": "2026-11-11T21:00:00.000Z",
      "pondDispensedFeed": 63.13,
      "modes": [
        { "operationMode": "hydrophone", "totalEsf": 43.26 },
        { "operationMode": "schedule", "totalEsf": 19.87 }
      ],
      "zones": [
        {
          "zoneId": "flNff5Y4JXZnjvp3Cm9E0",
          "zoneName": "Zone1",
          "dispensedFeed": 27.33,
          "modes": [
            { "operationMode": "hydrophone", "totalEsf": 17.4 },
            { "operationMode": "schedule", "totalEsf": 9.93 }
          ],
          "feeders": [
            {
              "feederLocationId": "__lOHEm_VWAKfHAgryLlU",
              "feederLocationName": "T1",
              "dispensedFeed": 9.19,
              "modes": [
                { "operationMode": "hydrophone", "totalEsf": 5.88 },
                { "operationMode": "schedule", "totalEsf": 3.31 }
              ]
            },
            {
              "feederLocationId": "edx3M9prbj080btg3-SjV",
              "feederLocationName": "T2M",
              "dispensedFeed": 9.07,
              "modes": [
                { "operationMode": "hydrophone", "totalEsf": 5.76 },
                { "operationMode": "schedule", "totalEsf": 3.31 }
              ]
            },
            {
              "feederLocationId": "6G2nx2XNEv8IhqhHIVp1T",
              "feederLocationName": "T3",
              "dispensedFeed": 9.07,
              "modes": [
                { "operationMode": "hydrophone", "totalEsf": 5.76 },
                { "operationMode": "schedule", "totalEsf": 3.31 }
              ]
            }
          ]
        },
        {
          "zoneId": "nNxycwFZkxvASVj9ifii0",
          "zoneName": "Zone2",
          "dispensedFeed": 35.8,
          "modes": [
            { "operationMode": "hydrophone", "totalEsf": 25.87 },
            { "operationMode": "schedule", "totalEsf": 9.93 }
          ],
          "feeders": [
            {
              "feederLocationId": "9tRyRVxj8CciCbNsQ45wd",
              "feederLocationName": "T4",
              "dispensedFeed": 12.01,
              "modes": [
                { "operationMode": "hydrophone", "totalEsf": 8.7 },
                { "operationMode": "schedule", "totalEsf": 3.31 }
              ]
            },
            {
              "feederLocationId": "KlLJ61au6iY6ItMsWZRXV",
              "feederLocationName": "T5M",
              "dispensedFeed": 11.78,
              "modes": [
                { "operationMode": "hydrophone", "totalEsf": 8.47 },
                { "operationMode": "schedule", "totalEsf": 3.31 }
              ]
            },
            {
              "feederLocationId": "Ep8YKvQoyGCeXkqP4iKRQ",
              "feederLocationName": "T6",
              "dispensedFeed": 12.01,
              "modes": [
                { "operationMode": "hydrophone", "totalEsf": 8.7 },
                { "operationMode": "schedule", "totalEsf": 3.31 }
              ]
            }
          ]
        }
      ]
    }
  ]
}
```

All 14 hours for this pond (kg, local time):

| Hour | Pond | Modes | Zone1 | Zone2 |
|---|---|---|---|---|
| 10:00 | 44.70 | hydrophone | 27.42 | 17.28 |
| 11:00 | 40.67 | hydrophone | 22.06 | 18.61 |
| 12:00 | 45.56 | hydrophone | 19.41 | 26.15 |
| 13:00 | 57.92 | hydrophone | 26.78 | 31.13 |
| 14:00 | 59.44 | hydrophone | 27.25 | 32.19 |
| 15:00 | 60.45 | hydrophone | 27.77 | 32.70 |
| 16:00 | 63.13 | hydrophone 43.26, schedule 19.87 | 27.33 | 35.80 |
| 17:00 | 68.95 | schedule | 34.47 | 34.47 |
| 18:00 | 70.85 | schedule | 34.57 | 36.30 |
| 19:00 | 63.94 | schedule | 32.84 | 31.11 |
| 20:00 | 56.85 | schedule | 28.44 | 28.44 |
| 21:00 | 48.73 | schedule | 24.36 | 24.36 |
| 22:00 | 43.69 | schedule | 22.38 | 21.31 |
| 23:00 | 39.43 | schedule | 19.17 | 20.24 |

**Fields**

| Field | Meaning |
|---|---|
| `startDate` / `endDate` | The calendar day queried, in UTC |
| `buckets[].bucket` | Start of the hour, UTC |
| `buckets[].pondDispensedFeed` | Pond feed in the hour |
| `modes[].totalEsf` | Feed in that operation mode (at pond, zone or feeder level) |
| `zones[].dispensedFeed` / `feeders[].dispensedFeed` | Zone / feeder feed in the hour |

Firmware 29 and 41 feeders send no hourly frames, so they don't appear here.

---

## 3. pond-day-modewise-feed

```
GET {{URL}}/api/feeder/stats/pond-day-modewise-feed?pondId=fxxCsEgSzoNU8q81CxsXV&date=2026-11-11
```

One pond and feed day of `GET /api/feeder/getModewiseFeedByZones/v2`, built by the same code, with each zone's feeders added.

- All feed comes from `iot.feeder_readings_timewise_agg_sync` (slot / S-frame feed) for the feed day; each slot's target comes from `live_feed.daily_routine_feeder_slots`.
- `totalFeedDispensed` / `totalTargetDispensedFeed` — the sum of the slot values, each rounded to 2 decimals first (as in `getModewiseFeedByZones/v2`). Because of that rounding, a zone's feeders can add up to 0.01–0.02 kg less or more than the zone.
- `feedByModes` — one entry per routine slot. At zone level, the slot times are the primary feeder's (else another feeder's in the slot). Feeder-level figures use the same calculation, per feeder. Entries with `dispensedFeed` 0 (slots that didn't feed) are left out at both levels; `totalTargetDispensedFeed` still includes their targets, as in v2.
- As in `getModewiseFeedByZones/v2`, only zones with feed rows are returned, and feeders directly under the pond (not in a zone) are left out. Each returned zone lists all its feeders; a feeder with no feed shows zeros.

**Response** (Zone1 shown with one feeder; Zone2 has the same shape)

```json
{
  "pondId": "fxxCsEgSzoNU8q81CxsXV",
  "pondName": "PD228",
  "date": "2026-11-11",
  "totalFeedDispensed": 764.3,
  "totalTargetDispensedFeed": 1304.4,
  "zones": [
    {
      "zoneId": "flNff5Y4JXZnjvp3Cm9E0",
      "zoneName": "Zone1",
      "totalFeedDispensed": 374.23,
      "totalTargetDispensedFeed": 652.2,
      "feedByModes": [
        { "mode": "hydrophone", "slotId": 79657, "startTime": "2026-11-11T15:06:53.000Z", "endTime": "2026-11-11T21:45:11.000Z", "dispensedFeed": 168.08, "targetDispensedFeed": 400 },
        { "mode": "schedule", "slotId": 80316, "startTime": "2026-11-11T21:49:46.000Z", "endTime": "2026-11-11T22:54:33.000Z", "dispensedFeed": 44.41, "targetDispensedFeed": 80.09 },
        { "mode": "schedule", "slotId": 80317, "startTime": "2026-11-11T23:01:41.000Z", "endTime": "2026-11-12T00:57:28.000Z", "dispensedFeed": 67.39, "targetDispensedFeed": 67.86 },
        { "mode": "schedule", "slotId": 80318, "startTime": "2026-11-12T01:00:29.000Z", "endTime": "2026-11-12T02:56:21.000Z", "dispensedFeed": 52.79, "targetDispensedFeed": 52.78 },
        { "mode": "schedule", "slotId": 80319, "startTime": "2026-11-12T03:00:25.000Z", "endTime": "2026-11-12T04:53:40.000Z", "dispensedFeed": 41.56, "targetDispensedFeed": 51.47 }
      ],
      "feeders": [
        {
          "feederLocationId": "__lOHEm_VWAKfHAgryLlU",
          "feederLocationName": "T1",
          "isPrimary": false,
          "totalFeedDispensed": 123.11,
          "totalTargetDispensedFeed": 217.4,
          "feedByModes": [
            { "mode": "hydrophone", "slotId": 79657, "startTime": "2026-11-11T15:06:54.000Z", "endTime": "2026-11-11T21:45:22.000Z", "dispensedFeed": 54.4, "targetDispensedFeed": 133.33 },
            { "mode": "schedule", "slotId": 80316, "startTime": "2026-11-11T21:49:47.000Z", "endTime": "2026-11-11T22:54:46.000Z", "dispensedFeed": 14.8, "targetDispensedFeed": 26.7 },
            { "mode": "schedule", "slotId": 80317, "startTime": "2026-11-11T23:01:57.000Z", "endTime": "2026-11-12T00:58:05.000Z", "dispensedFeed": 22.46, "targetDispensedFeed": 22.62 },
            { "mode": "schedule", "slotId": 80318, "startTime": "2026-11-12T01:00:30.000Z", "endTime": "2026-11-12T02:56:50.000Z", "dispensedFeed": 17.6, "targetDispensedFeed": 17.59 },
            { "mode": "schedule", "slotId": 80319, "startTime": "2026-11-12T03:00:25.000Z", "endTime": "2026-11-12T04:53:48.000Z", "dispensedFeed": 13.85, "targetDispensedFeed": 17.16 }
          ]
        }
      ]
    }
  ]
}
```

All zones and feeders for this pond:

| Zone | Dispensed / target | Feeder | Primary | Dispensed / target |
|---|---|---|---|---|
| Zone1 | 374.23 / 652.2 | T1 | | 123.11 / 217.4 |
| | | T2M | ✓ | 126.63 / 217.4 |
| | | T3 | | 124.47 / 217.4 |
| Zone2 | 390.07 / 652.2 | T4 | | 128.61 / 217.4 |
| | | T5M | ✓ | 130.00 / 217.4 |
| | | T6 | | 131.44 / 217.4 |

**Fields**

| Field | Meaning |
|---|---|
| `totalFeedDispensed` | Slot (S-frame) feed in the feed day (pond, zone or feeder), summed from the rounded slot values |
| `totalTargetDispensedFeed` | Sum of `feedByModes[].targetDispensedFeed` |
| `feedByModes[].slotId` | Routine slot id (`daily_routine_slots.id`); `null` for rows with no slot |
| `feedByModes[].startTime` / `endTime` | When the slot actually fed; `null` for a planned slot with no S frame |
| `feedByModes[].dispensedFeed` / `targetDispensedFeed` | Slot feed and slot target |
| `feeders[].isPrimary` | The zone's primary feeder (`feederRole = 'primary'`) |

---

## 4. pond-day-routine-logs

```
GET {{URL}}/api/feeder/stats/pond-day-routine-logs?pondId=fxxCsEgSzoNU8q81CxsXV&date=2026-11-11
```

Every routine log for the pond on that routine date, all zones, oldest first. Same response as `GET /api/live_feed/v2/routineTemplateDaily/getRoutineLogs` without `zoneId`. Both `pondId` and `date` are required.

**Response** (first of 6 logs shown; `data.controls` shortened)

```json
{
  "success": true,
  "data": [
    {
      "id": 47169,
      "pondId": "fxxCsEgSzoNU8q81CxsXV",
      "zoneId": null,
      "mode": "hydrophone",
      "level": "POND",
      "action": "ROUTINE_CREATION",
      "userId": "BiGspqw5Pml7B0HI1etVG",
      "userName": "Pablo computadora",
      "date": "2026-11-11",
      "data": {
        "id": 17841,
        "esf": 952,
        "mode": "hydrophone",
        "level": "POND",
        "slots": [
          {
            "esf": 952,
            "date": "2026-11-11",
            "slotId": 79657,
            "endTime": 0,
            "feedRate": 10.35,
            "isActive": true,
            "feedRatio": null,
            "startTime": 600,
            "totalFeed": 800,
            "feedInterval": 300
          }
        ],
        "farmId": "G0GPpMJoRjk5qPmp2rrlE",
        "modeId": 1,
        "pondId": "fxxCsEgSzoNU8q81CxsXV",
        "zoneId": null,
        "isFixed": true,
        "controls": { "...": "..." },
        "feedRate": 10.35,
        "feedType": "Haid #5",
        "isActive": true,
        "pondName": "PD228",
        "tenantId": "ax",
        "zoneName": null,
        "createdAt": "2026-11-11T12:47:31.693Z",
        "resetTime": 480,
        "updatedAt": "2026-11-11T12:47:31.693Z",
        "feedTypeId": 5,
        "routineDate": "2026-11-11",
        "feedInterval": 300,
        "feedTemplateId": 718,
        "feedTemplateName": "Nivel 2.5 V 1_F v2_F",
        "routineTemplateId": 12506,
        "todayDispensedFeed": 800
      },
      "createdAt": "2026-11-11T12:47:31.851Z"
    }
  ]
}
```

All 6 logs for this pond and date:

| id | createdAt (UTC) | Local | action | mode | userName |
|---|---|---|---|---|---|
| 47169 | 2026-11-11 12:47 | 07:47 | `ROUTINE_CREATION` | hydrophone | Pablo computadora |
| 47404 | 2026-11-11 21:46 | 16:46 | `ROUTINE_DELETED` | hydrophone | Pablo computadora |
| 47407 | 2026-11-11 21:49 | 16:49 | `ROUTINE_CREATION` | schedule | Pablo computadora |
| 47421 | 2026-11-11 22:14 | 17:14 | `SCHEDULE_SLOTS_UPDATED` | schedule | Pablo computadora |
| 47422 | 2026-11-11 22:14 | 17:14 | `SCHEDULE_SLOTS_UPDATED` | schedule | Pablo computadora |
| 47570 | 2026-11-12 04:41 | 23:41 | `SCHEDULE_SLOTS_UPDATED` | schedule | Pablo computadora |

**Fields**

| Field | Meaning |
|---|---|
| `date` | The routine date the log belongs to (not when it was made) |
| `level` | `POND` or `ZONE` |
| `zoneId` | Set for zone-level routines; `null` for pond-level |
| `data` | Full snapshot of the routine after the action, including its `slots` (`startTime` / `endTime` are minutes of the day; `totalFeed` is the slot's feed) |
| `createdAt` | When the action was made |

---

## Notes

**Dispensed totals can differ between endpoints.** `pond-day-summary` and `pond-day-modewise-feed` use slot (S-frame) totals; `pond-day-hourly` uses hourly (H-frame) totals. They usually agree (764.29 / 764.3 kg for PD228 above), but can differ when hourly frames are missing — e.g. PD220 on 2026-11-08: 670.03 kg in summary and 670.04 kg in modewise-feed vs 645.86 kg hourly.

**Plan vs target differ.** `pond-day-summary` `planned` is the pond's `maxFeed`; `pond-day-modewise-feed` `totalTargetDispensedFeed` is the sum of slot targets. For PD228: 806 vs 1304.4 kg.

**Hourly uses the calendar day**, summary and modewise-feed use the feed day. They match only when the pond doesn't feed between midnight and the farm's reset time.
