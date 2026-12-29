import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import C from '../core/index.js';
import '../client/presentation.js';
import '../client/warnings.js';
import '../client/public-hazards.js';
import '../client/base-map.js';
import '../client/warning-map.js';

const now = Date.now();
const square = (west, south, east, north) => ({ type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] });
const warning = (id, badge, geometry, affectedAreas = [{ regionName: 'London & South East England', subRegions: ['Kent'] }], title = 'WIND', validFrom = now) => ({ id: `metoffice-warnings-esri:${id}`, provider: 'metoffice-warnings-esri', kind: 'warning', sourceAuthority: 'Met Office', observedAt: now - 60000, updatedAt: null, validFrom, validTo: now + 3600000, geometry,
  sourceSeverity: { level: badge }, displayPriority: 'high', provenance: { provider: 'metoffice-warnings-esri', sourceAuthority: 'Met Office', upstreamId: id, fetchedAt: now, observedAt: now - 60000, updatedAt: null, transformations: [] },
  domainPayload: { title, badge, affectedAreas, url: 'https://weather.metoffice.gov.uk/warnings-and-advice/uk-warnings', body: 'Storm', instruction: '', mode: 'warning', details: ['Kent'], headline: 'Damaging winds', whatToExpect: 'Disruption' } });

class Element {
  constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.dataset = {}; this.textContent = ''; this.className = ''; this.open = false; this.classes = new Set(); this.attributes = {};
    this.style = { setProperty: (key, value) => { this.style[key] = value; } };
    this.classList = { toggle: (name, on) => { if (on) this.classes.add(name); else this.classes.delete(name); } }; }
  get firstElementChild() { return this.children[0]; }
  getBoundingClientRect() { return this.rect; }
  setAttribute(name, value) { this.attributes[name] = value; }
  append(node) { this.children.push(node); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  fire(name) { for (const fn of this.listeners[name] || []) fn(); }
  querySelectorAll(selector) { const found = []; const walk = (n) => { for (const c of n.children) { if ((selector === '[data-warning-id]' && c.dataset.warningId) || (selector === '.severity-chip' && c.className === 'severity-chip')) found.push(c); walk(c); } }; walk(this); return found; }
  showModal() { this.open = true; }
  close() { this.open = false; this.fire('close'); }
}

