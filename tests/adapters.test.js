import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import C from '../core/index.js';
import '../platform/browser.js';
import '../platform/strike-cache.js';
import { loadApp } from './helpers/app-harness.js';
const P = globalThis.StormtracePlatform;
const source = C.getSource('metoffice-warnings');
const warning = () => C.event({ id: 'w1', kind: 'warning', provider: source.id, sourceAuthority: source.authority, observedAt: 100, updatedAt: 110, validFrom: 120, validTo: 500, provenance: C.provenance(source, { fetchedAt: 130, upstreamId: 'official-w1', observedAt: 100, updatedAt: 110 }), sourceSeverity: 'Amber', domainPayload: { headline: 'Heavy rain', classification: 'Amber' } });

test('IndexedDB revisions survive close/reopen, preserve timestamps, deduplicate across connections and roll back', async () => {
  const idb = new IDBFactory(); const a = await P.IndexedDBStorageAdapter.open(idb), b = await P.IndexedDBStorageAdapter.open(idb);
  const ha = new C.RevisionHistory(a, { now: () => 140 }), hb = new C.RevisionHistory(b);
  const results = await Promise.all([ha.record(warning()), hb.record(warning())]); assert.equal(results.filter((r) => r.added).length, 1);
  await assert.rejects(a.update('test', () => { throw new Error('abort'); }), /abort/); assert.equal(await a.get('test'), null);
  await ha.record({ ...warning(), updatedAt: 200, domainPayload: { headline: 'Updated rain', classification: 'Amber' } });
  a.close(); b.close();
  const reopened = await P.IndexedDBStorageAdapter.open(idb); const history = new C.RevisionHistory(reopened);
  const revisions = await history.revisions(source.id, 'w1'); assert.equal(revisions.length, 2);
  assert.equal(revisions[0].event.provenance.fetchedAt, 130); assert.equal(revisions[0].event.observedAt, 100); assert.equal(revisions[0].event.updatedAt, 110); assert.equal(revisions[0].persistedAt, 140);
  assert.equal((await history.query({ from: 140, to: 140, time: 'persistedAt' })).length, 2);
  assert.equal(await history.retain({ before: 10000, provider: 'lightningmaps', keepLatest: false }), 0);
  assert.equal((await history.revisions(source.id, 'w1')).length, 2);
  reopened.close();
});

test('existing strike database and settings survive additive revision database initialization', async () => {
  const idb = new IDBFactory(); globalThis.indexedDB = idb; globalThis.IDBKeyRange = IDBKeyRange;
  const db = await P.strikeStorage.open();
  await new Promise((resolve) => P.strikeStorage.write(db, [{ id: 'legacy', time: 100, lat: 51, lon: -1 }], resolve));
  const revisions = await P.IndexedDBStorageAdapter.open(idb); revisions.close();
  assert.equal(db.version, 1); assert.deepEqual([...db.objectStoreNames], ['strikes']);
  assert.deepEqual(await P.strikeStorage.load(db, 0, 30000), [{ id: 'legacy', time: 100, lat: 51, lon: -1 }]);
  db.close(); const again = await P.strikeStorage.open(); assert.equal((await P.strikeStorage.load(again, 0, 30000)).length, 1); again.close();
  const app = loadApp({ storage: { getItem: () => JSON.stringify({ userLocation: { lat: 51, lon: -1, accuracy: 20000, source: 'automatic' }, radiusMiles: 25 }), setItem() {} } });
  assert.equal(app.state.userLocation.accuracy, 20000); assert.equal(app.state.radiusMiles, 25);
  delete globalThis.indexedDB; delete globalThis.IDBKeyRange;
});

