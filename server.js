import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import core from "./core/index.js";
import "./providers/lightning.js";
import { readLocalKey, readLocalSetting, readOmarchyTheme, radarWorker, publicHazardWorker, RadarSetup } from "./platform/node.js";

import { MetOfficeRadarProvider, RadarResourceProvider } from "./providers/metoffice-radar.js";
import { MapOverlayProvider } from "./providers/map-overlays.js";
import { PublicHazardProvider, PUBLIC_HAZARD_IDS } from "./providers/public-hazards.js";
import { USGSEarthquakeProvider } from "./providers/usgs.js";
import { EnglandFloodProvider } from "./providers/ea-floods.js";
import { MetOfficeWarningsProvider } from "./providers/metoffice-warnings.js";

import { clockOffset } from "./providers/clock.js";
import { sanitizeDiagnostics } from "./platform/diagnostics.js";
import { sanitizeBarStatus, currentBarAlert, sanitizeGlance, currentGlance } from "./platform/bar-status.js";
import { RainWatch } from "./platform/rain-watch.js";
import { Watcher, createLightningProviders, readWatchSettings } from "./platform/watcher.js";
import { createNotifier } from "./platform/notify.js";
const mapOverlays = new MapOverlayProvider();
const diagnosticsEnabled = process.env.STORMTRACE_DIAGNOSTICS === "1";
let diagnosticsSample = null;
let barAlert = null, barGlance = null;
const ROOT = fileURLToPath(new URL(".", import.meta.url));
const HOST = process.env.STORMTRACE_HOST || "127.0.0.1";
const PORT = Number(process.env.STORMTRACE_PORT || 4177);
const API_KEY = process.env.LIGHTNING_API_KEY || readLocalKey(ROOT);
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
// One plain name with an optional port, which is all a browser ever sends.
const HOST_HEADER = /^(\[[\da-f:.]+\]|[^\s:/?#@\\[\]]+)(?::\d{1,5})?$/i;
const APP_VERSION = JSON.parse(readFileSync(resolve(ROOT, "manifest.json"), "utf8")).version;
const UPDATE_MANIFEST_URL = process.env.STORMTRACE_UPDATE_MANIFEST_URL
  || "https://raw.githubusercontent.com/Ashcutus/Stormtrace/main/manifest.json";
const REPOSITORY_URL = "https://github.com/Ashcutus/Stormtrace";

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

export function createStormtraceServer({ clock = clockOffset, hazardProviders = Object.fromEntries(PUBLIC_HAZARD_IDS.map((id) => [id, new PublicHazardProvider({ id, worker: previous => publicHazardWorker(ROOT, id, previous) })])), publicRadarProviders = Object.fromEntries(['opera-radar', 'noaa-conus', 'noaa-alaska', 'noaa-hawaii', 'noaa-carib', 'noaa-guam', 'noaa-ptype-conus', 'noaa-ptype-alaska', 'noaa-ptype-hawaii', 'noaa-ptype-carib', 'noaa-ptype-guam', 'eccc-rain', 'eccc-snow', 'eccc-ptype'].map((source) => [source, new RadarResourceProvider({ id: core.radarProviderId(source), source, worker: (operation, key) => radarWorker(ROOT, operation, key, source) })])), earthquakesProvider = new USGSEarthquakeProvider(), floodsProvider = new EnglandFloodProvider(), radarProvider = new MetOfficeRadarProvider({ worker: (operation, key) => radarWorker(ROOT, operation, key) }), warningsProvider = new MetOfficeWarningsProvider({ apiKey: readLocalSetting(ROOT, "METOFFICE_WARNINGS_API_KEY"), log: (entry) => console.info(JSON.stringify(entry)) }), radarSetup = null, watcher = null, rain = null } = {}) {
  // A finished setup clears radar caches so the new decoder is used straight away.
  radarSetup ||= new RadarSetup({ root: ROOT, onDone: () => [radarProvider, ...Object.values(publicRadarProviders)].forEach((provider) => provider.invalidate?.()) });
  rain ||= new RainWatch({ providers: { "metoffice-radar": radarProvider, ...publicRadarProviders }, now: () => watcher.now() });
  watcher ||= new Watcher({
    rain, askClock: clock,
    providers: (options) => createLightningProviders({ root: ROOT, ...options }), notify: createNotifier({ root: ROOT }),
    sources: {
      warnings: (id) => hazardProviders[id].current(),
      floods: () => floodsProvider.current(),
      floodArea: async (id) => (await mapOverlays.flood(id)).features.map((feature) => feature.geometry),
      quakes: () => earthquakesProvider.current(),
    },
  });
  return createServer((request, response) => {
    handleRequest(request, response, warningsProvider, radarProvider, floodsProvider, earthquakesProvider, publicRadarProviders, hazardProviders, radarSetup, watcher, rain, clock).catch((error) => {
      console.error(`Request failed: ${error.message}`);
      if (!response.headersSent) json(response, 500, { error: "Internal server error" });
      else response.destroy();
    });
  });
}

async function handleRequest(request, response, warningsProvider, radarProvider, floodsProvider, earthquakesProvider, publicRadarProviders, hazardProviders, radarSetup, watcher, rain, clock) {
  // Another website can point its own name at this computer; only this computer's names are answered. The header itself
  // decides: an address such as //127.0.0.1/ brings a host of its own, which would hide the name that was really used.
  const { host } = request.headers;
  if (["127.0.0.1", "localhost", "::1"].includes(HOST) && host !== undefined && !LOOPBACK.includes(HOST_HEADER.exec(host)?.[1].toLowerCase())) return json(response, 403, { error: "Unknown host" });
  if (!/^\/(?![/\\])/.test(request.url || "/")) return json(response, 400, { error: "Invalid request URL" });
  let url;
  try { url = new URL(request.url || "/", "http://localhost"); }
  catch { return json(response, 400, { error: "Invalid request URL" }); }

  if (url.pathname === "/api/diagnostics") {
    if (request.method === "POST") {
      if (!diagnosticsEnabled || request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) return json(response, 403, {});
      let body = "";
      for await (const chunk of request) { body += chunk; if (body.length > 4096) return json(response, 413, {}); }
      try { diagnosticsSample = { ...sanitizeDiagnostics(JSON.parse(body)), receivedAt: Date.now() }; }
      catch { return json(response, 400, {}); }
      return json(response, 200, {});
    }
    return json(response, 200, { enabled: diagnosticsEnabled, sample: diagnosticsEnabled ? diagnosticsSample : null });
  }
  if (url.pathname === "/api/bar-status") {
    if (request.method !== "POST") return json(response, 405, {});
    const { status, value } = await readOwnJson(request, 8192);
    if (status) return json(response, status, {});
    try { const alert = sanitizeBarStatus(value), glance = sanitizeGlance(value?.glance); barAlert = alert; barGlance = glance; }
    catch { return json(response, 400, {}); }
    return json(response, 200, { alert: currentBarAlert(barAlert) });
  }
  if (url.pathname === "/api/watch") {
    if (!["GET", "HEAD", "POST"].includes(request.method)) return json(response, 405, {});
    if (request.method !== "POST") return json(response, 200, watcher.snapshot());
    // A day of lightning can come along when an update replaces the service.
    const { status, value } = await readOwnJson(request, 12_000_000);
    if (status) return json(response, status, {});
    if (!["hold", "release", "inherit"].includes(value?.action)) return json(response, 400, {});
    if (value.action === "inherit") return json(response, 200, watcher.inherit(value.state));
    if (value.action === "release") return json(response, 200, watcher.release(value));
    await watcher.settle();
    return json(response, 200, watcher.hold(value));
  }
  if (url.pathname === "/api/rain") {
    if (request.method !== "POST") return json(response, 405, {});
    // The place stays on this computer: only whole radar pictures are asked for, and nothing is written down.
    const { status, value } = await readOwnJson(request, 1000);
    if (status) return json(response, status, {});
    const { place } = readWatchSettings(value);
    return place ? json(response, 200, await rain.check(place)) : json(response, 400, {});
  }
  if (url.pathname === "/api/health") {
    return json(response, 200, {
      ok: true,
      app: "stormtrace",
      version: APP_VERSION,
      root: ROOT,
      pid: process.pid,
      historyProvider: Boolean(API_KEY),
      watch: watcher.snapshot(),
      ...barSummary(watcher),
    });
  }

  if (url.pathname === "/api/clock") {
    return json(response, 200, { offset: await clock() });
  }

  if (url.pathname === "/api/update") {
    return checkForUpdate(response);
  }

  if (url.pathname === "/api/history") {
    return proxyHistory(url, response);
  }

  if (url.pathname === "/api/radar/setup") {
    if (request.method === "POST") {
      if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) return json(response, 403, {});
      if (!isJson(request)) return json(response, 415, {});
      return json(response, 202, radarSetup.start());
    }
    return json(response, 200, radarSetup.snapshot());
  }
  if (url.pathname === "/api/radar" || url.pathname === "/api/radar/frame") {
    const source = url.searchParams.get("source") || "metoffice-radar";
    const selected = source === "metoffice-radar" ? radarProvider : Object.hasOwn(publicRadarProviders, source) ? publicRadarProviders[source] : null;
    if (!selected) return json(response, 400, { error: "Unknown radar source" });
    try {
      if (url.pathname === "/api/radar") return json(response, 200, await selected.frames());
      const image = await selected.image(url.searchParams.get("key"));
      response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" });
      return response.end(image);
    } catch (error) {
      const typed = core.providerError(error, selected.id || "metoffice-radar", "frames");
      return json(response, 502, { providerError: typed.toJSON(), health: { ...selected.health, lastError: typed.toJSON() } });
    }
  }

  if (["/api/floods/area", "/api/earthquakes/impact"].includes(url.pathname)) {
    try { return json(response, 200, await (url.pathname === "/api/floods/area" ? mapOverlays.flood(url.searchParams.get("id")) : mapOverlays.earthquake(url.searchParams.get("id")))); }
    catch { return json(response, 502, { error: "Map resource unavailable" }); }
  }

  if (url.pathname === "/api/hazards") {
    const id = url.searchParams.get("source"), selected = hazardProviders[id];
    if (!PUBLIC_HAZARD_IDS.includes(id) || !selected) return json(response, 400, { error: "Unknown hazard source" });
    try { return json(response, 200, { configured: true, ...await selected.current() }); }
    catch (error) { const typed = core.providerError(error, id, "current"); return json(response, 502, { configured: true, retryAt: selected.retryAt, providerError: typed.toJSON(), health: { ...selected.health, freshness: core.freshness(selected.health) } }); }
  }

  if (url.pathname === "/api/earthquakes") {
    try { return json(response, 200, { configured: true, ...await earthquakesProvider.current() }); }
    catch (error) { const typed = core.providerError(error, "usgs", "current"); return json(response, 502, { configured: true, providerError: typed.toJSON(), health: { ...earthquakesProvider.health, freshness: core.freshness(earthquakesProvider.health) } }); }
  }

  if (url.pathname === "/api/floods") {
    try { return json(response, 200, { configured: true, ...await floodsProvider.current() }); }
    catch (error) { const typed = core.providerError(error, "ea-floods", "current"); return json(response, 502, { configured: true, providerError: typed.toJSON(), health: { ...floodsProvider.health, freshness: core.freshness(floodsProvider.health) } }); }
  }

  if (url.pathname === "/api/warnings") {
    if (!warningsProvider.apiKey) return json(response, 200, { configured: false, records: [], observations: [], health: { ...warningsProvider.health, freshness: "unavailable" } });
    try {
      const result = await warningsProvider.current();
      return json(response, 200, { configured: true, ...result });
    } catch (error) {
      const typed = core.providerError(error, "metoffice-warnings", "current");
      return json(response, 502, { configured: true, providerError: typed.toJSON(), health: { ...warningsProvider.health, freshness: core.freshness(warningsProvider.health) } });
    }
  }

  if (url.pathname === "/api/theme") {
    return json(response, 200, readOmarchyTheme());
  }

  let pathname;
  try {
    pathname = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  } catch {
    return json(response, 400, { error: "Invalid request path" });
  }
  // Keys live in .env; hidden files must never be served as application assets.
  if (pathname.split("/").some((part) => part.startsWith("."))) return json(response, 404, { error: "Not found" });
  const filePath = resolve(ROOT, `.${pathname}`);
  if (!filePath.startsWith(`${resolve(ROOT)}${sep}`) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    return json(response, 404, { error: "Not found" });
  }

  response.writeHead(200, {
    "Content-Type": contentTypes[extname(filePath)] || "application/octet-stream",
    "Cache-Control": "no-cache",
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://tiles.openfreemap.org",
      "connect-src 'self' https://noaa-goes18.s3.amazonaws.com https://noaa-goes19.s3.amazonaws.com https://view.eumetsat.int https://nominatim.openstreetmap.org https://tiles.openfreemap.org",
      "font-src 'self'",
      "worker-src 'self' blob:",
    ].join("; "),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Permissions-Policy": "geolocation=(self)",
  });
  const stream = createReadStream(filePath);
  stream.on("error", (error) => {
    console.error(`Static file read failed: ${error.message}`);
    response.destroy();
  });
  stream.pipe(response);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createStormtraceServer().listen(PORT, HOST, () => {
    console.log(`Stormtrace ready at http://${HOST}:${PORT}`);
    console.log(API_KEY ? "Historical API backfill enabled." : "Using local rolling history (no LIGHTNING_API_KEY set)." );
  });
}

