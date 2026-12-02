# Screen Usage Analytics — Dashboard API

This guide covers the read APIs for building the usage analytics dashboard: which modules and screens people use, for how long, who uses them, and how they move between screens.

How the app sends sessions and events is covered in [FRONTEND_GUIDE.md](FRONTEND_GUIDE.md). Table definitions are in [migrations/new-db/04_user_analytics.sql](../../migrations/new-db/04_user_analytics.sql).

Base path: `/api/analytics`

| Endpoint | Dashboard use |
|---|---|
| [`GET /sessions`](#1-get-sessions) | Session list, paged |
| [`GET /sessions/:sessionId`](#2-get-sessionssessionid) | One session's timeline (event tree) |
| [`GET /modules`](#3-get-modules) | Module leaderboard |
| [`GET /screens`](#4-get-screens) | Screen and sub-screen breakdown |
| [`GET /users`](#5-get-users) | Per-user activity |
| [`GET /trends`](#6-get-trends) | Active users and time over time |
| [`GET /flows`](#7-get-flows) | Navigation between screens |
| [`GET /actions`](#8-get-actions) | Button clicks, errors and other point events |

---

## 0. Concepts you need for the numbers

- **Session**: one page load (web) or cold start (mobile). A session is closed only when the same tab starts the next session. A session that never gets a next one (tab closed, crash) stays open, and its end is taken as its last event time.
- **Events form a tree.** A *root* event is a module + screen the user opened (`Pond Dashboard` › `Live`). Anything opened inside it is a sub-event, to any depth.
- **`depth`**: `0` = root (module level), `1` = a screen inside it, and so on.
- **`path`**: `[module, screen, sub-screen, ...]`. `pathLabel` is the same joined with ` > `.
- **Screen events** have a start and an end. **Action / error / custom events** are points in time and count as 0 seconds.
- **Time on a screen** = end − start. A sub-screen's end is clipped to its parent's end.
- **All durations are in seconds** (`totalSec`, `selfSec`, `avgSec`, `activeSec`, `durationSec`), rounded to whole seconds.
- **Timestamps** are ISO 8601 in UTC, except `bucket` in `/trends`, which is local wall-clock time in `tz`.

---

## Common query parameters

All report endpoints (everything except `/sessions/:sessionId`) accept:

| Param | Format | Default | Notes |
|---|---|---|---|
| `from` | `YYYY-MM-DD` | 6 days before today (in `tz`) | Inclusive local date |
| `to` | `YYYY-MM-DD` | today (in `tz`) | Inclusive local date; must be on or after `from` |
| `tz` | IANA timezone | `Asia/Kolkata` | Used for `from` / `to`, `activeDays` and trend buckets |
| `userId` | string | — | Exact match |
| `role` | string | — | Exact match |
| `displayDeviceId` | string | — | Exact match |
| `module` | string | — | Exact match. Not used by `/sessions` |
| `screen` | string | — | Exact match. Used by `/screens` and `/actions` only |

With no `from` / `to`, you get the last 7 days including today.

**How filters select data.** For the reports (`/modules`, `/screens`, `/users`, `/trends`, `/flows`, `/actions`), the date range, user, role, device and module filters pick **root events**. Each root brings its whole subtree with it. So a sub-screen opened just after midnight still counts for the day its module was opened. For `/sessions`, the date range applies to the session's start time.

Every report response echoes the parsed filters back:

```json
"filters": {
  "tz": "America/Guayaquil",
  "from": "2026-11-01",
  "to": "2026-11-07",
  "userId": null,
  "role": null,
  "module": null,
  "screen": null,
  "displayDeviceId": null
}
```

### Errors

| Status | Body | When |
|---|---|---|
| `400` | `{ "error": "from must be YYYY-MM-DD" }` | Bad `from` / `to`, `from` after `to`, bad `tz`, bad `interval`, bad `maxDepth`, bad `sessionId` |
| `404` | `{ "error": "Session not found" }` | `/sessions/:sessionId` only |
| `500` | `{ "error": "Internal server error" }` | Anything else (logged on the server) |

---

## 1. `GET /sessions`

Paged list of sessions, newest first.

**Extra params**

| Param | Default | Notes |
|---|---|---|
| `status` | all | `open` or `closed` |
| `limit` | `100` | 1 – 1000 |
| `offset` | `0` | |

**Example**

```
GET /api/analytics/sessions?from=2026-11-01&to=2026-11-07&tz=America/Guayaquil&status=closed&limit=50
```

**Response**

```json
{
  "total": 312,
  "count": 50,
  "limit": 50,
  "offset": 0,
  "sessions": [
    {
      "sessionId": 1842,
      "displayDeviceId": "dd_9f2c...",
      "deviceType": "web",
      "userId": "u_123",
      "userName": "Ravi",
      "role": "FarmManager",
      "appVersion": "3.4.1",
      "platform": "web",
      "timezone": "America/Guayaquil",
      "startedAt": "2026-11-07T14:02:11.000Z",
      "endedAt": "2026-11-07T14:40:55.000Z",
      "endReason": "refresh",
      "previousSessionId": 1839,
      "eventCount": 37,
      "lastActivityAt": "2026-11-07T14:40:12.000Z",
      "durationSec": 2324
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `total` | Sessions matching the filters, across all pages |
| `endedAt` / `endReason` | `null` while the session is open. `endReason` is `refresh` when the next session start closed it |
| `previousSessionId` | The session this tab had before the refresh. Follow it to chain one tab's sessions |
| `eventCount` | Events in the session, including sub-events |
| `lastActivityAt` | Latest event start or end in the session |
| `durationSec` | `endedAt − startedAt`. For an open session, `lastActivityAt − startedAt` |

---

## 2. `GET /sessions/:sessionId`

One session with all its events as nested trees. Use it for a session timeline or replay view.

Only the path param is used. Filters are ignored.

**Example**

```
GET /api/analytics/sessions/1842
```

**Response**

```json
{
  "session": { "sessionId": 1842, "...": "same fields as /sessions", "durationSec": 2324 },
  "eventCount": 3,
  "events": [
    {
      "eventId": "6f1c2a7e-0b1d-4a55-9c1e-2f7d3b0a9e11",
      "parentEventId": null,
      "type": "screen",
      "module": "Pond Dashboard",
      "screen": "Live",
      "name": null,
      "startTime": "2026-11-07T14:02:15.000Z",
      "endTime": "2026-11-07T14:20:03.000Z",
      "props": { "pondId": "P4009" },
      "receivedAt": "2026-11-07T14:25:00.000Z",
      "children": [
        {
          "eventId": "a3b9...",
          "parentEventId": "6f1c2a7e-0b1d-4a55-9c1e-2f7d3b0a9e11",
          "type": "screen",
          "module": "Pond Dashboard",
          "screen": "Feeder Detail",
          "name": null,
          "startTime": "2026-11-07T14:05:00.000Z",
          "endTime": "2026-11-07T14:09:30.000Z",
          "props": null,
          "receivedAt": "2026-11-07T14:25:00.000Z",
          "children": [
            {
              "eventId": "c71e...",
              "type": "action",
              "name": "export_excel",
              "startTime": "2026-11-07T14:08:10.000Z",
              "endTime": null,
              "children": []
            }
          ]
        }
      ]
    }
  ]
}
```

- `events` holds the root events, oldest first. Children are also oldest first.
- `eventCount` counts every node at every level.
- Times here are stored as sent (clock-corrected), **not** clipped to the parent. Clipping applies only to the report endpoints.
- `module` is `null` on a sub-event that didn't send one. It belongs to its parent's module.

---

## 3. `GET /modules`

One row per module, from root screen events. Use it for the module leaderboard or a pie of time per module.

**Example**

```
GET /api/analytics/modules?from=2026-11-01&to=2026-11-07&role=FarmManager
```

**Response**

```json
{
  "filters": { "...": "..." },
  "count": 2,
  "modules": [
    {
      "module": "Pond Dashboard",
      "opens": 420,
      "users": 18,
      "sessions": 160,
      "totalSec": 98211,
      "avgSec": 234,
      "lastOpenedAt": "2026-11-07T22:10:00.000Z"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `opens` | Times the module was opened (root screen events) |
| `users` / `sessions` | Distinct users / sessions that opened it |
| `totalSec` | Total time in the module, including all its sub-screens |
| `avgSec` | Average time per open |

Sorted by `totalSec`, highest first.

---

## 4. `GET /screens`

One row per screen path, at every depth. Use it for a drill-down table or tree under each module.

**Extra params**

| Param | Notes |
|---|---|
| `screen` | Only rows whose own screen name matches |
| `maxDepth` | Integer ≥ 0. `0` = root screens only, `1` = roots and their direct children, and so on |

**Example**

```
GET /api/analytics/screens?module=Pond%20Dashboard&maxDepth=1
```

**Response**

```json
{
  "filters": { "...": "..." },
  "count": 3,
  "screens": [
    {
      "module": "Pond Dashboard",
      "screen": "Live",
      "depth": 0,
      "path": ["Pond Dashboard", "Live"],
      "pathLabel": "Pond Dashboard > Live",
      "opens": 420,
      "users": 18,
      "sessions": 160,
      "totalSec": 98211,
      "selfSec": 61002,
      "avgSec": 234,
      "lastOpenedAt": "2026-11-07T22:10:00.000Z"
    },
    {
      "module": "Pond Dashboard",
      "screen": "Feeder Detail",
      "depth": 1,
      "path": ["Pond Dashboard", "Live", "Feeder Detail"],
      "pathLabel": "Pond Dashboard > Live > Feeder Detail",
      "opens": 133,
      "users": 11,
      "sessions": 70,
      "totalSec": 30120,
      "selfSec": 30120,
      "avgSec": 226,
      "lastOpenedAt": "2026-11-07T21:40:00.000Z"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `totalSec` | Time on the screen, **including** its sub-screens |
| `selfSec` | Time on the screen **excluding** its sub-screens |
| `avgSec` | Average `totalSec` per open |

Sorted by `path`, so a parent comes right before its children. To build a tree, group rows by `path` prefix.

The same screen name under different parents gives separate rows, because `path` is different.

---

## 5. `GET /users`

One row per user. Use it for a user activity table.

**Example**

```
GET /api/analytics/users?from=2026-11-01&to=2026-11-30&tz=America/Guayaquil
```

**Response**

```json
{
  "filters": { "...": "..." },
  "count": 1,
  "users": [
    {
      "userId": "u_123",
      "userName": "Ravi",
      "role": "FarmManager",
      "sessions": 41,
      "activeDays": 17,
      "moduleOpens": 210,
      "screenOpens": 512,
      "actions": 96,
      "activeSec": 45210,
      "topModule": "Pond Dashboard",
      "lastActiveAt": "2026-11-29T23:01:00.000Z"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `sessions` | Distinct sessions with events in range |
| `activeDays` | Distinct local dates (in `tz`) with any event |
| `moduleOpens` | Root screen events |
| `screenOpens` | Screen events at every depth, roots included |
| `actions` | Non-screen events (action, error, custom) |
| `activeSec` | Time across root screens. Sub-screens are not added again |
| `topModule` | Module where the user spent the most time |

Sorted by `activeSec`, highest first.

---

## 6. `GET /trends`

Time series for charts.

**Extra params**

| Param | Default | Values |
|---|---|---|
| `interval` | `day` | `hour`, `day`, `week`, `month` |

**Example**

```
GET /api/analytics/trends?interval=day&from=2026-11-01&to=2026-11-07&tz=America/Guayaquil
```

**Response**

```json
{
  "filters": { "...": "..." },
  "interval": "day",
  "trends": [
    { "bucket": "2026-11-01T00:00:00", "activeUsers": 9, "sessions": 22, "moduleOpens": 61, "activeSec": 14022 },
    { "bucket": "2026-11-02T00:00:00", "activeUsers": 12, "sessions": 30, "moduleOpens": 80, "activeSec": 18310 }
  ]
}
```

- `bucket` is the start of the bucket in local time in `tz`, **with no offset**. Show it as is; don't parse it as UTC.
- `week` buckets start on Monday.
- Counted from root screen events. A module open belongs to the bucket in which it was opened, even if it lasted past the end of the bucket.
- **Buckets with no activity are missing.** Fill the gaps on the client if the chart needs a continuous axis.

---

## 7. `GET /flows`

Most common moves between screens. Use it for a Sankey chart or a "next screen" table.

**Extra params**

| Param | Default | Notes |
|---|---|---|
| `limit` | `50` | 1 – 500 |

**Example**

```
GET /api/analytics/flows?module=Pond%20Dashboard&limit=20
```

**Response**

```json
{
  "filters": { "...": "..." },
  "flows": [
    {
      "depth": 0,
      "fromPath": "Pond Dashboard > Live",
      "toPath": "Feeding > Schedules",
      "transitions": 88,
      "sessions": 51
    },
    {
      "depth": 1,
      "fromPath": "Pond Dashboard > Live > Feeder Detail",
      "toPath": "Pond Dashboard > Live > Hydrophone",
      "transitions": 40,
      "sessions": 22
    }
  ]
}
```

- A transition is two screens opened one after the other **under the same parent** in the same session. At `depth` 0 that is module to module; below that it is sibling to sibling.
- Moving from a parent into its child is **not** a transition. Use `/screens` for that.
- Reopening the same path is not counted.
- Sorted by `transitions`, highest first.

---

## 8. `GET /actions`

Point events (action, error, custom), grouped by the screen they happened on.

**Extra params**

| Param | Default | Notes |
|---|---|---|
| `eventType` | all non-screen | e.g. `action` or `error` |
| `screen` | — | Only events whose parent screen has this name |
| `limit` | `100` | 1 – 1000 |

**Example**

```
GET /api/analytics/actions?eventType=error&from=2026-11-01&to=2026-11-07
```

**Response**

```json
{
  "filters": { "...": "..." },
  "actions": [
    {
      "eventType": "action",
      "module": "Pond Dashboard",
      "screenPath": "Pond Dashboard > Live > Feeder Detail",
      "name": "export_excel",
      "count": 57,
      "users": 9,
      "sessions": 40,
      "lastAt": "2026-11-07T20:12:00.000Z"
    }
  ]
}
```

- `screenPath` is the path of the screen the event happened on, not including the event's own name.
- The same `name` on two different screens gives two rows.
- Sorted by `count`, highest first.

---

## Suggested dashboard layout

| Widget | Call |
|---|---|
| KPI tiles: active users, sessions, total time | `/trends` over the range, summed on the client (`activeUsers` is per bucket, so for distinct users over the range use `/users` → `count`) |
| Daily active users line chart | `/trends?interval=day` |
| Hour-of-day heatmap | `/trends?interval=hour` |
| Module leaderboard | `/modules` |
| Screen drill-down | `/screens?module=<clicked module>` |
| Navigation Sankey | `/flows` |
| Top actions / errors | `/actions`, `/actions?eventType=error` |
| User table → user detail | `/users`, then `/sessions?userId=<id>` |
| Session timeline | `/sessions/:sessionId` |

Pass the same `from`, `to`, `tz` and filters to every widget so the numbers agree.

---

## Notes

- The report endpoints have **no authentication** right now. Only `POST /sessions/start` looks up the user. Put the dashboard behind your own access control, or add auth to these routes before exposing them.
- `tz` changes the day boundaries. Use the farm's or the viewer's timezone consistently. The default is `Asia/Kolkata`.
- The reports walk the event tree on every call, so a very wide date range costs more. Keep the default 7–30 day ranges for interactive views.