test('archive writes are committed at once, because a closing page never runs the callbacks they would wait for', async () => {
  const idb = new IDBFactory(); globalThis.indexedDB = idb; globalThis.IDBKeyRange = IDBKeyRange;
  try {
    const db = await P.strikeStorage.open(), open = db.transaction.bind(db), committed = [];
    db.transaction = (...args) => { const tx = open(...args), commit = tx.commit.bind(tx); tx.commit = () => { committed.push(args[1]); commit(); }; return tx; };
    await new Promise((resolve) => P.strikeStorage.write(db, [{ id: 'a', time: 1 }, { id: 'b', time: 2 }], resolve));
    P.strikeStorage.replace(db, ['a'], [{ id: 'c', time: 3 }]);
    assert.deepEqual(committed, ['readwrite', 'readwrite']);
    assert.deepEqual((await P.strikeStorage.load(db, 0, 10)).map((record) => record.id), ['b', 'c']);
    db.close();
  } finally { delete globalThis.indexedDB; delete globalThis.IDBKeyRange; }
});

test('the page answers a closing window only when its open storm cells are in the archive', async () => {
  const app = loadApp(), cell = { id: 'cell:goes19:1:1:1', satellite: 'goes19', time: 100, latest: 100, lat: 40, lon: -74, flashes: 2 };
  let answers = 0; app.saveOpenCells(() => { answers += 1; }); assert.equal(answers, 1, 'without storage there is nothing to wait for');
  globalThis.indexedDB = new IDBFactory(); globalThis.IDBKeyRange = IDBKeyRange;
  try {
    app.state.db = await P.strikeStorage.open(); app.state.openCells.set(cell.id, cell);
    await new Promise((resolve) => app.saveOpenCells(resolve));
    assert.equal(app.state.openCells.size, 0);
    assert.deepEqual((await P.strikeStorage.load(app.state.db, 0, 10)).map((record) => [record.id, record.flashes]), [[cell.id, 2]]);
    app.state.db.close();
  } finally { delete globalThis.indexedDB; delete globalThis.IDBKeyRange; }
});

test('notification intent and location use replaceable browser adapters', async () => {
  const original = { navigator: globalThis.navigator, Notification: globalThis.Notification, location: globalThis.StormtraceLocation };
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { geolocation: { mock: true } } });
    globalThis.StormtraceLocation = { locate: async (geo) => { assert.equal(geo.mock, true); return { coords: { latitude: 51, longitude: -1, accuracy: 100 } }; } };
    assert.equal(P.locationAdapter.available(), true); assert.equal((await P.locationAdapter.current()).coords.latitude, 51);
    let received;
    globalThis.Notification = class { static permission = 'granted'; static async requestPermission() { return 'granted'; } constructor(title, options) { received = { title, ...options }; } close() {} };
    const intent = { title: 'Nearby lightning', body: '1 mile away', tag: 'nearby' }; assert.equal(P.notificationAdapter.permission(), 'granted'); assert.equal(await P.notificationAdapter.requestPermission(), 'granted'); P.notificationAdapter.show(intent); assert.equal(received.title, intent.title); assert.equal(received.body, intent.body);
  } finally { Object.defineProperty(globalThis, 'navigator', { configurable: true, value: original.navigator }); globalThis.Notification = original.Notification; globalThis.StormtraceLocation = original.location; }
});

test('core and presentation boundaries prevent Linux APIs, raw upstream payloads and persistence APIs leaking back', () => {
  for (const file of ['core/model.js', 'core/geometry.js', 'core/history.js', 'core/xml.js', 'core/cap.js']) assert.doesNotMatch(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /node:|GeoClue|DBus|Gio\.|GLib\.|hyprctl|localStorage|indexedDB|Notification|navigator\./);
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8'); assert.doesNotMatch(app, /payload\.strokes|flash_timestamp_utc|display_name|navigator\.geolocation|new Notification|indexedDB\.|IDBKeyRange|localStorage|\.objectStore\(/);
});

