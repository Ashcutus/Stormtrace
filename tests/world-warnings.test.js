import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import C from '../core/index.js';
import { PUBLIC_HAZARD_IDS, PublicHazardProvider, validateHazards } from '../providers/public-hazards.js';
import { createStormtraceServer } from '../server.js';
import '../client/presentation.js';
import '../client/warnings.js';

const now = Date.parse('2026-12-28T19:35:30Z');
const fixture = name => readFileSync(new URL('fixtures/world-warnings/' + name, import.meta.url), 'utf8');
const json = name => JSON.parse(fixture(name + '.json'));
const python = (script, input = {}) => JSON.parse(execFileSync('python3', ['-c', script], {
  input: JSON.stringify(input), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']
}));
const normalize = (id, raw) => python(`
import json,sys
from providers.public_hazards import normalize
v=json.load(sys.stdin)
print(json.dumps(normalize(v['id'],v['raw'],v['now'])))
`, { id, raw, now });

test('country outlines route saved coordinates and include neighbouring sources', () => {
  const places = [
    [51.507, -0.128, 'metoffice-warnings-esri'], [54.597, -5.93, 'metoffice-warnings-esri'],
    [53.35, -6.26, 'meteoalarm-ireland'], [40.71, -74, 'nws-warnings'],
    [61.22, -149.9, 'nws-warnings'], [21.31, -157.86, 'nws-warnings'],
    [43.65, -79.38, 'eccc-warnings'], [59.91, 10.75, 'meteoalarm-norway'],
    [48.58, 7.75, 'meteoalarm-france', 'meteoalarm-germany'], [35.68, 139.69],
    [51.88, -176.65, 'nws-warnings'], [52.9, 173.1, 'nws-warnings'], [13.45, 144.75, 'nws-warnings'], [18.46, -66.1, 'nws-warnings'],
    [28.29, -16.62, 'meteoalarm-spain'], [38.72, -27.22, 'meteoalarm-portugal'],
    [32.75, -17, 'meteoalarm-portugal'],
    // Places that country boxes get wrong: missed, or taken for a neighbour.
    [48.38, -89.25, 'eccc-warnings'], [45.41, -75.7, 'eccc-warnings'], [49.25, -123.12, 'eccc-warnings'], [41.92, 8.74, 'meteoalarm-france'], [35.29, -2.94, 'meteoalarm-spain'],
    [48.14, 11.58, 'meteoalarm-germany'], [41.39, 2.16, 'meteoalarm-spain'], [59.33, 18.07, 'meteoalarm-sweden'], [60.17, 24.94, 'meteoalarm-finland'], [49.92, -6.3, 'metoffice-warnings-esri'],
    [41.01, 28.95], [36.82, 10.17], [19.43, -99.13], [25.06, -77.34], [59.94, 30.31]
  ];
  for (const [lat, lon, first, second] of places) {
    const ids = C.warningSourcesFor(lat, lon);
    if (first) assert.equal(ids[0], first, String([lat, lon]));
    else assert.deepEqual(ids, []);
    if (second) assert.ok(ids.includes(second));
  }
  assert.deepEqual(C.warningSourcesFor('51', 0), []);
  assert.deepEqual(C.warningSourcesFor(91, 0), []);
  assert.ok(Object.isFrozen(C.WARNING_REGIONS[0].bounds[0]));
  assert.equal(C.WARNING_REGIONS.filter(r => r.group === 'europe').length, 37);
  assert.equal(C.getSource('meteoalarm-france'), C.getSource('meteoalarm-warnings'));
  assert.equal(C.getSource('meteoalarm-france').expectedUpdateInterval, 240000);
  assert.throws(() => C.getSource('meteoalarm-united-kingdom'));
});