test('warning list entries carry official colours, highlight their map area and filter by severity', async (t) => {
  const elements = {}, get = (id) => elements[id] ||= new Element();
  const records = [warning('y', 'YELLOW', square(-6, 49, -2, 52)), warning('r', 'RED', square(-5, 50, -3, 51))];
  const areas = [];
  const chips = ['YELLOW', 'AMBER', 'RED'].map((level) => { const chip = new Element('button'); chip.className = 'severity-chip'; chip.dataset.level = level; get('warningMapDialog').append(chip); return chip; });
  const old = { document: globalThis.document, fetch: globalThis.fetch, L: globalThis.L, StormtracePlatform: globalThis.StormtracePlatform };
  const stored = new Map([['stormtrace:warning-popup-size', 'small']]);
  globalThis.StormtracePlatform = { settingsStorage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) } };
  t.after(() => Object.assign(globalThis, old));
  globalThis.document = { hidden: false, getElementById: get, createElement: (tag) => new Element(tag), addEventListener() {} };
  globalThis.fetch = async function () { return { ok: true, json: async () => ({ configured: true, records, observations: [], health: { ...C.health(300000), available: true, lastSuccessfulFetch: now } }) }; };
  const tiles = { events: {}, redraws: 0, on(name, run) { this.events[name] = run; return this; }, addTo() { return this; }, redraw() { this.redraws += 1; } }, page = {};
  globalThis.addEventListener = (name, run) => { page[name] = run; }; t.after(() => { delete globalThis.addEventListener; });
  const fitted = [];
  const map = { setView() { return map; }, attributionControl: { setPrefix() {}, addAttribution() {} }, fitBounds(bounds) { fitted.push(bounds); }, invalidateSize() {}, closePopup() {}, on(name, fn) { (map.events ||= {})[name] = fn; return map; } };
  globalThis.L = {
    map: () => map,
    tileLayer: () => tiles,
    layerGroup: () => ({ addTo() { return this; }, addLayer() {}, clearLayers() { areas.length = 0; } }),
    geoJSON(geometry, { style }) {
      const label = new Element(); label.rect = { left: 0, right: 120, top: 0, bottom: 24 };
      const area = { geometry, popupOpen: false, getBounds: () => geometry.coordinates[0], openPopup() { this.popupOpen = true; }, style: { ...style }, options: { style }, label, front: 0, events: {}, setStyle(next) { Object.assign(this.style, next); }, bringToFront() { this.front++; }, getTooltip: () => ({ getElement: () => label }),
        bindTooltip(content) { this.tooltip = content; return this; }, bindPopup(node, options) { this.popupNode = node; this.popup = { options: { ...options }, fits: 0, fit() { this.fits++; } }; return this; },
        getPopup() { return this.popup; }, on(name, fn) { this.events[name] = fn; return this; } };
      areas.push(area); return area;
    },
  };
  t.after(() => get('warningMapDialog').close());
  globalThis.StormtraceWarningMap.mount();
  get('warningMapButton').fire('click');
  for (let i = 0; i < 100 && areas.length < 2; i++) await new Promise((resolve) => setImmediate(resolve));
  // Opened without a connection: the map under the areas comes once there is one.
  tiles.events.tileerror(); page.online(); assert.equal(tiles.redraws, 1); tiles.events.tileload(); page.online(); assert.equal(tiles.redraws, 1);

  const buttons = get('warningMapList').children;
  assert.deepEqual(buttons.map((b) => b.style['--warning-colour']), ['#FFE923', '#CC0033']);
  const badge = buttons[1].children[0];
  assert.equal(badge.textContent, 'RED · WIND');
  assert.deepEqual([badge.style.background, badge.style.color], ['#CC0033', '#fff']);
  assert.equal(buttons[1].children[1].textContent, 'Kent');
  // Leaflet takes a string as page code, so a label is an element that holds the text.
  assert.deepEqual(areas.map((area) => [area.tooltip.tag, area.tooltip.textContent]), [['span', 'YELLOW · WIND'], ['span', 'RED · WIND']]);

  const [yellow, red] = areas;
  // One scroll area: collapsible sections instead of a scroll box, with the remembered size.
  const all = (node, out = []) => { for (const c of node.children || []) { out.push(c); all(c, out); } return out; };
  const nodes = all(red.popupNode), sections = nodes.filter((c) => c.tag === 'details');
  assert.deepEqual(sections.map((d) => [d.children[0].textContent, d.open]), [['What to expect', true], ['Further details', false]]);
  assert.ok(!nodes.some((c) => c.className === 'flood-map-message'), 'no nested scroll box');
  assert.deepEqual([red.popup.options.minWidth, red.popup.options.maxWidth], [320, 320]);
  assert.equal(red.popup.options.fixedWidth, true, 'a chosen width is kept');
  const large = nodes.find((c) => c.dataset?.popupSize === 'large');
  assert.equal(large.attributes['aria-label'], 'Large popup');
  large.fire('click');
  assert.equal(stored.get('stormtrace:warning-popup-size'), 'large');
  assert.deepEqual([red.popup.options.maxWidth, yellow.popup.options.maxWidth], [620, 620], 'every warning popup follows the choice');
  assert.equal(red.popup.fits, 1, 'an open popup resizes in place');
  assert.equal(large.attributes['aria-pressed'], 'true');
  assert.equal(all(yellow.popupNode).find((c) => c.dataset?.popupSize === 'small').attributes['aria-pressed'], 'false');
  const auto = nodes.find((c) => c.dataset?.popupSize === 'auto'); auto.fire('click');
  assert.equal(auto.attributes['aria-label'], 'Automatic popup');
  assert.deepEqual([stored.get('stormtrace:warning-popup-size'), red.popup.options.fixedWidth, yellow.popup.options.fixedWidth], ['auto', false, false], 'Auto lets the text choose the width again');
  // Overlapping centre labels: the most severe shows, the focused one wins while emphasised.
  assert.ok(yellow.label.classes.has('collided')); assert.ok(!red.label.classes.has('collided'));
  buttons[0].fire('mouseenter');
  assert.ok(!yellow.label.classes.has('collided')); assert.ok(red.label.classes.has('collided'));
  buttons[0].fire('mouseleave');
  assert.ok(yellow.label.classes.has('collided')); assert.ok(!red.label.classes.has('collided'));
  yellow.label.rect = { left: 200, right: 320, top: 0, bottom: 24 }; map.events.zoomend();
  assert.ok(!yellow.label.classes.has('collided'), 'separated labels both show after zooming');
  yellow.label.rect = { left: 0, right: 120, top: 0, bottom: 24 }; map.events.zoomend();
  buttons[1].fire('mouseenter');
  assert.equal(red.style.weight, 5); assert.equal(red.front, 1); assert.ok(yellow.style.fillOpacity < 0.4);
  assert.equal(red.style.color, '#CC0033', 'official colours are not changed by highlighting');
  assert.ok(buttons[1].classes.has('active')); assert.ok(!buttons[0].classes.has('active'));
  assert.ok(red.label.classes.has('active')); assert.ok(yellow.label.classes.has('dimmed')); assert.equal(red.label.style['--warning-colour'], '#CC0033');
  buttons[1].fire('mouseleave');
  assert.equal(red.style.weight, 2); assert.equal(yellow.style.fillOpacity, 0.4); assert.ok(!buttons[1].classes.has('active'));
  assert.ok(!red.label.classes.has('active')); assert.ok(!yellow.label.classes.has('dimmed'));

  buttons[0].fire('focus');
  assert.equal(yellow.style.weight, 5);
  buttons[0].fire('blur');
  assert.equal(yellow.style.weight, 2);

  red.events.mouseover();
  assert.ok(buttons[1].classes.has('active'));
  red.events.mouseout();
  assert.ok(!buttons[1].classes.has('active'));

  // Severity chips filter both the map and the list, and report what each level contains.
  assert.deepEqual(chips.map((c) => [c.textContent, c.attributes['aria-pressed']]), [['Yellow 1', 'true'], ['Amber 0', 'true'], ['Red 1', 'true']]);
  chips[0].fire('click');
  assert.deepEqual(areas.map((a) => a.style.color), ['#CC0033']);
  assert.deepEqual(get('warningMapList').children.map((b) => b.children[0].textContent), ['RED · WIND']);
  assert.equal(chips[0].attributes['aria-pressed'], 'false');
  assert.equal(chips[0].textContent, 'Yellow 1', 'hidden levels keep their count');
  assert.match(get('warningMapStatus').textContent, /1 of 2 current or future areas shown; other severity levels are hidden\./);
  chips[2].fire('click');
  assert.equal(areas.length, 0); assert.equal(get('warningMapList').children.length, 0);
  chips[0].fire('click'); chips[2].fire('click');
  assert.equal(areas.length, 2); assert.match(get('warningMapStatus').textContent, / 2 current or future areas shown\./);

  // Opening a warning from the list focuses its area, even when its level was hidden.
  chips[2].fire('click');
  get('warningsDialog').open = true;
  globalThis.StormtraceWarningMap.show({ level: 'RED', types: ['wind'], areas: [{ regionName: 'London & South East England', subRegions: ['Kent'] }] });
  assert.equal(get('warningsDialog').open, false);
  assert.equal(chips[2].attributes['aria-pressed'], 'true');
  const focused = areas.find((a) => a.style.color === '#CC0033');
  assert.deepEqual(fitted.at(-1), focused.geometry.coordinates[0]);
  assert.ok(focused.popupOpen); assert.equal(focused.style.weight, 5, 'the focused area stays emphasised');
  focused.events.popupclose();
  assert.equal(focused.style.weight, 2);

  globalThis.StormtraceWarningMap.show({ level: 'AMBER', types: ['wind'], areas: [{ regionName: 'London & South East England', subRegions: ['Kent'] }] });
  for (let i = 0; i < 100 && !/no matching area/.test(get('warningMapStatus').textContent); i++) await new Promise((resolve) => setImmediate(resolve));
  assert.match(get('warningMapStatus').textContent, /no matching area on this map service yet/);
  get('warningMapDialog').close();
});