test('Python Linux storage adapter retains original profile locations without requiring GTK', () => {
  const output = execFileSync('python3', ['-c', 'import tempfile, pathlib, stormtrace_platform; root=tempfile.mkdtemp(); G=type("G",(),{"get_user_data_dir":staticmethod(lambda:root+"/data"),"get_user_cache_dir":staticmethod(lambda:root+"/cache")}); a,b=stormtrace_platform.profile_paths(G); assert a==pathlib.Path(root)/"data"/"stormtrace"; assert b==pathlib.Path(root)/"cache"/"stormtrace"; print("ok")'], { encoding: 'utf8' }); assert.equal(output.trim(), 'ok');
});

test('Python Hyprland adapter centres the native window with an absolute move so fullscreen restores in place', () => {
  const script = `
from stormtrace_platform import hyprland_window_commands as layout
c={"address":"0xabc"}
a=layout(c,{"x":0,"y":0,"width":2560,"height":1440,"scale":1,"reserved":[0,26,0,0]},(1200,780),(900,600))
assert a[1]=='hl.dsp.window.resize({ x = 1200, y = 780, window = "address:0xabc" })', a
assert a[2]=='hl.dsp.window.move({ x = 680, y = 343, window = "address:0xabc" })', a
assert not any("center" in command for command in a)
b=layout(c,{"x":2560,"y":0,"width":2560,"height":1440,"scale":1,"reserved":[0,26,0,0]},(1200,780),(900,600))
assert "x = 3240, y = 343" in b[2], b
s=layout(c,{"x":0,"y":0,"width":2880,"height":1800,"scale":2,"reserved":[0,26,0,0]},(1200,780),(900,600))
assert "x = 1200, y = 734" in s[1] and "x = 120, y = 96" in s[2], s
print("ok")
`;
  assert.equal(execFileSync('python3', ['-c', script], { encoding: 'utf8' }).trim(), 'ok');
});

