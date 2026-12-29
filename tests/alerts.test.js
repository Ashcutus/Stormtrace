import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import vm from 'node:vm';
import C from '../core/index.js';
import '../client/presentation.js';
import '../client/warnings.js';
import '../client/public-hazards.js';
import '../client/floods.js';
import '../client/earthquakes.js';
import '../client/warning-map.js';
import '../client/hazard-alerts.js';
import { createStormtraceServer } from '../server.js';
import { sanitizeBarStatus, currentBarAlert, BAR_ALERT_MAX_MS } from '../platform/bar-status.js';

const A = globalThis.StormtraceHazardAlerts;
const now = Date.parse('2026-10-21T20:00:00Z');
const home = { lat: 50.4, lon: -4.1 }; // Plymouth
const square = (west, south, east, north) => ({ type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] });
const warning = (id, badge, geometry, validTo = now + 3600000) => ({ id, geometry, observedAt: now - 60000, validFrom: now, validTo, domainPayload: { badge, title: 'WIND' } });

test('only amber and red, unexpired warning areas containing the point match, most severe first', () => {
  const records = [warning('y', 'YELLOW', square(-6, 49, -2, 52)), warning('a', 'AMBER', square(-6, 49, -2, 52)), warning('r', 'RED', square(-5, 50, -3, 51)), warning('far', 'RED', square(0, 51, 1, 52)), warning('old', 'RED', square(-6, 49, -2, 52), now - 1)];
  const matches = A.warningMatches(records, home, now).sort((x, y) => x.rank - y.rank);
  assert.deepEqual(matches.map((m) => m.id), ['r', 'a']);
  assert.match(matches[0].title, /^Red weather warning at your location/);
  assert.match(matches[1].body, /Met Office: wind warning until .* UK local/);
});

test('flood alerts need an active warning (level 1 or 2) whose published area contains the point', () => {
  const flood = (id, level, areaId) => ({ id, domainPayload: { status: 'ACTIVE', level, areaId, classification: level === 1 ? 'Severe Flood Warning' : level === 2 ? 'Flood Warning' : 'Flood Alert', headline: 'River Tamar at Gunnislake', sourceTimes: { reviewed: '2026-10-21T19:00:00' } } });
  const areas = new Map([['inside', [square(-5, 50, -3, 51)]], ['outside', [square(0, 51, 1, 52)]]]);
  const matches = A.floodMatches([flood('w', 2, 'inside'), flood('alert', 3, 'inside'), flood('away', 1, 'outside'), flood('nogeometry', 1, 'missing')], areas, home);
  assert.deepEqual(matches.map((m) => m.id), ['w']);
  assert.match(matches[0].title, /^Flood Warning at your location/);
});

test('earthquake alerts respect magnitude, radius, unknown magnitude and the past day', () => {
  const quake = (id, magnitude, lon, lat, observedAt = now - 3600000) => ({ id, observedAt, geometry: { type: 'Point', coordinates: [lon, lat] }, domainPayload: { magnitude, place: 'Test place' } });
  const settings = A.readSettings({ quakes: true, quakeMagnitude: 5, quakeRadiusMiles: 300 });
  const matches = A.quakeMatches([quake('near', 5.4, -3, 51), quake('small', 4.2, -3, 51), quake('far', 7, 140, 35), quake('unknown', null, -3, 51), quake('old', 6, -3, 51, now - 2 * 86400000)], home, settings, now);
  assert.deepEqual(matches.map((m) => m.id), ['near']);
  assert.match(matches[0].title, /^M 5.4 earthquake \d+ miles away$/);
  assert.match(matches[0].body, /^USGS: Test place, \d+ \w+,? .*\d\d:\d\d .+\. Preliminary details can change/, 'it can be hours old, so the alert says when it was');
  assert.deepEqual(A.readSettings({ quakeMagnitude: 9, quakeRadiusMiles: -1, warnings: 'yes' }), { warnings: false, floods: false, quakes: false, storms: false, quakeMagnitude: 5, quakeRadiusMiles: 300 });
});