test('warnings match the map area with the closest places, ignoring other levels and weather types', () => {
  const { matchArea } = globalThis.StormtraceWarningMap;
  const area = (id, badge, title, areas, validFrom) => warning(id, badge, square(0, 0, 1, 1), areas, title, validFrom);
  const broad = area('broad', 'YELLOW', 'WIND', [{ regionName: 'South West England', subRegions: ['Bath and North East Somerset', 'Bristol', 'Cornwall', 'Devon', 'Gloucestershire'] }, { regionName: 'Wales', subRegions: ['Cardiff'] }]);
  const exact = area('exact', 'YELLOW', 'WIND', [{ regionName: 'East Midlands', subRegions: ['Derby'] }, { regionName: 'South West England', subRegions: ['Gloucestershire', 'South Gloucestershire', 'Swindon', 'Wiltshire'] }]);
  const rain = area('rain', 'YELLOW', 'RAIN', [{ regionName: 'South West England', subRegions: ['Gloucestershire', 'South Gloucestershire', 'Swindon', 'Wiltshire'] }]);
  const amber = area('amber', 'AMBER', 'WIND', [{ regionName: 'South West England', subRegions: ['Cornwall', 'Devon'] }]);
  const records = [broad, exact, rain, amber];
  const query = (level, places, types = ['wind'], validFrom) => ({ level, types, areas: [{ regionName: 'South West England', subRegions: places }], validFrom });
  assert.equal(matchArea(query('YELLOW', ['Gloucestershire', 'South Gloucestershire', 'Swindon', 'Wiltshire']), records), exact);
  assert.equal(matchArea(query('YELLOW', ['Bristol', 'Cornwall', 'Devon']), records), broad);
  assert.equal(matchArea(query('YELLOW', ['Gloucestershire'], ['rain']), records), rain);
  assert.equal(matchArea(query('AMBER', ['Cornwall', 'Devon']), records), amber);
  assert.equal(matchArea(query('RED', ['Cornwall']), records), null);
  assert.equal(matchArea(query('YELLOW', ['Kent']), records), null, 'a shared region alone is not the same warning');
  assert.ok(matchArea(query('YELLOW', []), records), 'a warning for a whole region still finds its area');
  assert.equal(matchArea({ level: 'YELLOW', types: ['wind'], areas: [{ regionName: 'Orkney & Shetland', subRegions: [] }] }, records), null);
  // A summary whose place names differ from the area's still matches on its region and shared places.
  const highland = area('highland', 'YELLOW', 'WIND', [{ regionName: 'Highlands & Eilean Siar', subRegions: ['Eilean Siar', 'Highland'] }]);
  assert.equal(matchArea({ level: 'YELLOW', types: ['wind'], areas: [{ regionName: 'Highlands & Eilean Siar', subRegions: ['Na h-Eileanan Siar', 'Highland'] }] }, [highland]), highland);
  // The two services name some regions differently (real names, 29 December 2026); a shared place still identifies the area.
  const scotland = area('scotland', 'YELLOW', 'SNOW, ICE', [{ regionName: 'Grampian', subRegions: ['Aberdeenshire', 'Moray'] }, { regionName: 'SW Scotland, Lothian Borders', subRegions: ['West Lothian'] }]);
  const borders = (places) => ({ level: 'YELLOW', types: ['snow, ice'], areas: [{ regionName: 'Dumfries, Galloway, Lothian & Borders', subRegions: places }] });
  assert.equal(matchArea(borders(['West Lothian']), [scotland]), scotland);
  assert.equal(matchArea(borders(['Edinburgh']), [scotland]), null, 'a renamed region without a shared place is not matched');
  assert.equal(matchArea(borders([]), [scotland]), null, 'an unknown region without places is not matched');
  // Identical places fall back to the closest start time.
  const later = area('later', 'YELLOW', 'WIND', exact.domainPayload.affectedAreas, now + 86400000);
  assert.equal(matchArea(query('YELLOW', ['Gloucestershire', 'South Gloucestershire', 'Swindon', 'Wiltshire'], ['wind'], now + 86000000), [exact, later]), later);
});