test('closing the window quits, or hides it when Stormtrace was asked to keep watching', () => {
  // The desktop libraries are replaced by stand-ins, so this runs anywhere.
  const script = `
import sys, types, tempfile, pathlib
class Any(type):
    def __getattr__(cls, name): return Stub
class Stub(metaclass=Any):
    def __init__(self, *a, **k): pass
    def __getattr__(self, name): return lambda *a, **k: None
gi = types.ModuleType("gi"); gi.require_version = lambda *a: None; repo = types.ModuleType("gi.repository")
for name in ("Gdk", "Gio", "GLib", "Gtk", "WebKit2"): setattr(repo, name, Any(name, (), {}))
repo.Gtk.Application = type("Application", (), {"__init__": lambda self, **k: None}); repo.GLib.Error = type("Error", (Exception,), {})
timers = []; repo.GLib.timeout_add = lambda ms, call: timers.append(call); repo.GLib.timeout_add_seconds = lambda s, call: timers.append(call) or 7
sys.modules.update({"gi": gi, "gi.repository": repo}); gi.repository = repo
import stormtrace_app as S
home = pathlib.Path(tempfile.mkdtemp()); S.profile_paths = lambda _g: (home, home)
class Window:
    visible = True; calls = []
    def __getattr__(self, name): return lambda *a: self.calls.append(name)
    def hide(self): self.visible = False
    def show(self): self.visible = True
    def get_visible(self): return self.visible
    def get_size(self): return (1010, 720)
app = S.StormtraceApplication("http://127.0.0.1:4999"); app.window = Window(); notices = []; app.send_notification = lambda ident, _n: notices.append(ident); ended = []
app._begin_exit = lambda: ended.append(1); own = types.SimpleNamespace(get_uri=lambda: "http://127.0.0.1:4999/?demo=0"); app.web_view = own
said = lambda text: app._on_script_message(None, types.SimpleNamespace(get_js_value=lambda: types.SimpleNamespace(is_string=lambda: True, to_string=lambda: text)))
assert app._on_delete_event(app.window, None) is True and ended == [1] and app.window.visible
said("keep-watching:on"); app._on_delete_event(app.window, None); assert ended == [1] and not app.window.visible and notices == ["stormtrace-background"]
app.do_activate(); assert app.window.visible and app.restore_size == (1010, 720) and len(timers) == 1 and "present" in app.window.calls
app._on_delete_event(app.window, None); assert notices == ["stormtrace-background"], "explained once"
said("quit"); assert ended == [1, 1]
said("keep-watching:off"); app._on_delete_event(app.window, None); assert ended == [1, 1, 1]
said("keep-watching:maybe"); assert app.keep_watching is False
# A service that can watch by itself: the window really goes, and says so once.
app._begin_exit = lambda watch=False: ended.append(watch); (home / "background-explained").unlink(); notices.clear(); ended.clear(); app.window.visible = True
said("keep-watching:on"); said("keep-watching:service"); assert app.keep_watching and app.service_watches
app._on_delete_event(app.window, None); app._on_delete_event(app.window, None); assert ended == [True, True] and app.window.visible and notices == ["stormtrace-background"]
said("quit"); assert ended[-1] is False, "Exit stops everything"
said("keep-watching:on"); assert not app.service_watches; said("keep-watching:off"); app._on_delete_event(app.window, None); assert ended[-1] is False
# Leaving for real: the window goes when the page has saved, or cannot answer, or after four seconds.
def leaving(taken):
    one = S.StormtraceApplication("http://127.0.0.1:4999"); one.window = types.SimpleNamespace(destroy=lambda: gone.append("window")); one.quit = lambda: gone.append("quit"); gone.clear(); asked.clear()
    def finish(_result):
        if taken is None: raise repo.GLib.Error("no page")
        return types.SimpleNamespace(to_boolean=lambda: not taken)
    view = types.SimpleNamespace(evaluate_javascript=lambda script, *rest: asked.append((script, rest[-1])), evaluate_javascript_finish=finish, get_uri=lambda: "http://127.0.0.1:4999/"); one.web_view = view
    repo.GLib.source_remove = lambda _i: None
    S.StormtraceApplication._begin_exit(one); assert "stormtrace:closing" in asked[0][0] and gone == []; asked[0][1](view, None); return one
gone = []; asked = []
one = leaving(True); assert gone == [], "still saving"; S.StormtraceApplication._on_script_message(one, None, types.SimpleNamespace(get_js_value=lambda: types.SimpleNamespace(to_string=lambda: "saved"))); assert gone == ["window", "quit"]
leaving(False); assert gone == ["window", "quit"], "a page without a listener"
leaving(None); assert gone == ["window", "quit"], "a page that did not load"
leaving(True); assert gone == [] and timers[-1]() is False and gone == ["window", "quit"], "a page that never answers"
assert "watch: false" in asked[0][0]
# With the usual address the local service is stopped as well (a stand-in here), and the window waits for both, in either order.
S.StormtraceApplication._manages_default_service = lambda _self: True
one = leaving(True); one._exit_step_done("page"); assert gone == [], "still stopping"; one._on_service_stopped(types.SimpleNamespace(wait_finish=lambda _r: None), None); assert gone == ["window", "quit"]
one = leaving(True); one._on_service_stopped(types.SimpleNamespace(wait_finish=lambda _r: None), None); assert gone == [], "still saving"; one._exit_step_done("page"); assert gone == ["window", "quit"]
# Only Stormtrace's own page is shown, may use the bridge and gets the permissions.
class Ask: pass
repo.WebKit2.GeolocationPermissionRequest = repo.WebKit2.NotificationPermissionRequest = Ask
def permission(uri):
    said_yes = []; ask = Ask(); ask.allow = lambda: said_yes.append(True); ask.deny = lambda: said_yes.append(False)
    app.web_view = types.SimpleNamespace(get_uri=lambda: uri); assert app._on_permission_request(app.web_view, ask) is True; return said_yes
assert permission("http://127.0.0.1:4999/") == [True] and permission("https://evil.example/") == [False] and permission(None) == [False]
before = len(ended); app.web_view = types.SimpleNamespace(get_uri=lambda: "https://evil.example/"); said("keep-watching:on"); assert app.keep_watching is False; said("quit"); assert len(ended) == before; app.web_view = own; said("quit"); assert len(ended) == before + 1
kinds = types.SimpleNamespace(NAVIGATION_ACTION="nav", NEW_WINDOW_ACTION="new", RESPONSE="response"); repo.WebKit2.PolicyDecisionType = kinds; repo.WebKit2.NavigationType = types.SimpleNamespace(LINK_CLICKED="link", OTHER="other")
opened = []; repo.Gio.AppInfo = types.SimpleNamespace(launch_default_for_uri=lambda uri, _c: opened.append(uri))
def going(uri, how="other", kind="nav"):
    stopped = []; opened.clear()
    navigation = types.SimpleNamespace(get_request=lambda: types.SimpleNamespace(get_uri=lambda: uri), get_navigation_type=lambda: how)
    taken = app._on_decide_policy(app.web_view, types.SimpleNamespace(get_navigation_action=lambda: navigation, ignore=lambda: stopped.append(1)), kind)
    return taken, bool(stopped), list(opened)
assert going("http://127.0.0.1:4999/client/a") == (False, False, [])
for uri in ("https://evil.example/", "http://127.0.0.1:5000/", "file:///etc/passwd", "data:text/html,x", "http://127.0.0.1:99999/", ""): assert going(uri) == (True, True, []), uri
assert going("https://www.metoffice.gov.uk/", "link") == (True, True, ["https://www.metoffice.gov.uk/"]) and going("https://www.metoffice.gov.uk/", "link", "new")[2]
assert going("file:///etc/passwd", "link") == (True, True, []), "a link opens websites only"
loads = []; app._on_page_terminated(types.SimpleNamespace(load_uri=loads.append), None); assert timers[-1]() is False and loads == ["http://127.0.0.1:4999"]
print("ok")
`;
  assert.equal(execFileSync('python3', ['-c', script], { encoding: 'utf8' }).trim(), 'ok');
});