test('checks notify each source revision once across restarts, keep matches through a failed retrieval, and stay off in demo or without a location', async () => {
  const esri = { configured: true, records: [], observations: [], health: { ...C.health(300000), available: true, lastSuccessfulFetch: now } };
  const geometry = square(-6, 49, -2, 52);
  esri.records.push({ id: 'metoffice-warnings-esri:1', provider: 'metoffice-warnings-esri', kind: 'warning', sourceAuthority: 'Met Office', observedAt: now - 60000, updatedAt: null, validFrom: now, validTo: now + 3600000, geometry,
    sourceSeverity: { level: 'AMBER' }, displayPriority: 'high', provenance: { provider: 'metoffice-warnings-esri', sourceAuthority: 'Met Office', upstreamId: '1', fetchedAt: now, observedAt: now - 60000, updatedAt: null, transformations: [] },
    domainPayload: { title: 'WIND', badge: 'AMBER', url: 'https://weather.metoffice.gov.uk/warnings-and-advice/uk-warnings', body: 'Storm', instruction: '', mode: 'warning', details: [], headline: 'Damaging winds', whatToExpect: 'Disruption' } });
  let fail = false, calls = 0; const stored = {}; const delivered = [];
  const storage = { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } };
  const fetcher = async (url) => { calls++; if (fail) throw new Error('offline'); assert.equal(url, '/api/hazards?source=metoffice-warnings-esri'); return { ok: true, json: async () => esri }; };
  const make = (options = {}) => A.create({ fetch: fetcher, now: () => now, getLocation: () => home, getSettings: () => ({ warnings: true }), notify: (m) => { delivered.push(m.key); return true; }, storage, ...options });
  let alerts = make();
  try { globalThis.StormtraceWarningMap.valid(esri); } catch (error) { assert.fail('fixture must satisfy the warning-map validator: ' + error.message); }
  await alerts.check();
  assert.equal(alerts.state.matches.length, 1); assert.equal(delivered.length, 1);
  await alerts.check(); assert.equal(delivered.length, 1, 'same revision is not notified twice');
  alerts = make(); await alerts.check(); assert.equal(delivered.length, 1, 'remembered across a restart');
  fail = true; await alerts.check();
  assert.equal(alerts.state.matches.length, 1, 'a failed retrieval keeps the last known match'); assert.equal(alerts.state.status.warning.error, true);
  const before = calls;
  await make({ demo: true }).check(); await make({ getLocation: () => null }).check(); await make({ getSettings: () => ({}) }).check();
  assert.equal(calls, before, 'demo, missing location and disabled alerts make no requests');
});

test('an earthquake that gets another ID at USGS is announced once', async () => {
  const time = now - 3600000, delivered = [], stored = {};
  const quake = (id, ids) => ({ id, provider: 'usgs', kind: 'earthquake', sourceAuthority: 'USGS', observedAt: time, updatedAt: time, geometry: { type: 'Point', coordinates: [-3, 51, 10] }, sourceSeverity: null, displayPriority: 'normal',
    provenance: { provider: 'usgs', sourceAuthority: 'USGS', upstreamId: id, fetchedAt: now, observedAt: time, updatedAt: time, transformations: [] },
    domainPayload: { magnitude: 5.4, magnitudeType: 'mb', depthKm: 10, status: 'reviewed', place: 'Test place', url: `https://earthquake.usgs.gov/earthquakes/eventpage/${id}`, network: 'us', sourceCode: '1', sourceFields: { ids } } });
  let records = [];
  const alerts = () => A.create({ now: () => now, getLocation: () => home, getSettings: () => ({ quakes: true }), notify: (match) => { delivered.push(match.id); return true; }, storage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } },
    fetch: async () => ({ ok: true, json: async () => ({ configured: true, records, observations: [], health: { ...C.health(60000), available: true, lastSuccessfulFetch: now } }) }) });
  const step = async (...next) => { records = next; await alerts().check(); return [...delivered]; };
  assert.deepEqual(await step(quake('ak1', ',ak1,')), ['ak1']);
  assert.deepEqual(await step(quake('us1', ',ak1,us1,')), ['ak1'], 'another network took over');
  assert.deepEqual(await step(quake('at1', ',us1,at1,')), ['ak1'], 'and another, without the first ID');
  assert.deepEqual(await step(quake('at1', ',at1,'), quake('nc9', ',nc9,')), ['ak1', 'nc9'], 'a different one is news');
  for (const odd of [null, 5, ',,', '<b>']) assert.deepEqual(await step(quake('nc9', odd)), ['ak1', 'nc9']);
});