const historyProvider = new core.LightningHistoryProvider({ apiKey: API_KEY, log: (entry) => console.info(JSON.stringify(entry)) });

async function proxyHistory(url, response) {
  if (!API_KEY) return json(response, 200, { configured: false, flashes: [] });
  try {
    const result = await historyProvider.history(url.searchParams.get("since_minutes") || 1440);
    return json(response, 200, { configured: true, flashes: result.records, health: result.health });
  } catch (error) {
    const status = error.status || 502;
    return json(response, status, { configured: true, error: error.status ? `History provider returned ${error.status}` : "The history provider could not be reached.", providerError: error.toJSON(), health: { ...historyProvider.health, freshness: core.freshness(historyProvider.health) } });
  }
}

export const normalizeHistoryFlashes = core.normalizeHistoryFlashes;

async function checkForUpdate(response) {
  try {
    const upstream = await fetch(UPDATE_MANIFEST_URL, {
      headers: {
        Accept: "application/json",
        "User-Agent": `Stormtrace/${APP_VERSION}`,
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok) throw new Error(`Update source returned ${upstream.status}`);

    const manifest = await upstream.json();
    const latestVersion = normalizeVersion(manifest.version);
    if (!latestVersion) throw new Error("Published manifest has an invalid version");

    const comparison = compareVersions(latestVersion, APP_VERSION);
    return json(response, 200, {
      ok: true,
      currentVersion: APP_VERSION,
      latestVersion,
      updateAvailable: comparison > 0,
      developmentBuild: comparison < 0,
      repositoryUrl: REPOSITORY_URL,
    });
  } catch (error) {
    console.error(`Update check failed: ${error.message}`);
    return json(response, 502, {
      ok: false,
      currentVersion: APP_VERSION,
      error: "The published version could not be checked right now.",
    });
  }
}

const isJson = (request) => String(request.headers["content-type"] || "").split(";")[0].trim().toLowerCase() === "application/json";
/** The body of a request from this app's own window: a page elsewhere always sends a foreign Origin. */
async function readOwnJson(request, limit) {
  if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) return { status: 403 };
  if (!isJson(request)) return { status: 415 };
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > limit) return { status: 413 }; chunks.push(chunk); }
  try { return { value: JSON.parse(Buffer.concat(chunks).toString("utf8")) }; } catch { return { status: 400 }; }
}

/** What the bar shows: from the open window, or from the background watch while the window is closed. */
function barSummary(watcher) {
  const watching = watcher.snapshot().mode === "background";
  // Until the first files arrive, what the window said last still holds.
  const alert = watching ? watcher.alert() || (watcher.starting ? currentBarAlert(barAlert) : null) : currentBarAlert(barAlert);
  // For the first few seconds the closed window still knows more than the service does.
  return { alert, glance: watching ? (watcher.starting && currentGlance(barGlance)) || watcher.glance() : currentGlance(barGlance) };
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function normalizeVersion(value) {
  const match = String(value || "").trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  return match ? match.slice(1).map(Number).join(".") : "";
}

function compareVersions(left, right) {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
  }
  return 0;
}