test('native shell seeds notification permission for its own origin so restored desktop alerts still notify after restart', () => {
  const shell = readFileSync(new URL('../stormtrace_app.py', import.meta.url), 'utf8');
  assert.match(shell, /web_context\.connect\(\s*"initialize-notification-permissions",\s*self\._on_initialize_notification_permissions/);
  assert.match(shell, /SecurityOrigin\.new_for_uri\(self\.app_url\)\s*\n\s*web_context\.initialize_notification_permissions\(\[origin\], \[\]\)/);
});

test('V1 application receives normalized live/backfill data and persists source revisions end to end', async () => {
  const idb = new IDBFactory();
  const app = loadApp({ indexedDB: idb, keyRange: IDBKeyRange, fetch: async () => ({ ok: true, json: async () => ({ configured: true, fetchedAt: 1800000000000, flashes: [{ id: 'provider:historic', time: 1799999999000, lat: 51, lon: -1, polarity: 0, deviation: 0 }], health: { freshness: 'fresh' } }) }) });
  await app.initializeRevisionHistory();
  // The satellites have watched this place since five minutes ago, so a later record from the key is not counted again.
  const cell = { id: 'cell:meteosat:1:1:1', satellite: 'meteosat', time: app.now() - 300000, latest: app.now(), lat: 51, lon: -1, flashes: 3, provenance: C.provenance(C.getSource('meteosat-li'), { fetchedAt: app.now(), upstreamId: 'frame', observedAt: app.now() }) };
  app.ingestStrikes([cell], false, false); await app.loadProviderHistory(); assert.equal(app.state.strikes.size, 1);
  app.state.strikes.delete(cell.id); await app.loadProviderHistory();
  await app.persistRevisions([...app.state.strikes.values()]);
  const live = await app.state.revisionHistory.revisions('meteosat-li', cell.id);
  const backfill = await app.state.revisionHistory.revisions('lightning-history', 'provider:historic');
  assert.equal(live.length, 0, 'storm cells have an archive of their own');
  assert.equal(backfill.length, 1); assert.equal(backfill[0].event.provenance.upstreamId, 'historic'); assert.equal(backfill[0].event.provenance.fetchedAt, app.now());
  app.state.revisionHistory.storage.close();
});

test('routine retention opens no write transactions for unchanged or unrelated rows', async () => {
  const storage = await P.IndexedDBStorageAdapter.open(new IDBFactory());
  const history = new C.RevisionHistory(storage, { now: () => 140 });
  await history.record(warning());
  let writes = 0;
  const update = storage.update.bind(storage);
  storage.update = (...args) => { writes++; return update(...args); };
  assert.equal(await history.retain({ before: 1000, provider: 'lightningmaps', keepLatest: false, maxEvents: 0 }), 0);
  assert.equal(await history.retain({ before: 0, provider: source.id, keepLatest: false, maxEvents: 30000 }), 0);
  assert.equal(await history.retain({ before: 1000, provider: source.id, keepLatest: true }), 0);
  assert.equal(writes, 0);
  assert.equal(await history.retain({ before: 1000, provider: source.id, keepLatest: false }), 1);
  assert.equal(writes, 1);
  assert.deepEqual(await storage.entries(), []);
  storage.close();
});

test('retention rechecks an expired candidate atomically after a concurrent revision', async () => {
  const storage = await P.IndexedDBStorageAdapter.open(new IDBFactory());
  let now = 140;
  const history = new C.RevisionHistory(storage, { now: () => now });
  await history.record(warning());
  const entries = storage.entries.bind(storage);
  let injected = false;
  storage.entries = async () => {
    const snapshot = await entries();
    if (!injected) {
      injected = true; now = 300;
      await history.record({ ...warning(), updatedAt: 250 });
    }
    return snapshot;
  };
  assert.equal(await history.retain({ before: 200, provider: source.id, keepLatest: false }), 1);
  const kept = await history.revisions(source.id, 'w1');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].event.updatedAt, 250);
  storage.close();
});