test('bar alerts are bounded, expire on their own and reject unknown kinds', () => {
  const ok = sanitizeBarStatus({ alert: { kind: 'lightning', title: 'Lightning\nwithin 20 miles', until: now + 60000 } }, now);
  assert.deepEqual(ok, { kind: 'lightning', title: 'Lightning within 20 miles', until: now + 60000 });
  assert.deepEqual(currentBarAlert(ok, now), { kind: 'lightning', title: 'Lightning within 20 miles' });
  assert.equal(currentBarAlert(ok, now + 60000), null);
  assert.equal(sanitizeBarStatus({ alert: null }, now), null);
  for (const bad of [{ alert: { kind: 'other', until: now + 1 } }, { alert: { kind: 'flood', until: now - 1 } }, { alert: { kind: 'flood', until: now + BAR_ALERT_MAX_MS + 1 } }, {}]) assert.throws(() => sanitizeBarStatus(bad, now));
  assert.equal(sanitizeBarStatus({ alert: { kind: 'warning', title: 'x'.repeat(400), until: now + 1 } }, now).title.length, 140);
});

const request = (port, path, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => { let data = ''; res.on('data', (c) => { data += c; }); res.on('end', () => resolve({ status: res.statusCode, data })); });
  req.on('error', reject); if (body) req.write(body); req.end();
});

