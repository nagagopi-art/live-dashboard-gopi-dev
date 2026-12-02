# Screen Usage Analytics — Frontend Guide (Flutter)

This guide covers what the Flutter app needs to send so we can track which modules and screens people use, for how long, and how they move between them.

The backend is ready under `/api/analytics` on the same server as our other APIs. On the app side you need:

1. One small service, `AnalyticsService`. A reference implementation is in [section 7](#7-reference-implementation-dart).
2. Calls to that service when a screen, tab or sub-screen opens and closes.
3. Event names that stay the same over time ([section 5](#5-naming-rules-please-keep-these-stable)).

---

## 1. Concepts

### Session
A session is one run of the app.

- **Web:** a new session starts on every page load, including a browser refresh.
- **Mobile:** a new session starts on every cold start of the app.

The backend creates the session and returns a numeric `sessionId`. The user is looked up from the `displaydeviceid` header, the same way our other APIs identify the user.

The app never ends a session itself. A session closes when the same tab or app calls `/sessions/start` again and sends the old `sessionId`. There is no end, logout or heartbeat call.

### Event
An event is one of two things:

| `type` | What it is | Times |
|---|---|---|
| `screen` (default) | Something the user looked at: a module tab, a sub-screen, a dialog, a detail page | `startTime` **and** `endTime` |
| `action` / `error` | Something that happened at one moment, such as an export click or a failed save | `startTime` only |

### Events form a tree
```
Pond Dashboard / Live                ← root event: module + screen (e.g. the tab)
├── Feeder Detail                    ← sub-event (a screen opened inside Live)
│   ├── History Chart                ← sub-sub-event, any depth (max 10 levels)
│   │   └── action: export_excel     ← point event inside History Chart
│   └── Settings
└── Aerators
Pond Dashboard / Daily               ← next root (user switched tab)
```
- **Root events** need a `module` and a `screen`. When the user opens Pond Dashboard on the Live tab, that is `module: "Pond Dashboard"`, `screen: "Live"`.
- **Sub-events** only need a `screen`, or a `name` for actions. They get their module from the root.
- **Closing a screen closes all its sub-screens** at the same time.

### Events are sent only when closed
The app keeps events on the device and sends them **every 5 minutes** (10 is also fine). Each send contains only the **root trees whose root screen has closed**, with all their sub-events. A screen that is still open stays on the device until it closes.

---

## 2. Headers

Every call must include:

| Header | Value |
|---|---|
| `displaydeviceid` | Same value we already send on other APIs |
| `appversion` | App version string, e.g. `2.4.1` |
| `Content-Type` | `application/json` |

---

## 3. API contract

Base URL: `https://<server>/api/analytics`

### 3.1 `POST /sessions/start`

Call this **once on every app start or page load**, before recording any events.

Request:
```json
{
  "sessionId": 41,
  "platform": "web",
  "timezone": "America/Guayaquil"
}
```
| Field | Required | Notes |
|---|---|---|
| `sessionId` | no | The **previous** session id of this tab (web) or app (mobile). Leave it out on the very first start. The server closes that session and links the new one to it. |
| `platform` | no | `web`, `android` or `ios` |
| `timezone` | no | IANA timezone name of the device |

Response `201`:
```json
{
  "sessionId": 42,
  "previousSessionId": 41,
  "previousSessionClosed": true,
  "startedAt": "2026-11-10T09:30:00.000Z",
  "user": { "userId": "...", "userName": "Ana", "role": "Manager", "displayDeviceId": "...", "deviceType": "web" }
}
```
| Status | Meaning | What the app does |
|---|---|---|
| `201` | Session created | Store `sessionId` (see [section 6](#6-local-storage)) and start recording |
| `401` | The display device isn't linked to a user, or a header is missing | Turn analytics off for this run. Never block the app because of it. |
| `5xx` / network error | Server problem | Retry with backoff. Events recorded meanwhile wait in memory. |

`previousSessionClosed` is `false` when the old session was already closed or isn't from this device. That's fine, because a new session is still created.

### 3.2 `POST /events`

Request:
```json
{
  "sessionId": 42,
  "sentAt": 1762767000000,
  "events": [
    {
      "eventId": "0b7907e6-6f16-4141-b421-d61e6427ef83",
      "module": "Pond Dashboard",
      "screen": "Live",
      "startTime": 1762766400000,
      "endTime": 1762767000000,
      "props": { "pondId": "P-12" },
      "children": [
        {
          "eventId": "5c1f...",
          "screen": "Feeder Detail",
          "startTime": 1762766500000,
          "endTime": 1762766700000,
          "children": [
            { "eventId": "9a2e...", "type": "action", "name": "export_excel", "startTime": 1762766600000, "props": { "rows": 120 } }
          ]
        }
      ]
    }
  ]
}
```

| Field | Required | Rules |
|---|---|---|
| `sessionId` | **yes** | The session the events **happened in**. This can be an old, already-closed session (see [4.5](#45-refresh--app-killed--crash)). |
| `sentAt` | **yes** | Device time (epoch ms) when the request is sent. The server uses it to correct wrong device clocks. |
| `events` | **yes** | Array of **root** events, each with its `children` |
| `eventId` | **yes** | UUID v4, created by the app when the event **opens**. Never reuse or regenerate it. Resending the same id is safe because it's ignored. |
| `type` | no | `screen` (default), `action`, `error`, or another lowercase `snake_case` word |
| `module` | root: **yes** | e.g. `Pond Dashboard`. Leave it out on sub-events. |
| `screen` | screens: **yes** | e.g. `Live`, `Feeder Detail` |
| `name` | actions/errors: **yes** | e.g. `export_excel` |
| `startTime` | **yes** | Epoch ms, or an ISO-8601 string |
| `endTime` | screens: **yes** | Epoch ms, or ISO-8601. Must be ≥ `startTime`. **Don't send open screens.** |
| `props` | no | Small JSON object, under 4 KB. See [5](#5-naming-rules-please-keep-these-stable). |
| `children` | no | Sub-events, same shape, up to 10 levels deep |

Limits: up to **5,000 events per request**, counting children. Text fields are cut at 200 characters.

Response `200`:
```json
{
  "sessionId": 42,
  "sessionClosed": false,
  "clockOffsetMs": 0,
  "received": 5,
  "inserted": 5,
  "duplicates": 0,
  "rejected": 0,
  "rejections": []
}
```
- **`duplicates`:** events already stored, for example after a retry. They're ignored, which is normal.
- **`rejected` / `rejections`:** invalid events, with a reason for each. A rejected event also drops its whole subtree. Log these in debug builds, because they mean there's a bug in our code.

| Status | Meaning | What the app does |
|---|---|---|
| `200` | Processed, even if some events were rejected | Remove the sent events from the device |
| `400` | Malformed request | Remove them, because retrying won't help. Log it. |
| `404` | Unknown session, or a session from another device | Remove them |
| `5xx` / network error | Temporary | **Keep them** and retry at the next send |

---

## 4. What the app must do (lifecycle)

### 4.1 App start / page load
1. Read the **previous session id** from storage ([section 6](#6-local-storage)).
2. Call `POST /sessions/start` with it.
3. Save the new `sessionId`.
4. **Recover leftovers.** Any stored buffer belonging to an older session (the previous session, or another tab that was closed or crashed) is finished:
   - Close its open screens at the buffer's `updatedAt` time.
   - Send it with **that buffer's own `sessionId`**.
   - Delete it after a `200`, `400` or `404` response.
5. Start the 5-minute send timer.

### 4.2 Opening and closing screens
| User does | App calls |
|---|---|
| Opens a module, or switches its top-level tab | `analytics.open(module, screen)`. This closes the previous root automatically. |
| Opens a sub-screen, inner tab, dialog or detail page | `parent.open(screen)`. Opening an inner tab closes its open sibling (`exclusive: true`, the default). |
| Leaves a sub-screen or dialog | `handle.close()` |
| Clicks something worth counting | `handle.action('export_excel', props: {...})` |
| Sees an error | `handle.error('save_failed', props: {...})` |

Rules:
- Keep the **handle** returned by `open()` in the widget's state, and close it in `dispose()`.
- Use **one root at a time**. Opening a new root closes the old one together with its whole tree.
- A handle whose screen is already closed ignores further calls.

### 4.3 Every 5 minutes
- Send all **closed** roots of the current session, then remove them from storage after a `200`, `400` or `404` response.
- Send leftovers of older sessions, as in 4.1 step 4.
- On a network error or `5xx`, keep everything and try again next time.

### 4.4 Logout
- Close all open screens, send right away, and stop the timer.
- **Don't** clear the stored session id. The next `/sessions/start`, after login, closes that session.

### 4.5 Refresh / app killed / crash
- **Web refresh, or closing the tab:** in the browser's `pagehide` event, close all open screens at the current time and save the buffer **synchronously**, marked `closed: true`. **Don't send anything here.** The next page load sends it, in 4.1 step 4.
- **Mobile, going to background:** save the buffer, which updates `updatedAt`, and try a send. Screens stay open.
- **Mobile, app killed, or a crash on either platform:** nothing runs at that moment. On the next start, that session's buffer is recovered and its open screens are closed at `updatedAt`, as in 4.1.

---

## 5. Naming rules (please keep these stable)

Usage is grouped by these names, so **renaming one splits its history in two**.

- **Keep all names in one place:** a single Dart constants file (`analytics_names.dart`). Don't type them inline.
  ```dart
  abstract class AModule { static const pondDashboard = 'Pond Dashboard'; static const alarms = 'Alarms'; }
  abstract class AScreen { static const live = 'Live'; static const daily = 'Daily'; static const feederDetail = 'Feeder Detail'; }
  abstract class AAction { static const exportExcel = 'export_excel'; }
  ```
- **Use labels that mean something to a person:** `Pond Dashboard`, `Feeder Detail`. Not route paths, and not translated text, which changes with the language.
- **Never put ids or values in names.** Write `Feeder Detail` with `props: {feederId: 'F-3'}`, not `Feeder F-3`.
- **Actions are `snake_case` verbs:** `export_excel`, `change_feed_mode`, `apply_filter`.
- **`props` must contain no personal data:** no phone numbers, names or free text the user typed. Ids, counts and selected options are fine.
- **To add a new name, add it to the constants file and tell the backend team.** Don't rename an existing one.

---

## 6. Local storage

| Key | Where | Value |
|---|---|---|
| `ua.sessionId` | **Web:** `window.sessionStorage` (one per tab). **Mobile:** `SharedPreferences`. | Current session id, used as "previous id" on the next start |
| `ua.pending.<sessionId>` | **Web:** `window.localStorage`. **Mobile:** `SharedPreferences`. | `{ "sessionId": 42, "updatedAt": <ms>, "closed": false, "events": [ ...root trees... ] }` |

- Write the buffer **every time an event opens or closes**. If the app dies, the buffer is all we have.
- **Web:** use `localStorage` directly for the `pagehide` write. It's synchronous, while `SharedPreferences` writes are not.
- **Multiple tabs (web):** each tab only sends its **own** buffer. It sends another tab's buffer only when that buffer is `closed: true`, or hasn't been updated for longer than 2 × the send interval + 1 minute (a crashed tab).
- **Size cap:** keep the buffer under about 2 MB. If a single root ever grows that large, close it and start a new one.

---

## 7. Reference implementation (Dart)

Packages: `http`, `uuid`, `shared_preferences`, `web` (web only).

### 7.1 `analytics_store.dart`: storage and web hooks
```dart
// Platform split: web uses window.localStorage / sessionStorage, mobile uses SharedPreferences.
import 'analytics_store_io.dart' if (dart.library.js_interop) 'analytics_store_web.dart' as impl;

abstract class KeyValueStore {
  String? get(String key);
  void set(String key, String value);
  void remove(String key);
  Iterable<String> keys();
  String? get tabSessionId;          // previous session id of this tab / app
  set tabSessionId(String? value);
}

Future<KeyValueStore> createAnalyticsStore() => impl.createStore();

/// Web: runs [cb] on `pagehide` (refresh / tab close). Mobile: no-op.
void onPageHide(void Function() cb) => impl.onPageHide(cb);
```

### 7.2 `analytics_store_web.dart`
```dart
import 'dart:js_interop';
import 'package:web/web.dart' as web;
import 'analytics_store.dart';

class _WebStore implements KeyValueStore {
  @override String? get(String key) => web.window.localStorage.getItem(key);
  @override void set(String key, String value) => web.window.localStorage.setItem(key, value);
  @override void remove(String key) => web.window.localStorage.removeItem(key);
  @override Iterable<String> keys() {
    final ls = web.window.localStorage;
    return [for (var i = 0; i < ls.length; i++) ls.key(i)].whereType<String>();
  }
  @override String? get tabSessionId => web.window.sessionStorage.getItem('ua.sessionId');
  @override set tabSessionId(String? v) =>
      v == null ? web.window.sessionStorage.removeItem('ua.sessionId') : web.window.sessionStorage.setItem('ua.sessionId', v);
}

Future<KeyValueStore> createStore() async => _WebStore();

void onPageHide(void Function() cb) =>
    web.window.addEventListener('pagehide', ((web.Event _) => cb()).toJS);
```

### 7.3 `analytics_store_io.dart` (Android / iOS)
```dart
import 'package:shared_preferences/shared_preferences.dart';
import 'analytics_store.dart';

class _PrefsStore implements KeyValueStore {
  _PrefsStore(this._p);
  final SharedPreferences _p;
  @override String? get(String key) => _p.getString(key);
  @override void set(String key, String value) => _p.setString(key, value);   // in-memory immediately, disk async
  @override void remove(String key) => _p.remove(key);
  @override Iterable<String> keys() => _p.getKeys();
  @override String? get tabSessionId => _p.getString('ua.sessionId');
  @override set tabSessionId(String? v) => v == null ? _p.remove('ua.sessionId') : _p.setString('ua.sessionId', v);
}

Future<KeyValueStore> createStore() async => _PrefsStore(await SharedPreferences.getInstance());

void onPageHide(void Function() cb) {}   // mobile uses AppLifecycleListener instead
```

### 7.4 `analytics_service.dart`
```dart
import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:uuid/uuid.dart';
import 'analytics_store.dart';

const _pendingPrefix = 'ua.pending.';
const _uuid = Uuid();
int _now() => DateTime.now().millisecondsSinceEpoch;

class AnalyticsEvent {
  AnalyticsEvent({required this.type, this.module, this.screen, this.name, this.props})
      : eventId = _uuid.v4(),
        startTime = _now();

  AnalyticsEvent._(this.eventId, this.type, this.module, this.screen, this.name, this.startTime, this.endTime, this.props);

  final String eventId;
  final String type;                       // screen | action | error
  final String? module, screen, name;
  final int startTime;
  int? endTime;
  final Map<String, dynamic>? props;
  final List<AnalyticsEvent> children = [];

  bool get isOpen => type == 'screen' && endTime == null;

  /// Closes this event and every open event below it.
  void close(int at) {
    for (final c in children) c.close(at);
    if (isOpen) endTime = at;
  }

  Map<String, dynamic> toJson() => {
        'eventId': eventId,
        'type': type,
        if (module != null) 'module': module,
        if (screen != null) 'screen': screen,
        if (name != null) 'name': name,
        'startTime': startTime,
        if (endTime != null) 'endTime': endTime,
        if (props != null) 'props': props,
        if (children.isNotEmpty) 'children': children.map((c) => c.toJson()).toList(),
      };

  factory AnalyticsEvent.fromJson(Map<String, dynamic> j) {
    final e = AnalyticsEvent._(j['eventId'], j['type'] ?? 'screen', j['module'], j['screen'], j['name'],
        j['startTime'], j['endTime'], (j['props'] as Map?)?.cast<String, dynamic>());
    for (final c in (j['children'] as List? ?? const [])) {
      e.children.add(AnalyticsEvent.fromJson((c as Map).cast<String, dynamic>()));
    }
    return e;
  }
}

/// Returned by open(); keep it in widget state and close it in dispose().
class AnalyticsHandle {
  AnalyticsHandle._(this._svc, this._event);
  final AnalyticsService _svc;
  final AnalyticsEvent _event;

  /// Sub-screen. exclusive: closes the open sibling (inner tabs).
  AnalyticsHandle open(String screen, {Map<String, dynamic>? props, bool exclusive = true}) {
    if (!_event.isOpen) return this;                       // parent already closed: no-op
    if (exclusive) {
      for (final c in _event.children.where((c) => c.isOpen)) c.close(_now());
    }
    return AnalyticsHandle._(_svc, _svc._add(AnalyticsEvent(type: 'screen', screen: screen, props: props), _event));
  }

  void action(String name, {Map<String, dynamic>? props}) {
    if (_event.isOpen) _svc._add(AnalyticsEvent(type: 'action', name: name, props: props), _event);
  }

  void error(String name, {Map<String, dynamic>? props}) {
    if (_event.isOpen) _svc._add(AnalyticsEvent(type: 'error', name: name, props: props), _event);
  }

  void close() {
    if (!_event.isOpen) return;
    _event.close(_now());
    _svc._persist();
  }
}

class AnalyticsService {
  AnalyticsService._();
  static final instance = AnalyticsService._();

  late String _baseUrl;
  late Map<String, String> Function() _headers;
  late Duration _flushEvery;
  KeyValueStore? _store;
  int? _sessionId;
  bool _enabled = false;
  List<AnalyticsEvent> _roots = [];
  Timer? _timer;
  Future<void>? _flushing;
  AppLifecycleListener? _lifecycle;

  /// Call once at app start, after the displaydeviceid is known.
  Future<void> init({
    required String baseUrl,                               // https://<server>/api/analytics
    required Map<String, String> Function() headers,       // {'displaydeviceid': .., 'appversion': ..}
    Duration flushEvery = const Duration(minutes: 5),
  }) async {
    _baseUrl = baseUrl;
    _headers = headers;
    _flushEvery = flushEvery;
    _store = await createAnalyticsStore();

    final previous = int.tryParse(_store!.tabSessionId ?? '');
    final started = await _start(previous);
    if (!started) return;                                  // unknown device: analytics off, app unaffected

    if (previous != null) _markClosed(previous);           // previous session's buffer is finished
    _timer = Timer.periodic(_flushEvery, (_) => flush());
    onPageHide(_onPageHide);                               // web refresh / tab close
    _lifecycle = AppLifecycleListener(
      onPause: () { _persist(); flush(); },                 // mobile background
      onDetach: _onPageHide,
    );
    unawaited(flush());                                    // send leftovers of earlier sessions now
  }

  /// Root event: module + screen. Closes the previous root.
  AnalyticsHandle open(String module, String screen, {Map<String, dynamic>? props}) {
    for (final r in _roots.where((r) => r.isOpen)) r.close(_now());
    return AnalyticsHandle._(this, _add(AnalyticsEvent(type: 'screen', module: module, screen: screen, props: props), null));
  }

  /// Logout: close everything, send, stop. Keeps ua.sessionId so the next start closes this session.
  Future<void> stop() async {
    for (final r in _roots) r.close(_now());
    _persist();
    await flush();
    _timer?.cancel();
    _lifecycle?.dispose();
  }

  // ---- internals --------------------------------------------------------

  Future<bool> _start(int? previous) async {
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        final res = await http.post(Uri.parse('$_baseUrl/sessions/start'),
            headers: {'Content-Type': 'application/json', ..._headers()},
            body: jsonEncode({
              if (previous != null) 'sessionId': previous,
              'platform': kIsWeb ? 'web' : defaultTargetPlatform.name.toLowerCase(),   // web | android | ios
              'timezone': DateTime.now().timeZoneName,       // use flutter_timezone for the IANA name if available
            }));
        if (res.statusCode == 201) {
          _sessionId = jsonDecode(res.body)['sessionId'] as int;
          _store!.tabSessionId = '$_sessionId';
          _enabled = true;
          _persist();
          return true;
        }
        if (res.statusCode == 401) return false;
      } catch (_) {}
      await Future.delayed(Duration(seconds: 2 << attempt));
    }
    return false;
  }

  AnalyticsEvent _add(AnalyticsEvent e, AnalyticsEvent? parent) {
    (parent?.children ?? _roots).add(e);
    _persist();
    return e;
  }

  void _persist({bool closed = false}) {
    if (!_enabled || _sessionId == null) return;
    _store!.set('$_pendingPrefix$_sessionId', jsonEncode({
      'sessionId': _sessionId,
      'updatedAt': _now(),
      'closed': closed,
      'events': _roots.map((r) => r.toJson()).toList(),
    }));
  }

  /// Refresh / tab close / app detach: close all now, save synchronously, send on next start.
  void _onPageHide() {
    final now = _now();
    for (final r in _roots) r.close(now);
    _persist(closed: true);
  }

  void _markClosed(int sessionId) {
    final raw = _store!.get('$_pendingPrefix$sessionId');
    if (raw == null) return;
    final buf = jsonDecode(raw) as Map<String, dynamic>;
    buf['closed'] = true;
    _store!.set('$_pendingPrefix$sessionId', jsonEncode(buf));
  }

  Future<int> _send(int sessionId, List<Map<String, dynamic>> events) async {
    try {
      final res = await http.post(Uri.parse('$_baseUrl/events'),
          headers: {'Content-Type': 'application/json', ..._headers()},
          body: jsonEncode({'sessionId': sessionId, 'sentAt': _now(), 'events': events}));
      if (kDebugMode && res.statusCode == 200) {
        final body = jsonDecode(res.body);
        if ((body['rejected'] ?? 0) > 0) debugPrint('analytics rejected: ${body['rejections']}');
      }
      return res.statusCode;
    } catch (_) {
      return 0;                                            // network error: keep and retry
    }
  }

  bool _settled(int s) => (s >= 200 && s < 300) || s == 400 || s == 404;

  Future<void> flush() => _flushing ??= _flush().whenComplete(() => _flushing = null);

  Future<void> _flush() async {
    if (!_enabled) return;
    // 1. Own closed roots.
    final done = _roots.where((r) => !r.isOpen).toList();
    if (done.isNotEmpty && _settled(await _send(_sessionId!, done.map((r) => r.toJson()).toList()))) {
      _roots.removeWhere(done.contains);
      _persist();
    }
    // 2. Leftovers of other sessions (refreshed / killed / crashed).
    final staleAfter = _flushEvery.inMilliseconds * 2 + 60000;
    for (final key in _store!.keys().where((k) => k.startsWith(_pendingPrefix)).toList()) {
      if (key == '$_pendingPrefix$_sessionId') continue;
      Map<String, dynamic> buf;
      try { buf = jsonDecode(_store!.get(key)!) as Map<String, dynamic>; } catch (_) { _store!.remove(key); continue; }
      final updatedAt = buf['updatedAt'] as int? ?? 0;
      if (buf['closed'] != true && _now() - updatedAt < staleAfter) continue;   // another live tab
      final roots = (buf['events'] as List).map((e) => AnalyticsEvent.fromJson((e as Map).cast<String, dynamic>())).toList();
      for (final r in roots) r.close(updatedAt);
      if (roots.isEmpty || _settled(await _send(buf['sessionId'] as int, roots.map((r) => r.toJson()).toList()))) {
        _store!.remove(key);
      }
    }
  }
}
```

### 7.5 Using it

**Start-up**, in `main()` or after login once the device id is known:
```dart
await AnalyticsService.instance.init(
  baseUrl: '${Env.apiBase}/api/analytics',
  headers: () => {'displaydeviceid': DeviceInfo.displayDeviceId, 'appversion': AppInfo.version},
);
```
Call it after `WidgetsFlutterBinding.ensureInitialized()`, because it registers an `AppLifecycleListener`. Don't `await` it if that would delay the first frame. Analytics must never block the UI.

**A module page with top-level tabs** (root = module + tab):
```dart
class PondDashboardPage extends StatefulWidget { ... }

class _PondDashboardPageState extends State<PondDashboardPage> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 2, vsync: this);
  static const _tabNames = [AScreen.live, AScreen.daily];
  AnalyticsHandle? _root;

  @override
  void initState() {
    super.initState();
    _openTab(0);
    _tabs.addListener(() { if (!_tabs.indexIsChanging) _openTab(_tabs.index); });
  }

  void _openTab(int i) => _root = AnalyticsService.instance.open(AModule.pondDashboard, _tabNames[i]);

  @override
  void dispose() { _root?.close(); _tabs.dispose(); super.dispose(); }
}
```

**A sub-screen**, such as a detail page or dialog opened from Live:
```dart
// parent passes its handle down (constructor, InheritedWidget, or provider)
final feeder = liveHandle.open(AScreen.feederDetail, props: {'feederId': feeder.id});
...
feeder.action(AAction.exportExcel, props: {'rows': rows.length});
...
feeder.close();               // in dispose() / when the dialog is popped
```

**With `go_router` or a `NavigatorObserver`:** you can map route names to module/screen names in one place and open or close roots in `didPush` / `didPop`. Sub-screens inside a page still use the parent's handle as shown above.

---

## 8. Web vs mobile

| | Web | Android / iOS |
|---|---|---|
| New session | Every page load, including refresh | Every cold start |
| Previous session id | `sessionStorage` (one per tab) | `SharedPreferences` |
| Buffer | `localStorage` | `SharedPreferences` |
| Closing on exit | `pagehide`: close all, save synchronously | `onDetach` when it runs; otherwise recovered on the next start |
| Background | Nothing to do | `onPause`: save and try a send. Screens stay open. |

A screen left open while the app is in the background counts as open the whole time. If you'd rather not count background time on mobile, close the root in `onPause` and open the same module and screen again in `onResume`.

---

## 9. Testing checklist

- [ ] First launch: `/sessions/start` has no `sessionId` and returns `201` with a number.
- [ ] Refresh (web) or relaunch (mobile): `/sessions/start` sends the **previous** id and gets `previousSessionClosed: true`.
- [ ] After refresh, the old page's events are sent with the **old** `sessionId` and come back as `inserted > 0`.
- [ ] Switching top-level tabs closes the previous root, and its tree is sent at the next send.
- [ ] A screen that's still open is **not** sent.
- [ ] Opening a sub-screen, then a sub-sub-screen, sends one root with two nested levels of `children`. Check the request body in the network tab.
- [ ] Airplane mode: events stay in storage, and are sent after reconnect with `duplicates: 0`.
- [ ] Sending the same batch twice returns `duplicates` equal to the batch size the second time.
- [ ] In debug builds, `rejected` is always `0`.
- [ ] An unknown `displaydeviceid` returns `401`, analytics turns off, and the app works normally.
- [ ] Two web tabs each send only their own events.

---

## 10. Don'ts

- ❌ Sending a screen before it's closed. It gets rejected.
- ❌ Making up a new `eventId` when resending. Use the one created when the event opened.
- ❌ Sending another session's events under the current `sessionId`. Use the `sessionId` stored in that buffer.
- ❌ Calling `/sessions/start` more than once per page load or launch. Each call closes the previous session.
- ❌ Ids, user-typed text or translated labels in `module`, `screen` or `name`.
- ❌ Blocking the UI, or showing errors to the user, because analytics failed.

Questions: backend team. Source: `api/user-analytics.js`, schema in `migrations/new-db/04_user_analytics.sql`.