test('bulk revision entries pair ordered keys with detached values without cursor traversal', async () => {
  const storage = await P.IndexedDBStorageAdapter.open(new IDBFactory());
  const previousRange = globalThis.IDBKeyRange;
  globalThis.IDBKeyRange = IDBKeyRange;
  for (let i = 0; i < 600; i++) await storage.update(`m${String(i).padStart(3, '0')}`, () => ({ provider: 'test', value: i }));
  await storage.update('z', () => ({ provider: 'test', value: 2 }));
  await storage.update('a', () => ({ provider: 'test', value: 1 }));
  const transaction = storage.db.transaction.bind(storage.db);
  storage.db.transaction = (...args) => {
    const tx = transaction(...args), objectStore = tx.objectStore.bind(tx);
    tx.objectStore = (...names) => {
      const store = objectStore(...names);
      store.openCursor = () => { throw new Error('per-row cursor traversal'); };
      return store;
    };
    return tx;
  };
  const entries = await storage.entries();
  assert.equal(entries.length, 602);
  assert.deepEqual(entries[0], ['a', { provider: 'test', value: 1 }]);
  assert.deepEqual(entries.at(-1), ['z', { provider: 'test', value: 2 }]);
  for (let i = 0; i < 600; i++) assert.deepEqual(entries[i + 1], [`m${String(i).padStart(3, '0')}`, { provider: 'test', value: i }]);
  entries[0][1].value = 99;
  assert.equal((await storage.get('a')).value, 1);
  globalThis.IDBKeyRange = previousRange;
  storage.close();
});