test('warning validity leads with whether it is in force and the period in UK local time, across the clock change', (t) => {
  const UI = globalThis.StormtraceUI, old = globalThis.document;
  t.after(() => { globalThis.document = old; });
  globalThis.document = { createElement: (tag) => new Element(tag) };
  // Storm Boelo: Sat 24 Oct 12:00 BST (11:00Z) to Sun 25 Oct 21:00 GMT, after clocks go back at 02:00.
  const from = Date.parse('2026-10-24T11:00:00Z'), to = Date.parse('2026-10-25T21:00:00Z');
  assert.equal(UI.ukPeriod(from, to), 'Sat 24 Oct, 12:00 – Sun 25 Oct, 21:00');
  assert.equal(UI.ukPeriod(from, from + 6 * 3600000), 'Sat 24 Oct, 12:00 – 18:00', 'same-day periods name the day once');
  assert.deepEqual(UI.validityStatus(from, to, from - 13 * 3600000), { state: 'upcoming', text: 'Starts in 13 hours' });
  assert.deepEqual(UI.validityStatus(from, to, from - 20 * 60000), { state: 'upcoming', text: 'Starts in 20 minutes' });
  assert.deepEqual(UI.validityStatus(from, to, from), { state: 'active', text: 'In force now · ends in 34 hours' });
  assert.deepEqual(UI.validityStatus(from, to + 4 * 86400000, from), { state: 'active', text: 'In force now · ends in 5 days' });
  assert.deepEqual(UI.validityStatus(from, to, to), { state: 'ended', text: 'Ended' });
  const parent = new Element(), block = UI.validity(parent, from, to, from - 3600000);
  assert.equal(parent.children[0], block); assert.equal(block.className, 'warning-validity'); assert.equal(block.dataset.state, 'upcoming');
  assert.deepEqual(block.children.map((c) => [c.className, c.textContent]), [['warning-validity-status', 'Starts in 1 hour'], ['warning-validity-period', 'Sat\u00a024\u00a0Oct,\u00a012:00 – Sun\u00a025\u00a0Oct,\u00a021:00'], ['warning-validity-zone', 'UK local time']]);
  assert.equal(UI.validity(new Element(), null, to).children[0].textContent, 'Validity period not supplied', 'missing source times are never invented');
  for (const file of ['client/warnings.js', 'client/warning-map.js']) assert.match(readFileSync(file, 'utf8'), /UI\.validity\(/, file);
});

test('US warning geometry stays local when crossing the date line on the display map', () => {
  const { displayGeometry } = globalThis.StormtraceWarningMap;
  const source = square(179, 51, -179, 52);
  const shown = displayGeometry(source, 'us');
  assert.deepEqual(shown.coordinates[0].map(p => p[0]), [-181, -179, -179, -181, -181]);
  assert.equal(source.coordinates[0][0][0], 179);
  assert.equal(displayGeometry(source, 'europe'), source);
});

test('international map uses a shared canvas for many areas and creates details only on selection', async t => {
  const elements = {}, get = id => elements[id] ||= new Element();
  const now = Date.now();
  const shape = square(-77, 38, -76, 39);
  const records = Array.from({ length: 151 }, (_, index) => {
    const r = warning(String(index), 'WARNING', shape);
    r.provider = r.provenance.provider = 'nws-warnings';
    r.sourceAuthority = r.provenance.sourceAuthority = 'US National Weather Service';
    Object.assign(r.domainPayload, { event: 'Flood Warning', headline: 'Flood Warning', area: 'Washington', status: 'ISSUED',
      authority: 'US National Weather Service', mode: 'bulletin', major: true, url: 'https://forecast.weather.gov/wwamap/wwatxtget.php?cwa=STO&wwa=blizzard+warning' });
    return r;
  });
  const old = { document: globalThis.document, fetch: globalThis.fetch, L: globalThis.L, StormtracePlatform: globalThis.StormtracePlatform };
  t.after(() => { get('warningMapDialog').close(); Object.assign(globalThis, old); });
  globalThis.document = { hidden: false, getElementById: get, createElement: tag => new Element(tag), addEventListener() {} };
  globalThis.StormtracePlatform = { settingsStorage: { getItem: key => key === 'stormtrace:warning-region' ? 'nws-warnings' : null } };
  const urls = [];
  globalThis.fetch = async function (url) {
    assert.equal(this, globalThis);
    urls.push(url);
    return { ok: true, json: async () => ({ configured: true, records, observations: [], health: { ...C.health(120000),
      available: true, lastSuccessfulFetch: now } }) };
  };
  let popupCount = 0, popupNode;
  const areas = [], canvas = {}, fit = [];
  const map = { setView() { return this; }, attributionControl: { setPrefix() {} },
    fitBounds(bounds) { fit.push(bounds); }, invalidateSize() {}, closePopup() {}, on() { return this; } };
  globalThis.L = {
    map: () => map,
    tileLayer: () => ({ on() { return this; }, addTo() {} }),
    layerGroup: () => ({ addTo() { return this; }, addLayer() {}, clearLayers() { areas.length = 0; } }),
    canvas: () => canvas,
    geoJSON(geometry, options) {
      const geo = { options, events: {}, setStyle() {}, bringToFront() {},
        getBounds: () => ({ getCenter: () => [38.5, -76.5] }), on(event, fn) { this.events[event] = fn; return this; } };
      areas.push(geo);
      return geo;
    },
    popup() {
      popupCount++;
      return { setLatLng() { return this; }, setContent(node) { popupNode = node; return this; },
        openOn() { return this; }, getElement() { return null; } };
    }
  };
  globalThis.StormtraceWarningMap.mount();
  get('warningMapButton').fire('click');
  await globalThis.StormtraceWarnings.worldController('nws-warnings').inflight;
  assert.equal(get('warningMapRegion').value, 'nws-warnings');
  assert.match(get('warningMapWorldNote').textContent, /Stormtrace sets the colours/);
  assert.equal(fit.length, 1);
  assert.equal(areas.length, 151);
  assert.ok(areas.every(area => area.options.renderer === canvas));
  assert.equal(popupCount, 0);
  get('warningMapList').children[0].fire('click');
  assert.equal(popupCount, 1);
  assert.ok(popupNode.children.some(node => node.textContent === 'Flood Warning'));
  assert.ok(popupNode.children.some(node => node.textContent.includes('US National Weather Service')));
  assert.deepEqual(urls, ['/api/hazards?source=nws-warnings']);
  get('warningMapDialog').close();
  globalThis.L = null;
  globalThis.StormtraceWarningMap.mount({ demo: true });
  get('warningMapButton').fire('click');
  assert.deepEqual(urls, ['/api/hazards?source=nws-warnings']);
});

test('a list that was never retrieved does not claim to have no records', (t) => {
  const old = globalThis.document; globalThis.document = { createElement: (tag) => new Element(tag), addEventListener() {} }; t.after(() => { globalThis.document = old; });
  const dialog = new Element(), header = new Element(), list = globalThis.StormtraceUI.collection(Object.assign(dialog, { querySelector: (selector) => selector === 'header' ? header : null }), new Element(), new Element(), new Element('button'));
  const said = () => header.children.find((node) => node.className === 'collection-summary').textContent, never = { health: { lastSuccessfulFetch: null } }, once = { health: { lastSuccessfulFetch: now } };
  list.summary(0, 0, never); assert.equal(said(), ''); list.summary(0, 0, once); assert.equal(said(), 'No records in this view.'); list.summary(2, 3, once); assert.match(said(), /^2 shown of 2 matching \(3 total\)/);
});