test('both servers accept same-origin bar status, expose it through health and reject foreign origins', async (context) => {
  const make = (id) => ({ id, health: {}, frames: async () => ({ records: [] }), image: async () => Buffer.from('') });
  const server = createStormtraceServer({ radarProvider: make('metoffice-radar'), publicRadarProviders: {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); context.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port, body = JSON.stringify({ alert: { kind: 'flood', title: 'Flood Warning at your location', until: Date.now() + 60000 } });
  assert.equal((await request(port, '/api/bar-status', { method: 'POST', body, headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await request(port, '/api/bar-status', { method: 'POST', body, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await request(port, '/api/bar-status', { method: 'POST', body, headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` } })).status, 200);
  assert.deepEqual(JSON.parse((await request(port, '/api/health')).data).alert, { kind: 'flood', title: 'Flood Warning at your location' });
  await request(port, '/api/bar-status', { method: 'POST', body: JSON.stringify({ alert: null }), headers: { 'Content-Type': 'application/json' } });
  assert.equal(JSON.parse((await request(port, '/api/health')).data).alert, null);
  assert.equal(execFileSync('python3', ['-c', `
import json,threading,time,urllib.request,urllib.error,server
http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler);threading.Thread(target=http.serve_forever,daemon=True).start()
base='http://127.0.0.1:'+str(http.server_port)
def post(body,headers):
 req=urllib.request.Request(base+'/api/bar-status',data=json.dumps(body).encode(),headers=headers,method='POST')
 try:
  with urllib.request.urlopen(req) as r:return r.status
 except urllib.error.HTTPError as e:return e.code
alert={'alert':{'kind':'flood','title':'Flood Warning at your location','until':int(time.time()*1000)+60000}}
assert post(alert,{'Content-Type':'application/json','Origin':'https://evil.example'})==403
assert post(alert,{'Content-Type':'text/plain'})==415
assert post({'alert':{'kind':'other','until':int(time.time()*1000)+1000}},{'Content-Type':'application/json'})==400
assert post(alert,{'Content-Type':'application/json'})==200
with urllib.request.urlopen(base+'/api/health') as r:assert json.load(r)['alert']=={'kind':'flood','title':'Flood Warning at your location'}
assert post({'alert':None},{'Content-Type':'application/json'})==200
with urllib.request.urlopen(base+'/api/health') as r:assert json.load(r)['alert'] is None
http.shutdown();http.server_close();print('ok')
`], { encoding: 'utf8' }).trim(), 'ok');
});

test('the bar widget reads only known alert kinds from health and ignores anything else', () => {
  const qml = readFileSync(new URL('../BarWidget.qml', import.meta.url), 'utf8');
  const code = qml.match(/  function alertFrom\(output\) \{[\s\S]*?\n  \}/)[0];
  const context = vm.createContext({}); vm.runInContext(code, context);
  assert.equal(JSON.stringify(context.alertFrom(JSON.stringify({ alert: { kind: 'lightning', title: 'Lightning within 20 miles' } }))), JSON.stringify({ kind: 'lightning', title: 'Lightning within 20 miles' }));
  for (const text of ['invalid', '{}', JSON.stringify({ alert: { kind: 'other' } }), JSON.stringify({ alert: null })]) assert.equal(context.alertFrom(text).kind, '');
  assert.ok(qml.includes('dimmed: !root.serverReady') && qml.includes('active: root.serverReady && root.alertKind !== ""'), 'urgent colour is reserved for alerts');
});

test('a slow flood check does not hold back a red warning, and failing areas go to the back of the queue', async () => {
  const saved = [globalThis.StormtraceFloods.validBatch, globalThis.StormtraceWarningMap.valid], told = [], asked = []; let hang = true, release = [];
  const flood = (index) => ({ id: `f${index}`, domainPayload: { status: 'ACTIVE', level: 2, classification: 'Flood warning', headline: 'River', areaId: `area${index}`, sourceTimes: {} } });
  const red = { id: 'w1', geometry: square(-5, 50, -3, 51), observedAt: now - 1000, validTo: now + 3600000, domainPayload: { badge: 'RED', title: 'WIND', version: '1' } };
  try {
    globalThis.StormtraceFloods.validBatch = globalThis.StormtraceWarningMap.valid = (batch) => batch;
    const store = {}, alerts = A.create({ now: () => now, getLocation: () => home, getSettings: () => ({ floods: true, warnings: true }), notify: (match) => { told.push(match.id); return true; }, storage: { getItem: (key) => store[key] ?? null, setItem: (key, value) => { store[key] = value; } }, fetch: async (url) => {
      if (url === '/api/floods') return { ok: true, json: async () => ({ records: Array.from({ length: 120 }, (_, index) => flood(index)) }) };
      if (url.startsWith('/api/hazards')) return { ok: true, json: async () => ({ records: [red] }) };
      asked.push(decodeURIComponent(url.split('id=')[1])); if (hang) await new Promise((resolve) => release.push(resolve)); throw new Error('offline');
    } });
    const checking = alerts.check(); await new Promise(setImmediate);
    assert.deepEqual(told, ['w1'], 'told while the flood areas are still loading'); assert.equal(alerts.state.checking, true);
    hang = false; release.forEach((go) => go()); await checking; assert.equal(asked.length, 100);
    red.domainPayload.version = '2'; red.validTo += 7200000; asked.length = 0; await alerts.check();
    assert.deepEqual(told, ['w1', 'w1'], 'an extended warning is news'); assert.equal(asked[0], 'area100', 'the ones never asked for come first');
    await alerts.check(); assert.equal(told.length, 2);
  } finally { [globalThis.StormtraceFloods.validBatch, globalThis.StormtraceWarningMap.valid] = saved; }
});

test('when a source is offline its last records are matched again for the place and time of the moment', async () => {
  const saved = globalThis.StormtraceWarningMap.valid; let clock = now, place = home, offline = false;
  const red = { id: 'w1', geometry: square(-5, 50, -3, 51), observedAt: now - 1000, validTo: now + 3600000, domainPayload: { badge: 'RED', title: 'WIND' } };
  try {
    globalThis.StormtraceWarningMap.valid = (batch) => batch;
    const alerts = A.create({ now: () => clock, getLocation: () => place, getSettings: () => ({ warnings: true }), notify: () => true, storage: { getItem: () => null, setItem() {} }, fetch: async () => { if (offline) throw new Error('offline'); return { ok: true, json: async () => ({ records: [red] }) }; } });
    await alerts.check(); assert.equal(alerts.state.matches.length, 1);
    offline = true; await alerts.check(); assert.equal(alerts.state.matches.length, 1, 'still in force'); assert.equal(alerts.state.status.warning.error, true);
    place = { lat: 51.5, lon: -0.12 }; await alerts.check(); assert.equal(alerts.state.matches.length, 0, 'not where you are now');
    place = home; clock += 2 * 3600000; await alerts.check(); assert.equal(alerts.state.matches.length, 0, 'over');
  } finally { globalThis.StormtraceWarningMap.valid = saved; }
});

test('a widespread flood is checked to the end, severe warnings first, and says what is still to come', async () => {
  const saved = globalThis.StormtraceFloods.validBatch, asked = [], timers = [];
  const realTimeout = globalThis.setTimeout;
  const flood = (index, level) => ({ id: `f${index}`, domainPayload: { status: 'ACTIVE', level, classification: 'Flood warning', headline: 'River', areaId: `area${index}`, sourceTimes: {} } });
  // The one that covers home is the 150th in the list.
  const records = Array.from({ length: 160 }, (_, index) => flood(index, index === 159 ? 1 : 2));
  try {
    globalThis.StormtraceFloods.validBatch = (batch) => batch;
    globalThis.setTimeout = (run, delay) => { timers.push({ run, delay }); return timers.length; };
    const alerts = A.create({ now: () => now, getLocation: () => home, getSettings: () => ({ floods: true }), notify: () => true, storage: { getItem: () => null, setItem() {} }, fetch: async (url) => {
      if (url === '/api/floods') return { ok: true, json: async () => ({ records }) };
      const id = decodeURIComponent(url.split('id=')[1]); asked.push(id);
      return { ok: true, json: async () => ({ features: [{ geometry: id === 'area149' ? square(-5, 50, -3, 51) : square(0, 51, 1, 52) }] }) };
    } });
    await alerts.start();
    assert.equal(asked.length, 100); assert.equal(asked[0], 'area159', 'the severe one first');
    assert.equal(alerts.state.status.flood.unchecked, 60); assert.equal(alerts.state.matches.length, 0);
    const next = timers.find((timer) => timer.delay === 60000); assert.ok(next, 'the rest follow within a minute');
    globalThis.document = { hidden: true };
    await next.run();
    assert.equal(asked.length, 160); assert.equal(new Set(asked).size, 160); assert.equal(alerts.state.status.flood.unchecked, 0);
    assert.deepEqual(alerts.state.matches.map((match) => match.id), ['f149']);
    await timers.find((timer) => timer.delay === 300000).run(); assert.equal(asked.length, 160, 'outlines are kept');
    alerts.stop();
  } finally { globalThis.StormtraceFloods.validBatch = saved; globalThis.setTimeout = realTimeout; delete globalThis.document; }
});

test('the bar card shows only what the service says, bounded, and who is watching', () => {
  const qml = readFileSync(new URL('../BarWidget.qml', import.meta.url), 'utf8'), card = readFileSync(new URL('../BarCard.qml', import.meta.url), 'utf8');
  const context = vm.createContext({}); for (const name of ['glanceFrom', 'watchFrom']) vm.runInContext(qml.match(new RegExp(`  function ${name}\\(output\\) \\{[\\s\\S]*?\\n  \\}`))[0], context);
  const read = (value) => JSON.parse(JSON.stringify(context.glanceFrom(typeof value === 'string' ? value : JSON.stringify({ glance: value }))));
  assert.deepEqual(read([{ id: 'lightning', title: 'No lightning nearby', detail: 'None', urgent: false }, { id: 'x' }, null, { id: 'flood', title: 'y'.repeat(500), detail: 5, urgent: 'yes' }]),
    [{ id: 'lightning', title: 'No lightning nearby', detail: 'None', urgent: false }, { id: 'flood', title: 'y'.repeat(140), detail: '', urgent: false }]);
  assert.equal(read(Array.from({ length: 50 }, () => ({ id: 'rain', title: 'a' }))).length, 10);
  for (const value of ['invalid', '{}', null, 'null', '{"glance":{}}']) assert.deepEqual(read(value), []);
  assert.deepEqual(['window', 'background', 'other'].map((mode) => context.watchFrom(JSON.stringify({ watch: { mode } }))), ['window', 'background', 'off']); assert.equal(context.watchFrom('{}'), 'off');
  // Text from the sources must never be drawn as markup.
  assert.equal(card.match(/^\s*Text \{/gm).length, card.match(/textFormat: Text\.PlainText/g).length);
  for (const id of ['place', 'lightning', 'storm', 'rain', 'warning', 'flood', 'earthquake', 'clear', 'failed']) assert.match(card, new RegExp(`\\b${id}: "`), id);
});


const world = (provider, badge, extra = {}, payload = {}) => ({ id: `${provider}:${badge}:${JSON.stringify([extra, payload])}`, provider, displayPriority: 'high', observedAt: now - 60000, validFrom: now - 60000, validTo: now + 3600000, geometry: square(-6, 49, -2, 52), ...extra,
  domainPayload: { badge, event: 'Winter Storm Warning', authority: 'NWS Upton NY', major: true, ...payload } });

test('severe warnings of other countries match by area, keep the official name, and a reissue is not news', () => {
  const match = (...records) => A.worldWarningMatches(records, home, now);
  const [us] = match(world('nws-warnings', 'WARNING', { displayPriority: 'urgent' }));
  assert.equal(us.title, 'Winter Storm Warning at your location'); assert.match(us.body, /^NWS Upton NY: Winter Storm Warning until \d/); assert.equal(us.rank, 0);
  const [canada] = match(world('eccc-warnings', 'ORANGE', { validFrom: now + 600000 }, { event: 'snowfall warning', authority: 'Environment and Climate Change Canada' }));
  assert.equal(canada.title, 'Orange weather warning at your location'); assert.match(canada.body, /^Environment and Climate Change Canada: snowfall warning from .+ until /);
  const [europe] = match(world('meteoalarm-warnings', 'RED', {}, { event: 'violent storm gusts', authority: 'EUMETNET' }));
  assert.match(europe.body, /^EUMETNET – MeteoAlarm: violent storm gusts until .+ Issued /); assert.equal(europe.rank, 0);
  assert.equal(match(world('nws-warnings', 'WATCH', {}, { major: false }), world('nws-warnings', 'WARNING', { validTo: now }), world('nws-warnings', 'WARNING', { geometry: null }), world('nws-warnings', 'WARNING', { geometry: square(0, 51, 1, 52) })).length, 0);
  const again = match(world('nws-warnings', 'WARNING', { displayPriority: 'urgent', observedAt: now - 1000 }))[0], longer = match(world('nws-warnings', 'WARNING', { validTo: now + 7200000 }))[0];
  assert.equal(again.key, us.key); assert.notEqual(longer.key, us.key);
  // The same kind of warning somewhere else, or from another country's service, is another warning.
  const record = world('nws-warnings', 'WARNING'), key = (point, source) => A.worldWarningMatches([record], point, now, source)[0].key;
  assert.equal(key({ lat: 50.4, lon: -4.1 }), key({ lat: 50.3, lon: -4.2 })); assert.notEqual(key({ lat: 50.4, lon: -4.1 }), key({ lat: 51.6, lon: -4.1 })); assert.notEqual(key(home, 'meteoalarm-spain'), key(home, 'meteoalarm-france'));
  const numbered = (tracking, id) => match(world('nws-warnings', 'WARNING', { id }, { tracking }))[0].key;
  assert.equal(numbered('KOKX.FF.W.0012', 'a'), numbered('KOKX.FF.W.0012', 'b')); assert.notEqual(numbered('KOKX.FF.W.0012', 'a'), numbered('KOKX.FF.W.0013', 'a'));
});

test('near a border every source is asked, one failure is said, and warnings without an area are counted', async () => {
  let place = { lat: 42.35, lon: -83.05 }, fail = ''; const asked = [], told = []; // Detroit, with Canada across the river
  const here = square(-84, 42, -82, 43), batches = { 'nws-warnings': { records: [world('nws-warnings', 'WARNING', { geometry: here }), world('nws-warnings', 'WARNING', { geometry: here, id: 'twin' }), world('nws-warnings', 'WARNING', { geometry: null, validTo: now + 9000000 })], components: [{ id: 'entries', unreadable: 2, error: { code: 'malformed' } }] }, 'eccc-warnings': { records: [] } };
  const alerts = C.HazardAlerts.create({ now: () => now, getLocation: () => place, getSettings: () => ({ warnings: true, floods: true }), notify: (match) => { told.push(match.title); return true; }, sources: { warnings: async (id) => { asked.push(id); if (id === fail) throw new Error('offline'); return batches[id]; } } });
  await alerts.check(); assert.deepEqual(asked, ['nws-warnings', 'eccc-warnings']); assert.equal(told.length, 1, 'two zones of one warning are one alert'); assert.equal(alerts.state.matches.length, 1);
  assert.deepEqual(alerts.state.status, { warning: { checkedAt: now, error: false, count: 2, sources: asked.slice(0, 2), unplaced: 1, unreadable: 2 }, flood: { uncovered: true } });
  const glance = () => C.glanceLines({ place, radiusMiles: 20, now, lightning: { covered: true, state: 'watching', closest: null }, hazards: [], hazardStatus: alerts.state.status }).slice(1);
  assert.deepEqual(glance().map((line) => line.title), ['No hazard alerts found for you', 'No flood warnings from Stormtrace here']);
  assert.equal(glance()[0].detail, 'Checked severe weather warnings (US National Weather Service, Environment and Climate Change Canada) just now. 1 severe warning has no usable map area. 2 entries could not be read');
  fail = 'eccc-warnings'; await alerts.check(); assert.equal(alerts.state.status.warning.error, true); assert.equal(alerts.state.matches.length, 1);
  assert.match(glance()[0].title, /^Could not check severe weather warnings/);
  assert.ok(C.glanceLines({ place, radiusMiles: 20, now, lightning: { covered: false }, hazards: alerts.state.matches, hazardStatus: alerts.state.status }).some((line) => /^Could not check/.test(line.title)), 'also next to a warning from the other country');
  place = { lat: -10, lon: -50 }; await alerts.check(); assert.deepEqual(alerts.state.status.warning, { uncovered: true }); assert.equal(alerts.state.matches.length, 0);
  assert.equal(C.warningAuthorities(['meteoalarm-austria', 'meteoalarm-germany']), 'MeteoAlarm Austria, Germany');
});

test('warnings whose areas are still missing are looked at again after a minute', async () => {
  const timers = new Map(), told = []; let id = 0, partial = true;
  const record = (geometry) => world('nws-warnings', 'WARNING', { geometry, validFrom: now - 1000, validTo: now + 3600000 });
  const alerts = C.HazardAlerts.create({ now: () => now, getLocation: () => ({ lat: 40, lon: -84 }), getSettings: () => ({ warnings: true }), notify: (match) => { told.push(match.title); return true; },
    setTimer: (task, ms) => { timers.set(id += 1, { task, ms }); return id; }, clearTimer: (key) => timers.delete(key),
    sources: { warnings: async () => partial ? { records: [record(null)], partial: true } : { records: [record(square(-85, 39, -83, 41))] } } });
  await alerts.start(); assert.deepEqual([...timers.values()].map(({ ms }) => ms).sort((a, b) => a - b), [60000, 300000]); assert.equal(alerts.state.status.warning.unplaced, 1); assert.equal(told.length, 0);
  partial = false; await [...timers.values()].find(({ ms }) => ms === 60000).task(); assert.equal(told.length, 1); assert.deepEqual([...timers.values()].map(({ ms }) => ms), [300000]); alerts.stop();
});

test('an earthquake that is in the list under two IDs is told once', async () => {
  const time = now - 60000, source = C.getSource('usgs'), stored = new Map(), told = [];
  const quake = (id) => C.event({ id, kind: 'earthquake', provider: 'usgs', sourceAuthority: source.authority, observedAt: time, updatedAt: time, geometry: { type: 'Point', coordinates: [-1, 51] }, provenance: C.provenance(source, { fetchedAt: now, observedAt: time, updatedAt: time }),
    domainPayload: { magnitude: 5.3, depthKm: null, status: 'reviewed', network: 'us', url: `https://earthquake.usgs.gov/earthquakes/eventpage/${id}`, sourceFields: { ids: ',us1,nc1,' } } });
  const alerts = globalThis.StormtraceHazardAlerts.create({ now: () => now, getLocation: () => ({ lat: 51, lon: -1 }), getSettings: () => ({ quakes: true }), storage: { getItem: (key) => stored.get(key), setItem: (key, value) => stored.set(key, value) }, notify: (match) => { told.push(match.id); return true; },
    fetch: async () => ({ ok: true, json: async () => ({ configured: true, records: [quake('us1'), quake('nc1')], observations: [], health: { ...C.health(60000), available: true, lastSuccessfulFetch: now } }) }) });
  await alerts.check(); assert.equal(alerts.state.status.earthquake.error, false); assert.equal(told.length, 1); await alerts.check(); assert.equal(told.length, 1);
});

test('a flood warning whose area is still being looked up is never passed over, not even for a moment', async () => {
  const valid = globalThis.StormtraceFloods.validBatch, seen = []; globalThis.StormtraceFloods.validBatch = (value) => value;
  try {
    const record = { id: 'f1', domainPayload: { status: 'ACTIVE', level: 1, classification: 'Severe flood warning', headline: 'River', areaId: 'area1', sourceTimes: {} } };
    const alerts = A.create({ now: () => now, getLocation: () => home, getSettings: () => ({ floods: true }), notify: () => true, storage: { getItem: () => null, setItem() {} }, onChange: (state) => { if (state.status.flood) seen.push([state.status.flood.count, state.status.flood.unchecked]); },
      fetch: async (url) => ({ ok: true, json: async () => url === '/api/floods' ? { records: [record] } : { features: [{ geometry: square(-5, 50, -3, 51) }] } }) });
    await alerts.check(); assert.deepEqual(seen[0], [0, 1]); assert.deepEqual(seen.at(-1), [1, 0]);
  } finally { globalThis.StormtraceFloods.validBatch = valid; }
});