test('NWS joins all areas by CAP ID and still lists warnings with no match', () => {
  const alerts = json('nws-alerts'), areas = json('nws-areas');
  const id = alerts.features[1].properties.id;
  const removed = alerts.features[0].properties.id;
  areas.features = areas.features.filter(({ properties }) => properties.cap_id !== removed);
  const matching = areas.features.filter(({ properties }) => properties.cap_id === id);
  assert.ok(matching.length > 1);
  const result = normalize('nws-warnings', [alerts, areas]);
  validateHazards('nws-warnings', result);
  const r = result.records.find(r => r.id === id);
  assert.equal(r.geometry.type, 'MultiPolygon');
  assert.deepEqual(r.geometry.coordinates, matching.flatMap(({ geometry }) =>
    geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates));
  assert.equal(r.domainPayload.body, alerts.features[1].properties.description);
  assert.equal(r.domainPayload.instruction, alerts.features[1].properties.instruction);
  assert.equal(r.domainPayload.major, true);
  // Without an area in the other feed the alert's own is used, if it has one.
  assert.deepEqual(result.records.find(r => r.id === removed).geometry.coordinates, [alerts.features[0].geometry.coordinates]);
  const bald = structuredClone(alerts); bald.features[0].geometry = null;
  assert.equal(normalize('nws-warnings', [bald, areas]).records.find(r => r.id === removed).geometry, null);
  const fallback = alerts.features.find(f => f.properties.ends === null).properties;
  assert.equal(result.records.find(r => r.id === fallback.id).validTo, Date.parse(fallback.expires));
  assert.deepEqual(result.records.map((r) => r.domainPayload.tracking), ['KLWX.FA.W.0036', 'KCAR.HW.W.0004', 'KPIH.WS.A.0002', 'KLKN.WI.Y.0024', 'KILM.SC.Y.0057', undefined]);
  // Each links to the issuing office's readable page for that type; without an office code, to the service's own site.
  const link = (list) => normalize('nws-warnings', [list, areas]).records.map((r) => r.domainPayload.url);
  assert.ok(link(alerts).includes('https://forecast.weather.gov/wwamap/wwatxtget.php?cwa=LWX&wwa=flood+warning'));
  const bare = structuredClone(alerts); for (const f of bare.features) f.properties.parameters = { AWIPSidentifier: ['FLW<b>'] };
  assert.ok(link(bare).every((url) => /^https:\/\/www\.weather\.gov\//.test(url)));
  assert.throws(() => normalize('nws-warnings', [alerts, { ...areas, exceededTransferLimit: true }]));
});

test('Canada rejects incomplete results and preserves current English regional alerts', () => {
  const raw = json('eccc-alerts');
  assert.throws(() => normalize('eccc-warnings', raw));
  raw.numberMatched = raw.numberReturned = raw.features.length;
  const warning = raw.features.find(f => f.properties.risk_colour_en === 'orange');
  warning.properties.event_end_datetime = null;
  const result = normalize('eccc-warnings', raw);
  validateHazards('eccc-warnings', result);
  assert.equal(result.records.length, raw.features.length - 1);
  assert.equal(new Set(result.records.map(r => r.id)).size, result.records.length);
  const r = result.records.find(r => r.id === warning.id);
  assert.equal(r.domainPayload.badge, 'ORANGE');
  assert.equal(r.domainPayload.major, true);
  assert.equal(r.domainPayload.body, warning.properties.alert_text_en);
  assert.equal(r.validTo, Date.parse(warning.properties.expiration_datetime));
  assert.ok(!result.records.some(r => r.id === raw.features[0].id));
});

test('MeteoAlarm groups areas and reads CAP coordinates and all geocode types', () => {
  const result = python(`
import json,sys
from providers.public_hazards import normalize,simplify_shapes
v=json.load(sys.stdin)
codes=simplify_shapes(v['areas'],v['aliases']+'FR030,FR82,NUTS2\\n')
results=[normalize('meteoalarm-france',v['france'],v['now'],codes)]
entry=v['france'].split('<entry>',1)[1].split('</entry>',1)[0]
prefix=v['france'].split('<entry>',1)[0]
for system,code in [('EMMA_ID','FR030'),('NUTS2','FR82'),('NUTS3','FR826')]:
 raw=prefix+'<entry>'+entry.replace('NUTS3',system).replace('FR826',code)+'</entry></feed>'
 r=normalize('meteoalarm-france',raw,v['now'],codes)['records'][0]
 assert r['geometry']['coordinates']==codes['areas']['FR030']
missing=normalize('meteoalarm-france',v['france'],v['now'])['records']
assert all(r['geometry'] is None and r['domainPayload']['geometryNote'] for r in missing)
results += [normalize('meteoalarm-norway',v['norway'],v['now']),normalize('meteoalarm-bulgaria',v['empty'],v['now'])]
print(json.dumps(results))
`, { now, areas: json('meteoalarm-geocodes'), aliases: fixture('meteoalarm-aliases.csv'),
    france: fixture('meteoalarm-france.atom'), norway: fixture('meteoalarm-norway.atom'), empty: fixture('meteoalarm-bulgaria.atom') });
  for (const [i, country] of ['france', 'norway', 'bulgaria'].entries()) validateHazards('meteoalarm-' + country, result[i]);
  assert.equal(result[0].records.length, 3);
  assert.ok(result[0].records.some(r => r.provenance.upstreamEntries.length > 1 && r.domainPayload.area.includes(', ')));
  const point = fixture('meteoalarm-norway.atom').match(/<cap:polygon>\s*([^\s<]+)/)[1].split(',').map(Number).reverse();
  assert.ok(result[1].records.some(r => r.geometry.coordinates.some(poly => poly[0].some(p => p[0] === point[0] && p[1] === point[1]))));
  assert.deepEqual(result[2].records, []);
  assert.throws(() => normalize('meteoalarm-france', '<feed><unclosed>'));
});

test('gzip retrieval is bounded after unpacking, and the shared area cache is atomic and backs off', () => {
  const result = python(`
import gzip,io,json,os,sys,tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from providers.public_hazards import *
v=json.load(sys.stdin)
calls=[]
class Response(io.BytesIO):
 def __init__(self, raw):
  super().__init__(gzip.compress(raw))
  self.headers={'Content-Encoding':'gzip'}
def opener(request, timeout):
  calls.append((request.full_url,timeout))
  assert request.get_header('Accept-encoding')=='gzip' and '*/*' in request.get_header('Accept'), 'MeteoAlarm refuses a list of types without */*'
  return Response(v[request.full_url].encode())
v[SHAPES_URL]=json.dumps(v['areas']);v[ALIASES_URL]=v['aliases']
urls=URLS['nws-warnings'];v[urls[0]]=json.dumps(v['alerts']);v[urls[1]]=json.dumps(v['zones'])
p=PublicHazardProvider('nws-warnings',opener,lambda:v['now'])
assert p.current()['records'] and (urls[1],25) in calls
try:
 download(lambda *a,**k:Response(b'x'*101),urls[0],100)
 assert False
except HazardError as e:
 assert e.code=='malformed'
with tempfile.TemporaryDirectory() as d:
 os.environ['XDG_DATA_HOME']=d
 path=shape_path()
 with ThreadPoolExecutor(max_workers=4) as pool:
  list(pool.map(lambda _:download_meteo_shapes(path,opener),range(4)))
 download_meteo_shapes(path,opener)
 assert cached_meteo_shapes() and sum(url==SHAPES_URL for url,_ in calls)==1
 assert sum(url==ALIASES_URL for url,_ in calls)==1
 path.unlink();path.with_suffix('.retry').unlink()
 failures=[]
 def fail(*args,**kwargs):
  failures.append(True);raise OSError('offline')
 try:download_meteo_shapes(path,fail)
 except OSError:pass
 download_meteo_shapes(path,fail)
 assert len(failures)==1 and cached_meteo_shapes() is None and not path.exists()
 atom=URLS['meteoalarm-france'][0];v[atom]=v['france']
 p=PublicHazardProvider('meteoalarm-france',opener,lambda:v['now'],
                        schedule_shapes=lambda:download_meteo_shapes(path,fail))
 result=p.current()
 assert result['records'] and all(r['geometry'] is None and r['domainPayload']['geometryNote'] for r in result['records'])
 assert len(failures)==1
print(json.dumps(True))
`, { now, alerts: json('nws-alerts'), zones: json('nws-areas'), areas: json('meteoalarm-geocodes'),
    aliases: fixture('meteoalarm-aliases.csv'), france: fixture('meteoalarm-france.atom') });
  assert.equal(result, true);
});

test('Node and Python serve the same world warnings contract and refuse unknown sources without sockets', async () => {
  const id = 'meteoalarm-norway';
  const raw = fixture('meteoalarm-norway.atom');
  const py = python(`
import json,sys
import server
from providers.public_hazards import normalize
v=json.load(sys.stdin)
class Provider:
 def current(self):
  return {**normalize(v['id'],v['raw'],v['now']),'health':{}}
ids=list(server.HAZARD_PROVIDERS)
server.HAZARD_PROVIDERS[v['id']]=Provider()
def get(id):
 h=object.__new__(server.Handler);h.path='/api/hazards?source='+id;h.headers={}
 h.send_json=lambda status,body:dict(status=status,body=body)
 return h.do_GET()
print(json.dumps(dict(ids=ids,known=get(v['id']),unknown=get('meteoalarm-unknown'))))
`, { id, raw, now });
  assert.deepEqual([...PUBLIC_HAZARD_IDS].sort(), py.ids.sort());
  assert.equal(py.unknown.status, 400);
  const provider = new PublicHazardProvider({ id, now: () => now, worker: async () => JSON.stringify(normalize(id, raw)) });
  const server = createStormtraceServer({ hazardProviders: { [id]: provider } });
  function request(source) {
    return new Promise(resolve => server.emit('request', {
      url: '/api/hazards?source=' + source, method: 'GET', headers: { host: 'localhost' },
      socket: { remoteAddress: '127.0.0.1' }
    }, {
      setHeader() {},
      writeHead(status) { this.status = status; },
      end(body) { resolve({ status: this.status, body: JSON.parse(body) }); }
    }));
  }
  const node = await request(id);
  assert.equal(node.status, 200);
  assert.equal(node.status, py.known.status);
  assert.deepEqual(node.body.records, py.known.body.records);
  assert.deepEqual(node.body.observations, py.known.body.observations);
  assert.equal((await request('meteoalarm-unknown')).status, 400);
});

test('the warnings selector remembers the country, filters events and places, and pages the list', async t => {
  class Element {
    constructor(tag = 'div') {
      this.tag = tag;
      this.children = [];
      this.listeners = new Map();
      this.style = { setProperty() {} };
      this.dataset = {};
      this.classList = { add() {} };
      this.value = '';
      this.textContent = '';
    }
    append(node) { this.children.push(node); }
    replaceChildren(...nodes) { this.children = nodes; }
    get content() { return [this.textContent, ...this.children.map(node => node.content)].join(' '); }
    querySelector(selector) {
      for (const node of this.children) {
        if (node.tag === selector || '.' + node.className === selector) return node;
        const match = node.querySelector(selector);
        if (match) return match;
      }
      return null;
    }
    setAttribute() {}
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    dispatchEvent(event) { return this.fire(event.type); }
    fire(name) { for (const fn of this.listeners.get(name) || []) fn(); }
    showModal() { this.open = true; }
    close() { this.open = false; this.fire('close'); }
  }

  const elements = new Map(), get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const dialog = get('warningsDialog');
  const header = new Element('header');
  dialog.append(header);
  dialog.append(get('warningStorageStatus'));
  get('warningStorageStatus').className = 'history-notes';
  const storage = new Map();
  const originals = { document: globalThis.document, fetch: globalThis.fetch, StormtracePlatform: globalThis.StormtracePlatform };
  t.after(() => { dialog.close(); Object.assign(globalThis, originals); });
  globalThis.document = { hidden: false, getElementById: get, createElement: tag => new Element(tag), addEventListener() {} };
  globalThis.StormtracePlatform = { settingsStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } };
  const W = globalThis.StormtraceWarnings;
  const nws = W.worldController('nws-warnings'), canada = W.worldController('eccc-warnings');
  nws.now = canada.now = () => now;
  const raw = normalize('nws-warnings', [json('nws-alerts'), json('nws-areas')]);
  const sample = raw.records.find(r => r.domainPayload.major && r.validTo > now);
  const records = Array.from({ length: 103 }, (_, index) => ({
    ...sample, id: String(index), domainPayload: {
      ...sample.domainPayload, event: index === 0 ? 'Coastal Flood Warning' : 'Wind Warning',
      area: index === 0 ? 'Baker Bay' : 'Other Bay'
    }
  }));
  const requests = [];
  globalThis.fetch = async function (url) {
    assert.equal(this, globalThis);
    requests.push(url);
    return { ok: true, json: async () => ({ configured: true, records: url.endsWith('nws-warnings') ? records : [],
      observations: [], health: { ...C.health(240000), available: true, lastSuccessfulFetch: now } }) };
  };
  W.mountWarnings({ getLocation: () => ({ lat: 40.7, lon: -74 }) });
  const select = get('warningRegion');
  assert.deepEqual(select.children.slice(0, 3).map(option => option.textContent), ['United Kingdom', 'United States', 'Canada']);
  assert.equal(select.children[3].label, 'Europe');
  get('warningsButton').fire('click');
  await nws.inflight;
  assert.equal(select.value, 'nws-warnings');
  assert.deepEqual(requests, ['/api/hazards?source=nws-warnings']);
  assert.equal(get('warningHistory').hidden, true);
  assert.equal(get('warningWorldHistory').hidden, false);
  assert.equal(get('warningList').children.length, 100);
  const more = header.querySelector('.collection-tools').children.find(node => node.textContent === 'Show 100 more');
  more.fire('click');
  assert.equal(get('warningList').children.length, 103);
  const search = header.querySelector('input');
  for (const query of ['coastal', 'baker bay']) {
    search.value = query;
    search.fire('input');
    assert.equal(get('warningList').children.length, 1);
    assert.match(get('warningList').content, /Coastal Flood Warning.*Baker Bay/);
  }
  select.value = 'eccc-warnings';
  select.fire('change');
  await canada.inflight;
  assert.equal(storage.get('stormtrace:warning-region'), 'eccc-warnings');
  assert.equal(W.regionFor(() => ({ lat: 51.5, lon: 0 })).id, 'eccc-warnings');
  dialog.close();
  W.mountWarnings({ demo: true });
  get('warningsButton').fire('click');
  assert.deepEqual(requests, ['/api/hazards?source=nws-warnings', '/api/hazards?source=eccc-warnings']);
  assert.match(get('warningStatus').textContent, /demo mode/);
});


test('one unreadable entry is counted and does not hide the other warnings', () => {
  const alerts = json('nws-alerts'), areas = json('nws-areas'), whole = normalize('nws-warnings', [alerts, areas]).records.length;
  alerts.features[0].properties.sent = 'yesterday';
  const result = normalize('nws-warnings', [alerts, areas]); validateHazards('nws-warnings', result);
  assert.equal(result.records.length, whole - 1); assert.deepEqual(result.components, [{ id: 'entries', lastSuccessfulFetch: now, unreadable: 1, error: { code: 'malformed', status: null } }]);
  for (const feature of alerts.features) feature.properties.sent = 'yesterday';
  assert.throws(() => normalize('nws-warnings', [alerts, areas]), 'a source that has changed is an error');
  // Neither does an odd area, which only leaves its own warning incomplete, nor a missing area that the alert has itself.
  const good = json('nws-alerts'), odd = structuredClone(areas), rows = (list, zones) => normalize('nws-warnings', [list, zones]).records, placed = rows(good, areas).filter((r) => r.geometry).length;
  delete odd.features[0].properties.cap_id; odd.features.push({ type: 'Feature', properties: null }); assert.equal(rows(good, odd).length, whole); assert.ok(rows(good, odd).filter((r) => r.geometry).length >= placed - 1);
  good.features[0].properties = null; assert.equal(rows(good, areas).length, whole - 1);
  const own = json('nws-alerts'), shape = { type: 'Polygon', coordinates: [[[-75, 40], [-74, 40], [-74, 41], [-75, 40]]] }; for (const [index, feature] of own.features.entries()) feature.geometry = index ? null : shape;
  assert.deepEqual(rows(own, { type: 'FeatureCollection', features: [] }).filter((r) => r.geometry).map((r) => r.geometry.coordinates), [[shape.coordinates]]);
  // The entry's good half must not end up in a group it shares with others.
  const atom = fixture('meteoalarm-france.atom'), broken = atom.replace(/<cap:sent>[^<]*<\/cap:sent>/, '<cap:sent>soon</cap:sent>');
  assert.notEqual(broken, atom); assert.equal(normalize('meteoalarm-france', broken).components[0].unreadable, 1);
});
