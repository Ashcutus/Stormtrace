(() => {
  "use strict";

  const LIVE_WINDOW_MINUTES = 15;
  const HISTORY_HOURS = 24;
  const MAX_STORED_STRIKES = 90000;
  const MAX_RENDERED_STRIKES = 6000;
  const RETIRED_SOURCE = "lightningmaps";
  // Recent storm cells keep their detail for this long, then join the hourly ones. The "last hour" figures need it all.
  const CELL_DETAIL_MS = 75 * 60 * 1000;
  const UI = globalThis.StormtraceUI;
  // New-strike flashes: only fresh live strikes, bounded so a busy storm cannot flood the DOM.
  const FLASH_MAX_AGE_MS = 90 * 1000;
  const FLASH_DURATION_MS = 2600;
  const MAX_ACTIVE_FLASHES = 48;
  const core = globalThis.StormtraceCore;
  const platform = globalThis.StormtracePlatform;
  const providerRegistry = new core.ProviderRegistry();
  // Lightning goes by the real time, even when this computer's clock is wrong.
  const clock = new core.CorrectedClock({ ask: async () => (await (await fetch("/api/clock", { cache: "no-store", signal: AbortSignal.timeout(20000) })).json()).offset, onChange: clockCorrected });
  const satelliteProviders = [
    new core.GoesLightningProvider({ id: "goes19", now: clock.now, log: globalThis.StormtraceProviders.log }),
    new core.GoesLightningProvider({ id: "goes18", now: clock.now, log: globalThis.StormtraceProviders.log }),
    new core.MeteosatLightningProvider({ now: clock.now, decodeImage: globalThis.StormtraceLightningFeed.decodeImage, log: globalThis.StormtraceProviders.log }),
  ];
  const placeProvider = providerRegistry.register(new core.NominatimProvider({ log: globalThis.StormtraceProviders.log }));
  const VECTOR_STYLE = "/client/map-style.json";
  const isDemo = new URLSearchParams(location.search).get("demo") === "1";

  const FALLBACK_PALETTE = {
    name: "Stormtrace default", mode: "dark",
    bg: "#07101d", surface: "#0d1929", surface2: "#122137", surface3: "#172b43",
    text: "#edf6ff", brightText: "#ffffff", muted: "#97adc5", muted2: "#6b829c",
    violet: "#3d9cff", violetBright: "#75bcff", magenta: "#79aaff", cyan: "#68d8f2",
    blue: "#427aaf", yellow: "#ffd36b", danger: "#ff668b",
    line: "#263c55", lineBright: "#405e80",
  };

  // Strike age follows the theme; this ramp is used when a theme's colours are too close to tell apart.
  const STRIKE_AGE = { now: "#ffe600", recent: "#ff8a00", old: "#d6336c", stroke: "#1a1022" };
  const WINDOW_LABELS = { live: "Live · 15 min", 60: "Past hour", 360: "Past 6 hours", 1440: "Rolling 24 hours" };

  const REGIONS = [
    ["British Isles", 49, 61, -12, 3], ["Western Europe", 43, 55, -5, 16],
    ["Northern Europe", 55, 72, -10, 35], ["Mediterranean", 30, 45, -8, 38],
    ["Eastern Europe", 43, 60, 16, 42], ["West Africa", -2, 20, -20, 15],
    ["Central Africa", -12, 12, 15, 35], ["East Africa", -15, 15, 35, 52],
    ["Southern Africa", -36, -12, 12, 42], ["Middle East", 12, 40, 35, 62],
    ["Indian subcontinent", 5, 36, 62, 91], ["Bay of Bengal", 5, 24, 80, 100],
    ["Southeast Asia", -2, 28, 92, 113], ["Indonesia", -12, 8, 105, 142],
    ["East Asia", 20, 50, 110, 145], ["Japan & Pacific", 20, 52, 140, 180],
    ["Northern Australia", -27, -9, 112, 154], ["Southern Australia", -45, -27, 112, 155],
    ["New Zealand", -49, -33, 164, 180], ["Western United States", 25, 52, -130, -103],
    ["Central United States", 25, 52, -103, -88], ["Eastern United States", 25, 52, -88, -65],
    ["Mexico & Central America", 7, 30, -118, -77], ["Caribbean", 8, 28, -90, -58],
    ["Northern South America", -8, 15, -82, -50], ["Amazon Basin", -20, 2, -80, -45],
    ["Southern South America", -56, -20, -76, -35], ["Central Asia", 30, 57, 45, 90],
    ["North Atlantic", 0, 70, -70, -12], ["South Atlantic", -60, 0, -70, 12],
    ["Indian Ocean", -60, 12, 35, 112], ["North Pacific", 0, 65, -180, -118],
    ["South Pacific", -60, 0, 142, 180], ["South Pacific", -60, 0, -180, -76],
  ];

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const nativeBridge = platform.systemAdapter.available() ? platform.systemAdapter : null;
  const { readSettings, readRangeSetting, saveSettings: writeSettings } = globalThis.StormtraceSettings;
  const { locationErrorMessage, validLocation, locate } = globalThis.StormtraceLocation;

  document.body.classList.toggle("native-shell", Boolean(nativeBridge));

  const els = {
    statusDot: $("#statusDot"),
    statusLabel: $("#statusLabel"),
    statusDetail: $("#statusDetail"),
    monitorButton: $("#monitorButton"),
    refreshButton: $("#refreshButton"),
    windowModeButton: $("#windowModeButton"),
    exitButton: $("#exitButton"),
    themeButton: $("#themeButton"),
    themeDialog: $("#themeDialog"),
    currentThemeName: $("#currentThemeName"),
    paletteGrid: $("#paletteGrid"),
    resetCustomTheme: $("#resetCustomTheme"),
    applyCustomTheme: $("#applyCustomTheme"),
    mapBrightness: $("#mapBrightness"),
    mapBrightnessValue: $("#mapBrightnessValue"),
    mapOpacity: $("#mapOpacity"),
    mapOpacityValue: $("#mapOpacityValue"),
    mapShade: $("#mapShade"),
    mapShadeValue: $("#mapShadeValue"),
    infoButton: $("#infoButton"),
    infoDialog: $("#infoDialog"),
    updatePanel: $("#updatePanel"),
    updateStatus: $("#updateStatus"),
    updateDetail: $("#updateDetail"),
    updateCommand: $("#updateCommand"),
    checkUpdateButton: $("#checkUpdateButton"),
    placeSearch: $("#placeSearch"),
    searchResults: $("#searchResults"),
    locationButton: $("#locationButton"),
    enableLocationButton: $("#enableLocationButton"),
    locationState: $("#locationState"),
    approximateLocationButton: $("#approximateLocationButton"),
    manualLocationForm: $("#manualLocationForm"),
    manualLatitude: $("#manualLatitude"),
    manualLongitude: $("#manualLongitude"),
    notificationToggle: $("#notificationToggle"),
    notificationState: $("#notificationState"),
    shortcutsDialog: $("#shortcutsDialog"),
    radiusRange: $("#radiusRange"),
    radiusValue: $("#radiusValue"),
    permissionNote: $("#permissionNote"),
    nearbyCount: $("#nearbyCount"),
    closestStrike: $("#closestStrike"),
    visibleCount: $("#visibleCount"),
    visibleWindow: $("#visibleWindow"),
    globalRate: $("#globalRate"),
    rateTrend: $("#rateTrend"),
    hotspotList: $("#hotspotList"),
    hotspotFocus: $("#hotspotFocus"),
    latestLocation: $("#latestLocation"),
    latestAge: $("#latestAge"),
    latestDistance: $("#latestDistance"),
    mapRegion: $("#mapRegion"),
    coordinates: $("#coordinates"),
    mapMessage: $("#mapMessage"),
    mapMessageTitle: $("#mapMessageTitle"),
    mapMessageBody: $("#mapMessageBody"),
    mapMessageAction: $("#mapMessageAction"),
    historyState: $("#historyState"),
    clock: $("#clock"),
    toastStack: $("#toastStack"),
    appVersion: $("#appVersion"),
  };

  const persisted = readSettings();
  const state = {
    map: null,
    tileLayer: null,
    baseMap: null,
    strikeLayer: null,
    flashLayer: null,
    activeFlashes: 0,
    rangeLayer: null,
    homeLayer: null,
    strikes: new Map(),
    strikeTimeline: [],
    strikeTimelineStart: 0,
    pendingWrites: new Map(),
    writeTimer: null,
    databaseMaintenanceTimer: null,
    themeRefreshing: false,
    openCells: new Map(),
    flashCounts: [],
    satelliteClock: new Map(),
    counted: new Map(),
    selectedWindow: persisted.window || "live",
    radiusMiles: persisted.radiusMiles || 20,
    notificationsEnabled: Boolean(persisted.notificationsEnabled),
    keepWatching: persisted.keepWatching === true,
    rainOutlook: persisted.rainOutlook === true,
    storm: null, // What is on its way, from core/outlook.js.
    rainAnswer: null,
    lastStormAt: 0,
    userLocation: validLocation({ latitude: persisted.userLocation?.lat,
      longitude: persisted.userLocation?.lon, accuracy: persisted.userLocation?.accuracy })
      ? persisted.userLocation : null,
    lastAlertAt: 0,
    lastStrike: null,
    strikeMarkers: new Map(),
    selectedStrikeId: null,
    hoveredStrikeId: null,
    renderTimer: null,
    statsTimer: null,
    lastStatsUpdate: 0,
    latestStrikeDirty: false,
    distanceCache: new WeakMap(),
    distanceLatitude: null,
    distanceLongitude: null,
    hotspots: [],
    hotspotSignature: null,
    db: null,
    revisionHistory: null,
    providerHealth: {},
    demoTimer: null,
    loadedHistoryCount: 0,
    themeSource: persisted.themeSource === "custom" ? "custom" : "system",
    themeMode: ["light", "dark"].includes(persisted.themeMode) ? persisted.themeMode : "auto",
    readingScale: readRangeSetting(persisted.readingScale,1,1,1.4),
    timeZone: persisted.timeZone === "system" ? "system" : "uk",
    hazardAlerts: globalThis.StormtraceHazardAlerts?.readSettings(persisted.hazardAlerts) || {},
    lastNearbyStrikeAt: 0,
    closestNearby: null,
    homeLightning: "starting",
    homeGaps: false,
    coverage: new core.LightningCoverage(), // From when each satellite's lightning is known without a break.
    // A brand-new install has no saved settings; existing users never see the welcome.
    welcomeSeen: persisted.welcomeSeen === true || Object.keys(persisted).length > 0,
    mapBrightness: readRangeSetting(persisted.mapBrightness, 100, 70, 140),
    mapOpacity: readRangeSetting(persisted.mapOpacity, 100, 55, 100),
    mapShade: readRangeSetting(persisted.mapShade, 10, 0, 60),
    systemPalette: FALLBACK_PALETTE,
    customPalette: persisted.customPalette || null,
    activePalette: FALLBACK_PALETTE,
    paletteVersion: 0,
    strikeAge: STRIKE_AGE,
    themeSignature: "",
    monitoringPaused: false,
  };

  // Declared before init() runs so start-up code can never reach them uninitialized.
  // Looking at every storm takes up to 25 ms, so not with every flash.
  const STORM_LOOK_MS = 20000;
  let stormAt = 0, stormKey = "", rainAskedAt = -Infinity, rainTurn = 0;
  let hazardAlerts = null, watchTurns = null, watched = null, historyLoaded = false, alertsWaiting = false;
  let barSignature = "", barPublishedAt = 0;
  let zoomSteps = 0, zoomAnimating = false;

  init();

  async function init() {
    bindControls();
    applyReadingScale();
    $("#readingScale").value=String(state.readingScale);
    UI.setTimeZone(state.timeZone);
    $("#timeZoneSetting").value=state.timeZone;
    let mapHazards = null;
    globalThis.StormtraceFloods.mountFloods({ demo: isDemo, showOnMap: (event, health, cached) => mapHazards?.showFlood(event, health, cached) });
    globalThis.StormtracePublicHazards.mount({ demo: isDemo, getMap: () => state.map });
    globalThis.StormtraceWarnings.mountWarnings({ getLocation: () => state.userLocation, demo: isDemo });
    globalThis.StormtraceWarningMap?.mount({demo:isDemo});
    await refreshAppMetadata();
    if (nativeBridge && !isDemo) {
      // Before anything is checked, so what the background watcher already announced is not announced again.
      watchTurns = globalThis.StormtraceWatch.create({ describe: describeWatch, onReply: takeOverWatch });
      await watchTurns.start();
    }
    describeLightningSource();
    updateClock();
    setInterval(() => { updateClock(); updateRelativeTimes(); }, 10000);
    updateRadiusUI();
    updateMapAppearanceUI();
    updateNotificationUI();
    await refreshOmarchyTheme();
    setInterval(refreshOmarchyTheme, 5000);
    window.addEventListener("focus", refreshOmarchyTheme);
    setInterval(() => {
      settleCells(); archiveOlderCells(); trimMemory(); scheduleRender(); scheduleStats();
      // A warning can end between two checks.
      hazardAlerts?.refresh();
      // The bar icon keeps watch while the window is hidden.
      if (document.hidden) updateProximityStats();
      askRain();
    }, 60000);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", () => saveOpenCells());
    // The desktop window asks before it goes, and waits for the answer.
    window.addEventListener("stormtrace:closing", (event) => {
      event.preventDefault();
      const saved = () => postNativeAction("saved");
      // When the background watcher goes on alone, it needs the place and what was already announced.
      saveOpenCells(() => { if (watchTurns) watchTurns.release({ watch: event.detail?.watch === true, track: state.userLocation && core.packCells(core.stormHistory(state.strikeTimeline.slice(timelineIndexAtOrAfter(clock.now() - 80 * 60 * 1000)), state.userLocation, clock.now())) }).then(saved, saved); else saved(); });
    });

    if (!window.L) {
      showMapMessage("Map engine unavailable", "The map library could not load. Check the connection, then retry.");
      setStatus("error", "Offline", "Map library unavailable");
      return;
    }

    initMap();
    if (!state.welcomeSeen && !isDemo) $('#welcomeDialog')?.showModal?.();
    globalThis.StormtraceRadar.mountRadar({ map: state.map, demo: isDemo, place: () => state.userLocation });
    mapHazards = globalThis.StormtraceMapHazards.mount({ map: state.map, demo: isDemo, notify: toast });
    startHazardAlerts();
    askRain();
    globalThis.StormtraceEarthquakes.mountEarthquakes({ map: state.map, demo: isDemo, mapHazards });
    await startReceiver();
  }

  async function refreshAppMetadata() {
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      if (!response.ok) return;
      const payload = await response.json();
      if (/^\d+\.\d+\.\d+$/.test(payload.version)) {
        els.appVersion.textContent = `v${payload.version}`;
        if (!els.updatePanel?.dataset?.state) els.updateStatus.textContent = `Installed v${payload.version}`;
      }
    } catch { /* the connection status already reports local server failures */ }
  }

  async function startReceiver() {
    if (isDemo) {
      startDemo();
      return;
    }

    state.db = await openDatabase().catch(() => null);
    if (state.db) scheduleDatabaseMaintenance(5000);
    // Open storage before receiving live strikes so early arrivals can persist.
    // Cached and provider history can then merge without delaying the feed.
    initializeRevisionHistory();
    connectFeed();
    await loadHistory();
    await loadProviderHistory();
  }

  function handleVisibilityChange() {
    if (document.hidden) {
      clearTimeout(state.renderTimer);
      state.renderTimer = null;
      clearTimeout(state.statsTimer);
      state.statsTimer = null;
      saveOpenCells();
    } else {
      lightningFeed.refresh();
      state.latestStrikeDirty = true;
      updateClock();
      refreshOmarchyTheme();
      scheduleRender();
      scheduleStats(true);
    }
  }

  function setLightningVisible(visible) {
    if (visible) state.map.addLayer(state.strikeLayer); else state.map.removeLayer(state.strikeLayer);
    if (!visible) state.flashLayer?.clearLayers();
    document.querySelector('.map-overlay.legend').hidden = !visible;
    document.querySelector('.latest-strip').hidden = !visible;
    updateLayersSummary();
  }

  // The Layers summary names what is drawn on the main map while the panel is closed.
  function updateLayersSummary() {
    const names = [["#mapLightning", "Lightning"], ["#radarButton", "Radar"], ["#mapFloods", "Floods"], ["#mapQuakes", "Earthquakes"]]
      .filter(([id]) => $(id)?.checked).map(([, name]) => name);
    const selected = $("#selectedHazardRow");
    if (selected && !selected.hidden) names.push("1 selected");
    $("#layersSummary").textContent = names.length ? names.join(" · ") : "None on";
  }

  function showHazardSelection(label) {
    $("#selectedHazardLabel").textContent = label || "Map event";
    $("#selectedHazardRow").hidden = false;
    // Open Layers at its top, where the selection and Clear sit; wait if a popup is using that space.
    $("#layersPanel").scrollTop = 0;
    if (state.mapPopupOpen) state.pendingLayersOpen = true; else $("#layersPanel").open = true;
    updateLayersSummary();
  }

  function clearHazardSelection() {
    $("#selectedHazardRow").hidden = true;
    updateLayersSummary();
  }

  // Keep location feedback visible after the toolbar request, including on narrow windows.
  function revealLocationFeedback() {
    setPane("details");
    $("#locationGroup").scrollIntoView?.({ block: "nearest" });
  }

  // Narrow windows show the map and the sidebar as two panes.
  function setPane(pane) {
    document.body.dataset.pane = pane;
    $$("[data-pane-target]").forEach((button) => { const active = button.dataset.paneTarget === pane; button.classList.toggle("active", active); button.setAttribute("aria-pressed", String(active)); });
    if (pane === "map") state.map?.invalidateSize?.();
  }

  function initMap() {
    UI.sizePopups(L);
    UI.fitPanels([...document.querySelectorAll(".dialog-card:not(.hazard-dialog-card), .layers-panel")]);
    state.map = L.map("map", {
      center: [18, 6],
      zoom: 2,
      minZoom: 2,
      maxZoom: 18,
      zoomControl: false,
      attributionControl: false,
      worldCopyJump: true,
      maxBoundsViscosity: 1,
      preferCanvas: true,
    });

    const keepMap = (again) => {
      state.baseMap?.stop();
      return state.baseMap = globalThis.StormtraceBaseMap.keepLoaded({
        again, onLoaded: () => { els.mapMessage.hidden = true; },
        onProblem: () => showMapMessage("Map not loaded", "The map service could not be reached. Stormtrace keeps trying."),
      });
    };
    const useRasterMap = (slow = false) => {
      // Software-rendered WebKit installations may not support WebGL2.
      if (state.tileLayer) state.map.removeLayer(state.tileLayer);
      const kept = keepMap(() => tiles.redraw());
      state.tileLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19, crossOrigin: true,
      });
      const tiles = state.tileLayer;
      tiles.on("tileload", () => kept.loaded()).on("tileerror", () => kept.failed()).addTo(state.map);
      applyMapAppearance();
      toast("Standard map loaded", `${slow ? "The detailed map took too long to load" : "The detailed map needs WebGL2"}, so standard map tiles are shown. Search results still use English.`);
    };
    window.addEventListener("online", () => state.baseMap?.refresh());
    try {
      // MapLibre 6 needs WebGL2 and reports its absence as an event, not an exception.
      if (!UI.vectorMapAvailable()) throw new Error("vector map unavailable");
      state.tileLayer = L.maplibreGL({
        style: VECTOR_STYLE,
        attributionControl: false,
      }).addTo(state.map);
      // Safety net: a WebGL failure or a map that never loads (for example a
      // blocked module worker) falls back to raster tiles instead of a blank map.
      const vector = state.tileLayer, gl = vector.getMaplibreMap?.();
      let loaded = false;
      const kept = keepMap(() => gl.setStyle(VECTOR_STYLE, { diff: false }));
      gl?.once?.("load", () => { loaded = true; });
      // The description of the map can arrive while every piece of it fails: only a piece makes it a map.
      gl?.on?.("sourcedata", (event) => { if (event.sourceId === "openmaptiles" && event.tile) kept.loaded(); });
      gl?.on?.("error", (event) => {
        if (state.tileLayer !== vector) return;
        const { message = event?.message, status } = event?.error || {};
        if (/webgl|context/i.test(String(message || ""))) { if (!loaded) useRasterMap(); }
        // A tile the service does not have is no trouble; no answer is.
        else if (!(status >= 400 && status < 500)) kept.failed();
      });
      setTimeout(() => { if (!loaded && !kept.missing && state.tileLayer === vector) useRasterMap(true); }, 30000);
    } catch (error) {
      useRasterMap();
    }
    applyMapAppearance();

    state.strikeLayer = L.layerGroup().addTo(state.map);
    // Strikes draw on the overlay canvas; flashes are DOM markers just above it.
    state.map.createPane("strikeFlash");
    state.map.getPane("strikeFlash").style.zIndex = 450;
    state.map.getPane("strikeFlash").style.pointerEvents = "none";
    state.flashLayer = L.layerGroup().addTo(state.map);
    $("#mapLightning").addEventListener("change", (event) => {
      setLightningVisible(event.target.checked);
    });
    state.rangeLayer = L.layerGroup().addTo(state.map);
    state.homeLayer = L.layerGroup().addTo(state.map);

    state.map.on("moveend zoomend", () => {
      updateMapReadout();
      scheduleRender();
      // Moving to another part of the world can need another satellite.
      lightningFeed.refresh();
    });
    state.map.on("click", setMapLocation);
    // Map overlays sit above Leaflet's popup pane, so keep popups clear of them:
    // collapse Layers while a popup is open and pad auto-panning past the bars.
    state.map.on("popupopen", () => { state.mapPopupOpen = true; const panel = $("#layersPanel"); if (panel) panel.open = false; });
    state.map.on("popupclose", () => { state.mapPopupOpen = false; if (state.pendingLayersOpen) { state.pendingLayersOpen = false; $("#layersPanel").open = true; } });
    // Keep the world filling the map: no panning past the Mercator edge and a
    // minimum zoom at which the world is as tall as the map. A popup near the
    // edge may still pan past it to stay readable; the map settles on close.
    const world = L.latLngBounds([-85.0511, -1e6], [85.0511, 1e6]);
    const fitWorld = () => state.map.setMinZoom(UI.worldMinZoom(state.map.getSize().y));
    state.map.setMaxBounds(world);
    state.map.on("autopanstart", () => state.map.setMaxBounds(null));
    state.map.on("popupclose", () => state.map.setMaxBounds(world));
    trackZoomAnimation(state.map);
    state.map.on("resize", fitWorld);
    fitWorld();
    updateMapReadout();
    updateLocationLayers();
  }

  // Leaflet ignores zoom requests made during a zoom animation, so queue quick
  // repeated presses and apply them when it ends. Steps land on whole levels
  // even when the size-fitted minimum zoom is fractional.
  function trackZoomAnimation(map) {
    map.on("zoomstart", () => { zoomAnimating = true; });
    map.on("zoomend", () => { zoomAnimating = false; applyZoomSteps(); });
  }
  function stepZoom(delta) {
    if (!state.map) return;
    zoomSteps += delta;
    if (!zoomAnimating) applyZoomSteps();
  }
  function applyZoomSteps() {
    const map = state.map, steps = zoomSteps;
    zoomSteps = 0;
    if (!map || !steps) return;
    const zoom = map.getZoom(), base = steps > 0 ? Math.floor(zoom) : Math.ceil(zoom);
    const target = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), base + steps));
    if (target !== zoom) map.setZoom(target);
  }

  function bindControls() {
    $("#themeMode")?.addEventListener("change", (event) => {
      state.themeMode = ["light", "dark"].includes(event.target.value) ? event.target.value : "auto";
      applyActivePalette();
      saveSettings();
      syncThemeDialog();
    });
    $("#readingScale").addEventListener("change",event=>{state.readingScale=readRangeSetting(event.target.value,1,1,1.4);applyReadingScale();saveSettings();});
    $("#timeZoneSetting").addEventListener("change",event=>{state.timeZone=event.target.value==="system"?"system":"uk";UI.setTimeZone(state.timeZone);updateClock();UI.refreshPopupHealth();saveSettings();});
    els.monitorButton.addEventListener("click", toggleMonitoring);
    els.refreshButton.addEventListener("click", reconnectFeed);
    els.windowModeButton.addEventListener("click", () => postNativeAction("toggle-fullscreen"));
    $('#retrySettingsSave')?.addEventListener('click',saveSettings);
    $('#clearSelectedHazard')?.addEventListener('click',()=>document.dispatchEvent(new Event('clearselectedhazard')));
    document.addEventListener('hazardselected',event=>showHazardSelection(event.detail?.label));
    document.addEventListener('clearselectedhazard',clearHazardSelection);
    for (const id of ['#mapLightning','#radarButton','#mapFloods','#mapQuakes']) $(id)?.addEventListener('change',updateLayersSummary);
    // The toolbar Radar button is a shortcut to the same Layers checkbox, so the two cannot disagree.
    $('#radarNavButton')?.addEventListener('click',()=>{ $('#radarButton')?.click(); if ($('#radarButton')?.checked) $('#radarPanel')?.focus?.(); });
    $('#radarButton')?.addEventListener('change',()=>$('#radarNavButton')?.setAttribute('aria-pressed',String(Boolean($('#radarButton').checked))));
    $$("[data-pane-target]").forEach((button) => button.addEventListener("click", () => setPane(button.dataset.paneTarget)));
    $('#shortcutsButton')?.addEventListener('click',()=>els.shortcutsDialog?.showModal());
    const welcome = $('#welcomeDialog');
    welcome?.addEventListener('close', () => { if (!state.welcomeSeen) { state.welcomeSeen = true; saveSettings(); } });
    $('#welcomeLocate')?.addEventListener('click', () => { welcome.close(); requestLocation(); revealLocationFeedback(); });
    $('#welcomePick')?.addEventListener('click', () => { welcome.close(); if (!choosingMapLocation) toggleMapLocation(); });
    const hazardControls = { "#alertStorms": "storms", "#alertWarnings": "warnings", "#alertFloods": "floods", "#alertQuakes": "quakes" };
    for (const [id, key] of Object.entries(hazardControls)) {
      const input = $(id); if (!input) continue;
      input.checked = Boolean(state.hazardAlerts[key]);
      input.addEventListener("change", () => { state.hazardAlerts = { ...state.hazardAlerts, [key]: Boolean(input.checked) }; saveSettings(); hazardAlerts?.check(); renderHazardAlerts(); });
    }
    for (const [id, key] of [["#alertQuakeMagnitude", "quakeMagnitude"], ["#alertQuakeRadius", "quakeRadiusMiles"]]) {
      const select = $(id); if (!select) continue;
      if (state.hazardAlerts[key] != null) select.value = String(state.hazardAlerts[key]);
      select.addEventListener("change", () => { state.hazardAlerts = globalThis.StormtraceHazardAlerts?.readSettings({ ...state.hazardAlerts, [key]: Number(select.value) }) || state.hazardAlerts; saveSettings(); hazardAlerts?.check(); });
    }
    const rainOutlook = $("#rainOutlookToggle");
    rainOutlook.checked = state.rainOutlook;
    rainOutlook.addEventListener("change", () => { state.rainOutlook = rainOutlook.checked; saveSettings(); watchTurns?.start(); askRain(true); });
    const keepWatching = $("#keepWatchingToggle");
    keepWatching.checked = state.keepWatching;
    keepWatching.addEventListener("change", () => { state.keepWatching = keepWatching.checked; saveSettings(); watchTurns?.start(); });
    shareKeepWatching();
    els.exitButton.addEventListener("click", () => {
      els.exitButton.disabled = true;
      postNativeAction("quit");
    });
    window.addEventListener("stormtrace:fullscreen-change", (event) => {
      updateWindowModeButton(Boolean(event.detail?.fullscreen));
    });
    els.themeButton.addEventListener("click", () => {
      syncThemeDialog();
      els.themeDialog.showModal();
    });
    els.infoButton.addEventListener("click", () => els.infoDialog.showModal());
    els.checkUpdateButton.addEventListener("click", checkForUpdates);
    $('#map').addEventListener('click',event=>{if(event.target.closest?.('[data-close-popup]'))state.map?.closePopup?.();});
    els.mapMessageAction.addEventListener("click", () => location.reload());
    $("#zoomIn").addEventListener("click", () => stepZoom(1));
    $("#zoomOut").addEventListener("click", () => stepZoom(-1));
    $("#worldView").addEventListener("click", () => state.map?.setView([18, 6], 2));
    $("#setHere").addEventListener("click", toggleMapLocation);
    els.locationButton.addEventListener("click", () => { requestLocation(); revealLocationFeedback(); });
    els.enableLocationButton.addEventListener("click", requestLocation);
    els.approximateLocationButton.addEventListener("click", useApproximateLocation);
    els.manualLocationForm.addEventListener("submit", setManualLocation);
    els.notificationToggle.addEventListener("change", toggleNotifications);
    els.radiusRange.addEventListener("input", () => {
      state.radiusMiles = Number(els.radiusRange.value);
      updateRadiusUI();
      updateLocationLayers();
      updateProximityStats();
      saveSettings();
    });
    els.hotspotFocus.addEventListener("click", () => focusHotspot(0));
    els.hotspotList.addEventListener("click", (event) => activateHotspotRow(event.target));
    els.hotspotList.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") activateHotspotRow(event.target);
    });

    $$(".theme-source-button").forEach((button) => {
      button.addEventListener("click", () => selectThemeSource(button.dataset.themeSource));
    });
    els.paletteGrid.querySelectorAll('input[type="color"]').forEach((input) => {
      input.addEventListener("input", () => {
        const key = input.dataset.paletteKey;
        paletteDraft = { ...(paletteDraft || state.customPalette || editablePalette(state.systemPalette)), [key]: input.value };
        input.nextElementSibling.textContent = input.value;
        $("#appearanceState").textContent="Colour edits are pending. Select Apply custom colours to use and save them; closing leaves the applied colours unchanged.";
      });
    });
    els.resetCustomTheme.addEventListener("click", () => {
      state.customPalette = editablePalette(shownSystemPalette());
      selectThemeSource("custom");
      syncThemeDialog();
    });
    els.applyCustomTheme.addEventListener("click", () => {
      state.themeSource = "custom";
      if (paletteDraft) state.customPalette = paletteDraft;
      applyActivePalette();
      saveSettings();
      syncThemeDialog();
      $("#appearanceState").textContent="Custom colours applied. Other appearance settings apply immediately.";
      toast("Custom colours applied", "Check the save-status message if profile storage is unavailable.");
    });

    els.mapBrightness.addEventListener("input", () => {
      state.mapBrightness = Number(els.mapBrightness.value);
      applyMapAppearance();
      saveSettings();
    });
    els.mapOpacity.addEventListener("input", () => {
      state.mapOpacity = Number(els.mapOpacity.value);
      applyMapAppearance();
      saveSettings();
    });
    els.mapShade.addEventListener("input", () => {
      state.mapShade = Number(els.mapShade.value);
      applyMapAppearance();
      saveSettings();
    });

    $$(".segment[data-window]").forEach((button) => {
      button.addEventListener("click", () => selectWindow(button.dataset.window));
    });
    syncWindowButtons();

    // A highlighted result belongs to the query that produced it.
    els.placeSearch.addEventListener("input", () => { if (searchSelection < 0) return; searchSelection = -1; els.searchResults.querySelectorAll('.search-result').forEach((n) => n.setAttribute('aria-selected', 'false')); els.placeSearch.removeAttribute?.('aria-activedescendant'); });
    els.placeSearch.addEventListener("keydown", (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const options=[...els.searchResults.querySelectorAll('.search-result')];if(options.length){event.preventDefault();searchSelection=(searchSelection+(event.key==='ArrowDown'?1:-1)+options.length)%options.length;options.forEach((n,i)=>n.setAttribute('aria-selected',String(i===searchSelection)));els.placeSearch.setAttribute('aria-activedescendant',options[searchSelection].id);}
      }
      if (event.key === "Enter") {
        event.preventDefault();
        if(searchSelection>=0&&!els.searchResults.hidden)els.searchResults.querySelectorAll('.search-result')[searchSelection]?.click();else runSearch(els.placeSearch.value);
      }
      if (event.key === "Escape") hideSearchResults();
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest(".search-wrap")) hideSearchResults();
    });

    document.addEventListener("keydown", (event) => {
      const key = event.key.toLowerCase();
      if (key === "f11" && nativeBridge) {
        event.preventDefault();
        postNativeAction("toggle-fullscreen");
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === "q" && nativeBridge) {
        event.preventDefault();
        postNativeAction("quit");
        return;
      }
      if (key === "escape" && choosingMapLocation) toggleMapLocation();
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]') || event.target.matches('input, textarea, select, [contenteditable="true"]')) return;
      if (key === "/") {
        event.preventDefault();
        els.placeSearch.focus();
      } else if (key === "r") reconnectFeed();
      else if (key === "p") toggleMonitoring();
      else if (key === "l") selectWindow("live");
      else if (key === "g") requestLocation();
      else if (key === "n") {
        els.notificationToggle.checked = !els.notificationToggle.checked;
        toggleNotifications();
      } else if (key === "?") els.shortcutsDialog?.showModal();
      else if (key === "+" || key === "=") stepZoom(1);
      else if (key === "-") stepZoom(-1);
    });
  }

  async function refreshOmarchyTheme() {
    if (document.hidden || state.themeRefreshing) return;
    state.themeRefreshing = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch("/api/theme", { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(`Theme endpoint returned ${response.status}`);
      const payload = await response.json();
      // Theme files may be temporarily unavailable while Omarchy switches them.
      if (!payload.available && state.themeSignature) return;
      const signature = JSON.stringify(payload);
      if (signature === state.themeSignature) return;
      state.themeSignature = signature;
      state.systemPalette = payload.available ? paletteFromOmarchy(payload) : FALLBACK_PALETTE;
      if (!state.customPalette) state.customPalette = editablePalette(state.systemPalette);
      applyActivePalette();
      syncThemeDialog();
    } catch {
      // Keep the last applied palette on transient failures and retry next time.
      if (!state.themeSignature) {
        if (!state.customPalette) state.customPalette = editablePalette(FALLBACK_PALETTE);
        applyActivePalette();
      }
    } finally {
      clearTimeout(timeout);
      state.themeRefreshing = false;
    }
  }

  function paletteFromOmarchy(payload) {
    const colors = payload.colors || {};
    return {
      name: payload.name || "Omarchy",
      mode: payload.mode === "light" ? "light" : "dark",
      bg: validCssColor(colors.darker_background, FALLBACK_PALETTE.bg),
      surface: validCssColor(colors.dark_background, colors.background || FALLBACK_PALETTE.surface),
      surface2: validCssColor(colors.background, FALLBACK_PALETTE.surface2),
      surface3: validCssColor(colors.lighter_background, colors.selection || FALLBACK_PALETTE.surface3),
      text: validCssColor(colors.foreground, FALLBACK_PALETTE.text),
      brightText: validCssColor(colors.bright_foreground, colors.foreground || FALLBACK_PALETTE.brightText),
      muted: validCssColor(colors.muted, colors.dark_foreground || FALLBACK_PALETTE.muted),
      muted2: validCssColor(colors.dark_foreground, colors.muted || FALLBACK_PALETTE.muted2),
      violet: validCssColor(colors.accent, colors.magenta || FALLBACK_PALETTE.violet),
      violetBright: validCssColor(colors.bright_magenta, colors.accent || FALLBACK_PALETTE.violetBright),
      magenta: validCssColor(colors.magenta, colors.accent || FALLBACK_PALETTE.magenta),
      cyan: validCssColor(colors.cyan, FALLBACK_PALETTE.cyan),
      blue: validCssColor(colors.blue, FALLBACK_PALETTE.blue),
      yellow: validCssColor(colors.yellow, FALLBACK_PALETTE.yellow),
      danger: validCssColor(colors.red, FALLBACK_PALETTE.danger),
      line: validCssColor(colors.selection, FALLBACK_PALETTE.line),
      lineBright: validCssColor(colors.accent, FALLBACK_PALETTE.lineBright),
    };
  }

  function editablePalette(palette) {
    return Object.fromEntries(["bg", "surface", "surface2", "surface3", "text", "muted", "violet", "magenta", "cyan", "yellow"]
      .map((key) => [key, toHexColor(palette[key], FALLBACK_PALETTE[key])])) ;
  }

  function derivedCustomPalette(editable) {
    const base = { ...editablePalette(FALLBACK_PALETTE), ...(editable || {}) };
    return {
      ...base,
      name: "Custom",
      mode: colorLuminance(base.bg) > 0.58 ? "light" : "dark",
      brightText: mixHex(base.text, base.bg, 0.05),
      muted2: mixHex(base.muted, base.bg, 0.34),
      violetBright: mixHex(base.violet, base.text, 0.24),
      blue: mixHex(base.violet, base.cyan, 0.5),
      danger: mixHex(base.magenta, "#ff453a", 0.42),
      line: mixHex(base.surface3, base.text, 0.18),
      lineBright: mixHex(base.violet, base.text, 0.34),
    };
  }

  // A light or dark counterpart of an Omarchy palette for the opposite mode. Surfaces
  // and text are rebuilt from the theme's own colours; accents keep their hue but are
  // shifted until they read against the new background.
  function modePalette(palette, mode) {
    if (mode !== "light" && mode !== "dark") return palette;
    const current = palette.mode === "light" || colorLuminance(toHexColor(palette.bg)) > 0.58 ? "light" : "dark";
    if (current === mode) return palette;
    const hex = (key) => toHexColor(palette[key], FALLBACK_PALETTE[key]);
    const light = mode === "light";
    const paper = light ? "#ffffff" : "#000000", ink = light ? "#000000" : "#ffffff";
    // The old text colour carries the theme's tint into the new background, and back.
    const tint = hex("text"), shade = hex("bg");
    const bg = mixHex(tint, paper, light ? 0.93 : 0.88);
    const step = (amount) => mixHex(bg, light ? mixHex(tint, ink, 0.2) : mixHex(tint, ink, 0.1), amount);
    const text = ensureContrast(mixHex(shade, ink, light ? 0.15 : 0.08), bg, 10);
    const accent = (key, minimum) => ensureContrast(hex(key), bg, minimum);
    const violet = accent("violet", 3.4);
    return {
      name: palette.name, mode,
      bg, surface: step(light ? 0.035 : 0.04), surface2: step(light ? 0.07 : 0.08), surface3: step(light ? 0.12 : 0.13),
      text, brightText: ensureContrast(mixHex(text, ink, 0.4), bg, 12),
      muted: ensureContrast(mixHex(hex("muted"), text, 0.2), bg, 4.8), muted2: ensureContrast(hex("muted2"), bg, 3.2),
      violet, violetBright: accent("violetBright", 4.5), magenta: accent("magenta", 3.4), cyan: accent("cyan", 3.4),
      blue: accent("blue", 3.4), yellow: accent("yellow", 2.4), danger: accent("danger", 4.5),
      line: mixHex(bg, text, light ? 0.16 : 0.2), lineBright: mixHex(violet, bg, 0.3),
    };
  }

  // The Omarchy palette as shown, including any light or dark choice.
  function shownSystemPalette() { return modePalette(state.systemPalette, state.themeMode); }

  function applyActivePalette() {
    const palette = state.themeSource === "custom" ? derivedCustomPalette(state.customPalette) : shownSystemPalette();
    state.activePalette = palette;
    state.paletteVersion += 1;
    const root = document.documentElement;
    const variables = {
      "--bg": palette.bg, "--surface": palette.surface, "--surface-2": palette.surface2,
      "--surface-3": palette.surface3, "--text": readable(palette.text, palette), "--bright-text": palette.brightText,
      "--text-secondary": readable(mixHex(palette.text, palette.muted, 0.28), palette), "--text-tertiary": readable(mixHex(palette.text, palette.muted, 0.48), palette),
      "--muted": palette.muted, "--muted-2": palette.muted2, "--violet": palette.violet,
      "--violet-bright": readable(palette.violetBright, palette), "--magenta": palette.magenta, "--cyan": palette.cyan,
      "--blue": palette.blue, "--yellow": palette.yellow, "--danger": readable(palette.danger, palette),
      "--line": palette.line, "--line-bright": palette.lineBright,
    };
    Object.entries(variables).forEach(([key, value]) => root.style.setProperty(key, value));
    document.body.dataset.systemMode = palette.mode;
    root.style.colorScheme = palette.mode;
    els.themeButton.title = state.themeSource === "system" ? `Appearance · following Omarchy (${state.systemPalette.name})` : "Appearance · custom colours";
    applyPopupPalette(palette);
    state.strikeAge = strikeAgePalette(palette);
    const age = state.strikeAge;
    Object.entries({ "--age-now": age.now, "--age-recent": age.recent, "--age-old": age.old, "--age-stroke": age.stroke })
      .forEach(([key, value]) => root.style.setProperty(key, value));
    updateLocationLayers();
    scheduleRender();
  }

  /** The theme's own text colour, shifted only as far as it takes to read on each of the page's surfaces. */
  function readable(colour, palette) {
    return ["bg", "surface", "surface2", "surface3"].reduce((text, surface) => ensureContrast(text, toHexColor(palette[surface], FALLBACK_PALETTE[surface]), 4.5), toHexColor(colour, FALLBACK_PALETTE.text));
  }

  // Dialogs and popups need opaque, high-contrast surfaces in every palette.
  function applyPopupPalette(palette) {
    const bg = mixHex(palette.surface2, palette.bg, 0.35);
    const surface = mixHex(palette.surface3, bg, 0.4);
    const text = ensureContrast(palette.text, bg, 7);
    const variables = {
      "--popup-bg": bg, "--popup-surface": surface, "--popup-text": text,
      "--popup-muted": ensureContrast(mixHex(palette.muted, text, 0.35), bg, 4.5),
      "--popup-line": mixHex(palette.lineBright, text, 0.15),
      "--popup-accent": palette.violet,
      "--popup-accent-bright": ensureContrast(palette.violetBright, bg, 4.5),
    };
    Object.entries(variables).forEach(([key, value]) => document.documentElement.style.setProperty(key, value));
  }

  // Newest strikes take the theme's yellow, recent ones its accent and older ones a muted accent.
  function strikeAgePalette(palette) {
    const hex = (key) => toHexColor(palette[key], FALLBACK_PALETTE[key]);
    const now = hex("yellow"), recent = hex("violet");
    const stroke = palette.mode === "light" ? mixHex(hex("text"), "#000000", 0.3) : mixHex(hex("bg"), "#000000", 0.4);
    const legible = (fill) => contrastRatio(fill, stroke) >= 3;
    // Prefer a muted magenta; a theme whose magenta sits near its accent uses its muted colour.
    const old = [mixHex(hex("magenta"), hex("muted"), 0.45), hex("muted"), mixHex(hex("magenta"), hex("text"), 0.5)]
      .find((fill) => colorDistance(now, fill) >= 120 && colorDistance(recent, fill) >= 60 && legible(fill));
    return old && colorDistance(now, recent) >= 120 && legible(now) && legible(recent) ? { now, recent, old, stroke } : STRIKE_AGE;
  }

  function colorDistance(first, second) {
    const a = toHexColor(first).slice(1), b = toHexColor(second).slice(1);
    return Math.hypot(...[0, 2, 4].map((offset) => parseInt(a.slice(offset, offset + 2), 16) - parseInt(b.slice(offset, offset + 2), 16)));
  }

  function contrastRatio(a, b) {
    const [high, low] = [colorLuminance(a), colorLuminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  }

  function ensureContrast(foreground, background, minimum) {
    let target = colorLuminance(background) > 0.4 ? "#000000" : "#ffffff";
    // On a middling background only one of the two may be able to reach it.
    if (contrastRatio(target, background) < minimum) target = contrastRatio("#000000", background) > contrastRatio("#ffffff", background) ? "#000000" : "#ffffff";
    let colour = toHexColor(foreground, target);
    for (let step = 0; step < 10 && contrastRatio(colour, background) < minimum; step++) colour = mixHex(colour, target, 0.25);
    return colour;
  }

  function applyMapAppearance() {
    document.documentElement.style.setProperty("--map-brightness", String(state.mapBrightness / 100));
    document.documentElement.style.setProperty("--map-shade-opacity", String(state.mapShade / 100));
    if (state.tileLayer?.setOpacity) state.tileLayer.setOpacity(state.mapOpacity / 100);
    else if (state.tileLayer?.getContainer()) state.tileLayer.getContainer().style.opacity = String(state.mapOpacity / 100);
    updateMapAppearanceUI();
  }

  function updateMapAppearanceUI() {
    const controls = [
      [els.mapBrightness, els.mapBrightnessValue, state.mapBrightness, 70, 140],
      [els.mapOpacity, els.mapOpacityValue, state.mapOpacity, 55, 100],
      [els.mapShade, els.mapShadeValue, state.mapShade, 0, 60],
    ];
    controls.forEach(([input, output, value, min, max]) => {
      if (!input || !output) return;
      input.value = String(value);
      output.textContent = `${value}%`;
      input.style.setProperty("--range-fill", `${((value - min) / (max - min)) * 100}%`);
    });
  }

  function selectThemeSource(source) {
    state.themeSource = source === "custom" ? "custom" : "system";
    if (!state.customPalette) state.customPalette = editablePalette(state.systemPalette);
    applyActivePalette();
    saveSettings();
    syncThemeDialog();
    if (state.themeSource === "system") toast("Following Omarchy", `${state.systemPalette.name} is now driving Stormtrace.`);
  }

  /** Colours being tried in the dialog. Whenever it shows the applied ones again, these are forgotten. */
  let paletteDraft = null;
  function syncThemeDialog() {
    paletteDraft = null;
    if (!els.paletteGrid) return;
    els.currentThemeName.textContent = state.systemPalette.name || "Current system theme";
    const modeSelect = $("#themeMode");
    if (modeSelect) {
      modeSelect.value = state.themeMode;
      // Custom colours set their own light or dark look.
      modeSelect.disabled = state.themeSource === "custom";
      $("#themeModeNote").textContent = state.themeSource === "custom" ? "Custom colours set their own light or dark look." : state.themeMode === "auto" ? `Following ${state.systemPalette.name || "Omarchy"}, which is ${state.systemPalette.mode}.` : `A ${state.themeMode} version of ${state.systemPalette.name || "your Omarchy theme"}, keeping its accent colours.`;
    }
    $$(".theme-source-button").forEach((button) => {button.classList.toggle("active", button.dataset.themeSource === state.themeSource);button.setAttribute("aria-pressed",String(button.dataset.themeSource===state.themeSource));});
    const sourcePalette = state.themeSource === "custom" ? (state.customPalette || editablePalette(shownSystemPalette())) : editablePalette(shownSystemPalette());
    els.paletteGrid.classList.toggle("system-locked", state.themeSource === "system");
    els.applyCustomTheme.disabled = state.themeSource === "system";
    els.applyCustomTheme.title = state.themeSource === "system" ? "Choose Custom, or start custom from Omarchy colours, to edit colours" : "";
    els.paletteGrid.querySelectorAll('input[type="color"]').forEach((input) => {
      const value = toHexColor(sourcePalette[input.dataset.paletteKey], FALLBACK_PALETTE[input.dataset.paletteKey]);
      input.value = value;
      input.nextElementSibling.textContent = value;
    });
  }

  function validCssColor(value, fallback) {
    const candidate = String(value || "").trim();
    return /^#[0-9a-f]{3,8}$/i.test(candidate) || /^(rgb|hsl)a?\([0-9.,% +\/-]+\)$/i.test(candidate) ? candidate : fallback;
  }

  function toHexColor(value, fallback = "#000000") {
    const candidate = String(value || "").trim();
    if (/^#[0-9a-f]{6}$/i.test(candidate)) return candidate.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(candidate)) return `#${candidate.slice(1).split("").map((char) => char + char).join("")}`.toLowerCase();
    return /^#[0-9a-f]{6}$/i.test(fallback) ? fallback.toLowerCase() : "#000000";
  }

  function mixHex(first, second, amount) {
    const a = toHexColor(first).slice(1);
    const b = toHexColor(second).slice(1);
    const parts = [0, 2, 4].map((offset) => Math.round(parseInt(a.slice(offset, offset + 2), 16) * (1 - amount) + parseInt(b.slice(offset, offset + 2), 16) * amount));
    return `#${parts.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  }

  function colorLuminance(hex) {
    const value = toHexColor(hex).slice(1);
    const channels = [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16) / 255)
      .map((channel) => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  }

  function setStatus(kind, label, detail) {
    els.statusDot.className = `pulse-dot ${kind === "live" ? "live" : kind === "error" ? "error" : kind === "paused" ? "paused" : ""}`;
    els.statusLabel.textContent = label;
    els.statusDetail.textContent = detail;
    els.statusDetail.title = detail; // A narrow header cuts it short.
  }

  globalThis.StormtraceDiagnostics?.start(() => ({ markers: state.strikeMarkers.size, strikes: state.strikes.size, pendingWrites: state.pendingWrites.size, paused: Number(state.monitoringPaused) }));

  // ---- Satellite lightning ----
  const lightningFeed = globalThis.StormtraceLightningFeed.create({
    providers: satelliteProviders,
    wanted: wantedSatellites,
    onLightning: receiveLightning,
    onStatus: showLightningStatus,
    setTimer: (callback, delay) => setTimeout(callback, delay),
    clearTimer: (id) => clearTimeout(id),
  });

  /** Those that watch what is on the map, and the saved location even when the window is hidden. */
  function wantedSatellites() {
    const wanted = new Set();
    if (state.map && !document.hidden) {
      const bounds = state.map.getBounds();
      for (const id of core.satellitesInView({ south: bounds.getSouth(), north: bounds.getNorth(), west: bounds.getWest(), east: bounds.getEast() })) wanted.add(id);
    }
    if (state.userLocation) for (const id of homeSatellites()) wanted.add(id);
    return wanted;
  }

  /** The whole area around the place, which can reach into that of the next satellite. */
  function homeSatellites() {
    return core.homeSatellites(state.userLocation);
  }

  /** Minutes and direction, for example "3 min fast"; empty for a clock that is right. */
  function clockError() {
    const minutes = Math.round(Math.abs(clock.offset) / 60000);
    return minutes ? `${minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`} ${clock.offset < 0 ? "fast" : "slow"}` : "";
  }
  function clockCorrected() {
    if (clockError()) toast(`This computer's clock is ${clockError()}`, "Lightning and its alerts allow for that. Set the clock to put the other times right.");
    // What was asked for, looked at or left out with the wrong time gets another turn.
    for (const [id, records] of unchecked.take()) alertNearestLightning({ id }, records);
    if (state.db && clock.offset < 0) loadHistory().catch(reportStorageError);
    if (!isDemo && !state.monitoringPaused) lightningFeed.start();
  }

  /** Whether a satellite over the saved place has nothing recent to say, or none is there. Then "0" would be a guess. */
  function homeIsUnwatched() {
    if (isDemo) return "";
    const ids = [...core.satellitesNear(state.userLocation, state.radiusMiles)];
    if (!ids.length || ids.some((id) => !state.satelliteClock.has(id))) return "—";
    return ids.some((id) => core.satelliteSilent(id, state.satelliteClock.get(id), clock.now())) ? "No data" : "";
  }

  function showLightningStatus({ watching, failed, stopped = [], gaps = [], waiting }) {
    if (state.monitoringPaused) return;
    if (state.userLocation) {
      const home = core.LIGHTNING_SATELLITES.filter(({ id }) => homeSatellites().has(id)).map(({ name }) => name), all = (names) => home.length > 0 && home.every((name) => names.includes(name));
      state.homeLightning = all(failed) ? "offline" : home.some((name) => stopped.includes(name)) ? "stopped" : all(waiting) ? "starting" : "watching";
      state.homeGaps = home.some((name) => failed.includes(name) || gaps.includes(name));
    }
    clock.refresh();
    scheduleStats(); // An answer that does not come changes what can be said about the last hour, too.
    const list = (names) => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
    // What is wrong comes first: a narrow header cuts the end off.
    const trouble = [stopped.length ? `No new data from ${list(stopped)}` : "", failed.length ? `Could not reach ${list(failed)}` : ""].filter(Boolean).join(" · ");
    if (!watching.length) setStatus("paused", "No coverage here", "No free lightning satellite watches this area");
    else if (failed.length === watching.length) setStatus("error", "Reconnecting", trouble);
    else if (stopped.length + failed.length === watching.length) setStatus("error", "No live data", trouble);
    else if (trouble) setStatus("error", "Degraded", trouble);
    else if (gaps.length) setStatus("error", "Degraded", `Some data is missing from ${list(gaps)}`);
    else if (waiting.length === watching.length) setStatus("connecting", "Connecting", "Loading recent lightning…");
    else setStatus("live", "Live", `${watching.join(" · ")}${clockError() ? ` · this clock is ${clockError()}` : ""}`);
  }

  /** Two parts of one storm cell: all their flashes, at the middle of them. */
  function joinCells(a, b) {
    if (!a) return { satellite: b.satellite, time: b.time, flashes: b.flashes, lat: b.lat, lon: b.lon };
    const flashes = a.flashes + b.flashes;
    return { satellite: b.satellite, time: Math.min(a.time, b.time), flashes, lat: (a.lat * a.flashes + b.lat * b.flashes) / flashes, lon: (a.lon * a.flashes + b.lon * b.flashes) / flashes };
  }

  function moveCell(cell, { lat, lon }) {
    if (cell.lat === lat && cell.lon === lon) return;
    cell.lat = lat; cell.lon = lon; state.distanceCache.delete(cell);
  }

  function receiveLightning({ provider, records, since = null, until = null, unbroken = null, complete, first, health }) {
    state.providerHealth[provider.id] = health;
    state.coverage.heard(provider.satellite.id, clock.now(), until, unbroken);
    // Zero: it answers, and has had nothing for as far back as was asked.
    if (Number.isFinite(until)) state.satelliteClock.set(provider.satellite.id, until); else if (!state.satelliteClock.has(provider.satellite.id)) state.satelliteClock.set(provider.satellite.id, 0);
    // Starting again: count from nothing, next to what the archive holds.
    if (since !== null) for (const [id, cell] of state.counted) if (cell.satellite === provider.satellite.id) state.counted.delete(id);
    countFlashes(provider.satellite, records, since);
    if (!records.length) { scheduleStats(); return; }
    const cells = complete ? records : core.groupFlashes(records);
    const additions = [];
    for (const cell of cells) {
      const known = state.strikes.get(cell.id);
      if (complete) { if (!known) additions.push(cell); continue; }
      const slot = Math.floor(cell.time / core.LIGHTNING_SLOT_MS) * core.LIGHTNING_SLOT_MS;
      if (known && since !== null && slot < since) continue; // The tail of a cell that was saved whole.
      const counted = joinCells(state.counted.get(cell.id), cell);
      state.counted.set(cell.id, counted);
      if (!known) { additions.push(cell); continue; }
      // After a restart part of this is in the archive already. Whichever count is larger has seen everything the other has.
      if (counted.flashes >= known.flashes) { known.flashes = counted.flashes; moveCell(known, counted); }
      known.latest = Math.max(known.latest, cell.latest);
      state.openCells.set(known.id, known);
    }
    ingestStrikes(additions, false, false);
    for (const cell of additions) { const kept = state.strikes.get(cell.id); if (kept) state.openCells.set(kept.id, kept); }
    // A long first batch is mostly finished cells, and the window may be closed again soon.
    if (first || complete) settleCells();
    globalThis.StormtraceDiagnostics?.count("received", records.length);
    globalThis.StormtraceDiagnostics?.lightning();
    const newest = records.reduce((best, record) => (record.latest ?? record.time) > (best.latest ?? best.time) ? record : best);
    const newestTime = newest.latest ?? newest.time;
    if (!state.lastStrike || newestTime >= (state.lastStrike.latest ?? state.lastStrike.time)) { state.lastStrike = normalizeStrike(newest); state.latestStrikeDirty = true; }
    alertNearestLightning(provider.satellite, records);
    if (!first && !complete) flashStrikes(records);
    scheduleRender();
    scheduleStats();
  }

  let alerted = null;
  const ALERTED_KEY = "stormtrace:lightning-alerted", unchecked = new core.UncheckedLightning();
  function alertedFiles() {
    if (!alerted) try { alerted = JSON.parse(platform.settingsStorage.getItem(ALERTED_KEY)); } catch { alerted = null; }
    return alerted;
  }
  function rememberAlerted(files) {
    alerted = files;
    try { platform.settingsStorage.setItem(ALERTED_KEY, JSON.stringify(alerted)); } catch { /* remembered for this session */ }
  }
  /** One alert for the nearest new lightning. */
  function alertNearestLightning(satellite, records) {
    if (!state.userLocation || !state.notificationsEnabled) return;
    unchecked.keep(satellite.id, records.filter((record) => strikeDistance(record) <= state.radiusMiles), clock);
    const { nearest, alerted: files } = core.nearestNewLightning({ satellite: satellite.id, records, place: state.userLocation, radiusMiles: state.radiusMiles, alerted: alertedFiles(), now: clock.now(), distance: strikeDistance });
    if (!nearest) return;
    checkProximityAlert({ ...nearest, region: describeRegion(nearest.lat, nearest.lon) });
    rememberAlerted(files);
  }

  // Flashes by satellite and moment, for the rate: a storm cell only knows its own five minutes.
  function countFlashes(satellite, records, since) {
    const moments = new Map();
    for (const record of records) { const time = Math.floor((record.latest ?? record.time) / 10000) * 10000; moments.set(time, (moments.get(time) || 0) + record.flashes); }
    // A Meteosat picture is the whole of its moment, so it replaces what was there; GOES files add up.
    const oldest = clock.now() - 30 * 60 * 1000, again = (time) => since !== null ? time >= since : satellite.id === "meteosat" && moments.has(time);
    state.flashCounts = state.flashCounts.filter((entry) => entry.time >= oldest && !(entry.satellite === satellite.id && again(entry.time)));
    for (const [time, flashes] of moments) if (time >= oldest) state.flashCounts.push({ satellite: satellite.id, time, flashes });
  }

  /** Cells whose five minutes are over are written down once, not at every update. */
  function settleCells(all = false) {
    if (isDemo || !state.openCells.size) return;
    const now = clock.now(), done = [];
    for (const [id, cell] of state.openCells) if (all || core.cellSettled(cell, now)) { done.push(cell); state.openCells.delete(id); }
    if (done.length && state.db) storeStrikes(done);
  }

  /** Writes down the cells that are still open as well; `done` runs when everything is in the archive. */
  function saveOpenCells(done) {
    settleCells(true);
    flushStrikes();
    if (!done) return;
    // Writes take turns, so an empty one is finished after all the others.
    try { if (state.db) { platform.strikeStorage.write(state.db, [], done); return; } } catch { /* nothing more to wait for */ }
    done();
  }

  let archivedAt = 0;
  /** Joins storm cells that are no longer recent into hourly ones, in memory and in the archive. */
  function archiveOlderCells(force = false) {
    const now = clock.now();
    if (!force && now - archivedAt < 5 * 60 * 1000) return;
    archivedAt = now;
    for (const [id, cell] of state.counted) if (cell.time < now - 30 * 60 * 1000) state.counted.delete(id);
    const older = state.strikeTimeline.slice(state.strikeTimelineStart).filter((strike) => core.isRecentCell(strike) && strike.time < now - CELL_DETAIL_MS);
    if (!older.length) return;
    settleCells(); flushStrikes();
    const ids = older.map((strike) => strike.id), changed = [], added = [];
    for (const id of ids) state.strikes.delete(id);
    for (const cell of core.mergeOlderCells(older)) {
      const known = state.strikes.get(cell.id);
      if (known) { const joined = joinCells(known, cell); known.flashes = joined.flashes; moveCell(known, joined); known.latest = Math.max(known.latest, cell.latest); changed.push(known); }
      else { const kept = normalizeStrike(cell); state.strikes.set(kept.id, kept); added.push(kept); changed.push(kept); }
    }
    const merged = new Set(ids);
    state.strikeTimeline = [...state.strikeTimeline.slice(state.strikeTimelineStart).filter((strike) => !merged.has(strike.id)), ...added].sort((a, b) => a.time - b.time);
    state.strikeTimelineStart = 0;
    if (state.db && !isDemo) try { platform.strikeStorage.replace(state.db, ids, changed); } catch { /* profile may be closing */ }
  }

  function describeLightningSource() {
    $("#sourceAuthority").textContent = "NOAA and EUMETSAT satellites";
    $("#sourceTerms").textContent = `Contains NOAA GOES-R data and modified EUMETSAT Meteosat data ${new Date().getUTCFullYear()}. Not a safety warning.`;
    $("#sourceTermsDetail").textContent = "Satellites see lightning from above, inside clouds as well as to the ground, to within about 10 km. The Americas arrive in under a minute. Europe, Africa and the Middle East arrive in five-minute steps, about 5 to 15 minutes later. Most of Asia, Australia and the western Pacific have no free source.";
  }

  function connectFeed() {
    if (state.monitoringPaused) return;
    setStatus("connecting", "Connecting", "Loading recent lightning…");
    globalThis.StormtraceDiagnostics?.count("connections");
    lightningFeed.start();
  }

  function reconnectFeed() {
    state.baseMap?.refresh();
    if (state.monitoringPaused) {
      toast("Lightning paused", "Use the play control or press P to resume the lightning feed.");
      return;
    }
    if (isDemo) {
      stopDemo();
      startDemo();
      toast("Demo reset", "Generated a fresh deterministic activity field.");
      return;
    }
    connectFeed();
  }

  function toggleMonitoring() {
    if (state.monitoringPaused) resumeMonitoring();
    else pauseMonitoring();
  }

  function pauseMonitoring() {
    state.monitoringPaused = true;
    state.storm = null;
    renderOutlook(); publishBarStatus();
    lightningFeed.stop();
    stopDemo();
    setStatus("paused", "Paused", "Lightning stopped · other views remain available");
    updateMonitoringButton();
    toast("Lightning paused", "No new lightning is downloaded until you resume.");
  }

  function resumeMonitoring() {
    state.monitoringPaused = false;
    updateMonitoringButton();
    if (isDemo) resumeDemo();
    else connectFeed();
    toast("Lightning resumed", "Stormtrace is watching for lightning again.");
  }

  function updateMonitoringButton() {
    const paused = state.monitoringPaused;
    els.monitorButton.classList.toggle("is-paused", paused);
    els.monitorButton.setAttribute("aria-pressed", String(!paused));
    els.monitorButton.setAttribute("aria-label", paused ? "Resume lightning" : "Pause lightning");
    els.monitorButton.title = paused ? "Resume lightning (P)" : "Pause lightning (P)";
    els.monitorButton.querySelector(".monitor-pause-icon").toggleAttribute("hidden", paused);
    els.monitorButton.querySelector(".monitor-play-icon").toggleAttribute("hidden", !paused);
  }

  /** Tells the window what closing it should do: quit, stay hidden, or leave the background watcher to it. */
  function shareKeepWatching() {
    const keep = state.keepWatching && !(watchTurns?.supported && !state.userLocation);
    postNativeAction(keep ? "keep-watching:on" : "keep-watching:off");
    if (keep && watchTurns?.supported) postNativeAction("keep-watching:service");
  }

  /** What the background watcher needs to know to go on from here. */
  function describeWatch() {
    let notified = [];
    try { notified = JSON.parse(platform.settingsStorage.getItem(core.HazardAlerts.NOTIFIED_KEY)) || []; } catch { /* nothing announced yet */ }
    return {
      place: state.userLocation && { lat: state.userLocation.lat, lon: state.userLocation.lon }, radiusMiles: state.radiusMiles,
      notifications: state.notificationsEnabled && platform.notificationAdapter.permission() === "granted",
      keepWatching: state.keepWatching, lightning: !state.monitoringPaused, hazardAlerts: state.hazardAlerts, rainOutlook: state.rainOutlook,
      alerted: alertedFiles(), notified, lastAlertAt: state.lastAlertAt, lastStormAt: state.lastStormAt, closest: state.closestNearby, coverage: state.coverage,
    };
  }

  /** The window takes over from the background watcher: what it announced, and the lightning it saw. */
  function takeOverWatch({ alerted: files, notified, lastAlertAt, lastStormAt, coverage, lightning }) {
    // Something may have been announced here while the answer was on its way.
    const announced = core.mergeAnnounced({ alerted: files, notified, lastAlertAt, lastStormAt }, describeWatch());
    if (announced.alerted) rememberAlerted(announced.alerted);
    try { platform.settingsStorage.setItem(core.HazardAlerts.NOTIFIED_KEY, JSON.stringify(announced.notified)); } catch { /* remembered by the service */ }
    state.lastAlertAt = announced.lastAlertAt; state.lastStormAt = announced.lastStormAt;
    state.coverage.merge(coverage, clock.now());
    shareKeepWatching();
    if (alertsWaiting) { alertsWaiting = false; hazardAlerts?.check(); }
    if (!lightning) return;
    watched = lightning;
    // Usually the archive is still to be read, and takes this along. Hours that are already joined there are left alone.
    if (!historyLoaded) return;
    const oldest = clock.now() - CELL_DETAIL_MS;
    const { changed } = joinWatchedLightning([...state.strikes.values()], (cell) => !core.isRecentCell(cell) || cell.time >= oldest);
    addSaved(changed);
  }

  /** Adds saved cells. New lightning can be ahead of them, with a count that has only just begun: the fuller one stays. */
  function addSaved(records) {
    for (const record of records) {
      const known = state.strikes.get(record.id);
      if (known && record.flashes > known.flashes) { known.flashes = record.flashes; known.latest = Math.max(known.latest, record.latest); moveCell(known, record); }
    }
    ingestStrikes(records, false, false);
  }

  /** Adds what the background watcher saw to these records, and writes it down before the service may forget it. */
  function joinWatchedLightning(records, wanted = () => true) {
    if (!watched) return { records, changed: [] };
    const { id, cells } = watched, origins = new Map();
    watched = null;
    const origin = (satellite) => {
      if (!origins.has(satellite)) origins.set(satellite, core.provenance(core.getSource(core.LIGHTNING_SATELLITES.find((item) => item.id === satellite).provider), { fetchedAt: Date.now(), transformations: ["storm-cell-grouping-v1"] }));
      return origins.get(satellite);
    };
    const joined = globalThis.StormtraceWatch.joinWatched(records, cells.filter(wanted), origin);
    const rows = joined.changed.map(normalizeStrike).filter(Boolean), done = () => watchTurns?.received(id);
    // Without storage it is on the map only, and the service keeps it.
    try { if (state.db) platform.strikeStorage.write(state.db, rows, done); } catch { /* it is offered again next time */ }
    return joined;
  }

  function postNativeAction(action) {
    if (!nativeBridge) return false;
    nativeBridge.post(action);
    return true;
  }

  function updateWindowModeButton(fullscreen) {
    els.windowModeButton.setAttribute("aria-label", fullscreen ? "Restore window" : "Enter fullscreen");
    els.windowModeButton.title = fullscreen ? "Restore window (F11)" : "Enter fullscreen (F11)";
    els.windowModeButton.querySelector(".window-expand-icon").toggleAttribute("hidden", fullscreen);
    els.windowModeButton.querySelector(".window-restore-icon").toggleAttribute("hidden", !fullscreen);
  }

  async function checkForUpdates() {
    if (els.checkUpdateButton.disabled) return;
    els.checkUpdateButton.disabled = true;
    els.checkUpdateButton.textContent = "Checking…";
    els.updatePanel.dataset.state = "checking";
    els.updateStatus.textContent = "Checking the published version";
    els.updateDetail.textContent = "Contacting the Stormtrace repository…";
    els.updateCommand.hidden = true;

    try {
      const response = await fetch("/api/update", {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || `Update check returned ${response.status}`);

      const current = `v${result.currentVersion}`;
      const latest = `v${result.latestVersion}`;
      if (result.updateAvailable) {
        setUpdateState("available", `${latest} is available`, `This installation is ${current}. Exit Stormtrace, then run the command below.`);
        els.updateCommand.hidden = false;
      } else if (result.developmentBuild) {
        setUpdateState("ahead", "Development build", `${current} is newer than the published ${latest}.`);
      } else {
        setUpdateState("current", "Stormtrace is up to date", `${current} is the latest published version.`);
      }
    } catch (error) {
      setUpdateState("error", "Could not check for updates", "Check the connection, then select Check again. The installed app is unchanged.");
    } finally {
      els.checkUpdateButton.disabled = false;
      els.checkUpdateButton.textContent = "Check again";
    }
  }

  function setUpdateState(stateName, title, detail) {
    els.updatePanel.dataset.state = stateName;
    els.updateStatus.textContent = title;
    els.updateDetail.textContent = detail;
  }

  function normalizeStrike(raw) {
    const strike = core.normalizeStrike(raw);
    return strike ? { ...strike, region: describeRegion(strike.lat, strike.lon) } : null;
  }

  function ingestStrikes(rawStrikes, isNew = false, persist = true) {
    const cutoff = clock.now() - HISTORY_HOURS * 60 * 60 * 1000;
    const additions = [];

    for (const raw of rawStrikes) {
      const strike = normalizeStrike(raw);
      if (!strike || strike.time < cutoff || state.strikes.has(strike.id)) continue;
      state.strikes.set(strike.id, strike);
      additions.push(strike);
    }

    globalThis.StormtraceDiagnostics?.count("processed", additions.length);
    if (!additions.length) return;
    additions.sort((a, b) => a.time - b.time);
    appendStrikeTimeline(additions);
    if (!state.lastStrike || additions.at(-1).time >= state.lastStrike.time) {
      state.lastStrike = additions.at(-1);
      state.latestStrikeDirty = true;
    }
    if (isNew) {
      additions.forEach(checkProximityAlert);
      flashStrikes(additions);
    }
    if (persist && state.db) storeStrikes(additions);
    trimMemory();
    scheduleRender();
    scheduleStats();
  }

  function flashStrikes(strikes) {
    if (!state.flashLayer || document.hidden || state.monitoringPaused || $("#mapLightning")?.checked === false) return;
    const now = clock.now();
    const mapBounds = state.map.getBounds();
    const bounds = { south: mapBounds.getSouth(), north: mapBounds.getNorth(), west: mapBounds.getWest(), east: mapBounds.getEast() };
    // Newest first, so a large packet flashes its latest strikes when the cap is reached.
    for (let index = strikes.length - 1; index >= 0 && state.activeFlashes < MAX_ACTIVE_FLASHES; index -= 1) {
      const strike = strikes[index];
      if (now - strike.time > FLASH_MAX_AGE_MS || !strikeIsInBounds(strike, bounds)) continue;
      const flash = L.marker([strike.lat, displayLongitude(strike.lon, bounds)], {
        icon: L.divIcon({ className: "strike-flash", html: "<i></i><i></i><i></i><b></b>", iconSize: [16, 16], iconAnchor: [8, 8] }),
        pane: "strikeFlash",
        interactive: false,
        keyboard: false,
      }).addTo(state.flashLayer);
      state.activeFlashes += 1;
      setTimeout(() => {
        state.flashLayer.removeLayer(flash);
        state.activeFlashes -= 1;
      }, FLASH_DURATION_MS);
    }
  }

  function appendStrikeTimeline(additions) {
    const timeline = state.strikeTimeline;
    if (!timeline.length || timeline.at(-1).time <= additions[0].time) {
      for (const strike of additions) timeline.push(strike);
      return;
    }

    // Late live packets usually belong near the tail. Move just that suffix
    // instead of copying the entire archive for each small packet.
    if (additions.length <= 64) {
      for (const strike of additions) {
        let low = state.strikeTimelineStart;
        let high = timeline.length;
        while (low < high) {
          const middle = (low + high) >> 1;
          if (timeline[middle].time <= strike.time) low = middle + 1;
          else high = middle;
        }
        timeline.splice(low, 0, strike);
      }
      return;
    }

    const merged = [];
    let existingIndex = state.strikeTimelineStart;
    let additionIndex = 0;
    while (existingIndex < timeline.length && additionIndex < additions.length) {
      if (timeline[existingIndex].time <= additions[additionIndex].time) merged.push(timeline[existingIndex++]);
      else merged.push(additions[additionIndex++]);
    }
    while (existingIndex < timeline.length) merged.push(timeline[existingIndex++]);
    while (additionIndex < additions.length) merged.push(additions[additionIndex++]);
    state.strikeTimeline = merged;
    state.strikeTimelineStart = 0;
  }

  function trimMemory() {
    const cutoff = clock.now() - HISTORY_HOURS * 60 * 60 * 1000;
    const timeline = state.strikeTimeline;
    let index = state.strikeTimelineStart;
    while (index < timeline.length && (timeline[index].time < cutoff || state.strikes.size > MAX_STORED_STRIKES)) {
      state.strikes.delete(timeline[index].id);
      index += 1;
    }
    state.strikeTimelineStart = index;
    if (index >= 4096) {
      state.strikeTimeline = timeline.slice(index);
      state.strikeTimelineStart = 0;
    }
  }

  function timelineIndexAtOrAfter(time) {
    const timeline = state.strikeTimeline;
    let low = state.strikeTimelineStart;
    let high = timeline.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (timeline[middle].time < time) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  function displayLongitude(longitude, bounds) {
    const center = (bounds.west + bounds.east) / 2;
    return longitude + 360 * Math.round((center - longitude) / 360);
  }

  function strikeIsInBounds(strike, bounds) {
    if (strike.lat < bounds.south || strike.lat > bounds.north) return false;
    const longitude = displayLongitude(strike.lon, bounds);
    return longitude >= bounds.west && longitude <= bounds.east;
  }

  // A storm cell starts up to an hour before its last flash, and Meteosat's pictures arrive about ten minutes late. A window
  // is measured from the last flash, with that delay allowed for, or Europe would be empty between two pictures.
  const WINDOW_REACH_MS = 75 * 60 * 1000;
  const SATELLITE_DELAY = Object.fromEntries(core.LIGHTNING_SATELLITES.map(({ id, delay }) => [id, delay]));
  const strikeIsAfter = (strike, cutoff) => strike.satellite ? strike.latest + SATELLITE_DELAY[strike.satellite] >= cutoff : strike.time >= cutoff;

  function selectedCutoff() {
    const minutes = state.selectedWindow === "live" ? LIVE_WINDOW_MINUTES : Number(state.selectedWindow);
    return clock.now() - minutes * 60 * 1000;
  }

  function scheduleRender() {
    if (document.hidden || state.renderTimer !== null) return;
    state.renderTimer = setTimeout(() => {
      state.renderTimer = null;
      render();
    }, 500);
  }

  function scheduleStats(immediate = false) {
    if (document.hidden) return;
    if (immediate) {
      clearTimeout(state.statsTimer);
      state.statsTimer = null;
    }
    if (state.statsTimer !== null) return;
    const delay = immediate ? 0 : Math.max(0, 5000 - (Date.now() - state.lastStatsUpdate));
    state.statsTimer = setTimeout(() => {
      state.statsTimer = null;
      if (document.hidden) return;
      state.lastStatsUpdate = Date.now();
      const windowStart = timelineIndexAtOrAfter(selectedCutoff());
      updateRate(windowStart);
      updateHotspots(state.strikeTimeline, timelineIndexAtOrAfter(clock.now() - 60 * 60 * 1000 - WINDOW_REACH_MS));
      updateProximityStats();
    }, delay);
  }

  function render() {
    if (document.hidden || !state.map || !state.strikeLayer) return;
    const cutoff = selectedCutoff();
    const mapBounds = state.map.getBounds();
    const bounds = {
      south: mapBounds.getSouth(),
      north: mapBounds.getNorth(),
      west: mapBounds.getWest(),
      east: mapBounds.getEast(),
    };
    const windowStart = timelineIndexAtOrAfter(cutoff - WINDOW_REACH_MS);
    const timeline = state.strikeTimeline;
    const toRender = [];
    // Far out, many storm cells fall on the same few pixels. One dot stands for them, or busy areas would use up the limit
    // and quieter continents would vanish.
    const spot = 360 / (256 * 2 ** state.map.getZoom()) * 3, taken = new Set();
    let visibleCount = 0, visiblePoints = 0;
    for (let index = timeline.length - 1; index >= windowStart; index -= 1) {
      const strike = timeline[index];
      if (!strikeIsAfter(strike, cutoff) || !strikeIsInBounds(strike, bounds)) continue;
      visibleCount += strike.flashes || 1;
      visiblePoints += 1;
      if (toRender.length >= MAX_RENDERED_STRIKES) continue;
      if (strike.satellite && strike.id !== state.selectedStrikeId) {
        const place = Math.floor(strike.lat / spot) * 1e6 + Math.floor(strike.lon / spot);
        if (taken.has(place)) continue;
        taken.add(place);
      }
      toRender.push(strike);
    }
    toRender.reverse();
    const renderIds = new Set();
    for (const strike of toRender) renderIds.add(strike.id);
    const now = clock.now();

    for (const [id, marker] of state.strikeMarkers) {
      if (renderIds.has(id)) continue;
      if (state.hoveredStrikeId === id) state.hoveredStrikeId = null;
      if (state.selectedStrikeId === id) {
        state.selectedStrikeId = null;
        marker.closePopup();
      }
      state.strikeLayer.removeLayer(marker);
      state.strikeMarkers.delete(id);
    }

    for (const strike of toRender) {
      let marker = state.strikeMarkers.get(strike.id);
      const longitude = displayLongitude(strike.lon, bounds);
      if (!marker) {
        marker = createStrikeMarker(strike, now, longitude);
        state.strikeMarkers.set(strike.id, marker);
      } else if (marker.getLatLng().lng !== longitude || marker.getLatLng().lat !== strike.lat) {
        marker.setLatLng([strike.lat, longitude]);
      }
      updateStrikeMarkerVisual(marker, strike, now);
    }

    const selectedMarker = state.strikeMarkers.get(state.selectedStrikeId);
    if (selectedMarker?.isPopupOpen()) {
      selectedMarker.bringToFront();
    } else if (state.selectedStrikeId) {
      state.selectedStrikeId = null;
    }

    els.visibleCount.textContent = visibleCount.toLocaleString();
    const hidden = $('#mapLightning')?.checked === false;
    $('#renderCoverage').textContent = hidden ? 'Lightning layer hidden; counts still include retained records.' : toRender.length >= MAX_RENDERED_STRIKES && visiblePoints > MAX_RENDERED_STRIKES ? `Showing the newest ${MAX_RENDERED_STRIKES.toLocaleString()} of ${visiblePoints.toLocaleString()} points in this area.` : visiblePoints > toRender.length ? `${toRender.length.toLocaleString()} points shown. Zoom in for more detail.` : `${visiblePoints.toLocaleString()} points shown.`;
    els.visibleWindow.textContent = `${WINDOW_LABELS[state.selectedWindow]} · map view`;
    if (state.latestStrikeDirty) {
      updateLatestStrike();
      state.latestStrikeDirty = false;
    }
  }

  function createStrikeMarker(strike, now, longitude = strike.lon) {
    const ageBand = strikeAgeBand(strike, now);
    const { radius, ...style } = strikePresentationForBand(ageBand, strikeSize(strike));
    const marker = L.circleMarker([strike.lat, longitude], {
      ...style,
      radius,
      weight: 1,
      className: "strike-marker",
      bubblingMouseEvents: false,
    })
      .bindTooltip(() => strikeTooltip(strike), {
        className: "strike-tooltip",
        direction: "auto",
        sticky: false,
        offset: [0, -9],
        opacity: 1,
      })
      .bindPopup(() => strikePopup(strike), {
        ...UI.popupOptions({ className: "storm-popup", maxWidth: 280, minWidth: 246 }),
        closeButton: true,
        closeOnClick: false,
        autoClose: true,
      })
      .on("mouseover", () => {
        if (state.selectedStrikeId === strike.id) {
          marker.closeTooltip();
          return;
        }
        state.hoveredStrikeId = strike.id;
        updateStrikeMarkerVisual(marker, strike);
        marker.bringToFront();
      })
      .on("mouseout", () => {
        if (state.hoveredStrikeId === strike.id) state.hoveredStrikeId = null;
        updateStrikeMarkerVisual(marker, strike);
        state.strikeMarkers.get(state.selectedStrikeId)?.bringToFront();
      })
      .on("popupopen", () => {
        const previousId = state.selectedStrikeId;
        state.selectedStrikeId = strike.id;
        if (state.hoveredStrikeId === strike.id) state.hoveredStrikeId = null;
        marker.closeTooltip();
        if (previousId && previousId !== strike.id) {
          const previousMarker = state.strikeMarkers.get(previousId);
          if (previousMarker) updateStrikeMarkerVisual(previousMarker, state.strikes.get(previousId));
        }
        updateStrikeMarkerVisual(marker, strike);
        marker.bringToFront();
      })
      .on("popupclose", () => {
        if (state.selectedStrikeId === strike.id) state.selectedStrikeId = null;
        updateStrikeMarkerVisual(marker, strike);
      })
      .addTo(state.strikeLayer);

    marker.stormtraceVisual = `${state.paletteVersion}:${ageBand}:${strikeSize(strike)}:false:false`;
    return marker;
  }

  function strikeAgeBand(strike, now) {
    const ageMinutes = (now - (strike.latest ?? strike.time)) / 60000;
    return ageMinutes < 5 ? 0 : ageMinutes < 60 ? 1 : 2;
  }

  /** Busier storm cells are drawn larger, in five steps. */
  function strikeSize(strike) {
    return strike.flashes > 1 ? Math.min(4, Math.floor(Math.log2(strike.flashes) / 1.5)) : 0;
  }

  function strikePresentationForBand(ageBand, size = 0) {
    const age = state.strikeAge, extra = size * 0.8;
    if (ageBand === 0) {
      return { color: age.stroke, fillColor: age.now, radius: 4.8 + extra, opacity: 0.9, fillOpacity: 0.92 };
    }
    if (ageBand === 1) {
      return { color: age.stroke, fillColor: age.recent, radius: 4.1 + extra, opacity: 0.75, fillOpacity: 0.82 };
    }
    return { color: age.stroke, fillColor: age.old, radius: 3.6 + extra, opacity: 0.55, fillOpacity: 0.66 };
  }

  function updateStrikeMarkerVisual(marker, strike, now = clock.now()) {
    if (!marker || !strike) return;
    const selected = state.selectedStrikeId === strike.id;
    const hovered = state.hoveredStrikeId === strike.id;
    const ageBand = strikeAgeBand(strike, now);
    const signature = `${state.paletteVersion}:${ageBand}:${strikeSize(strike)}:${selected}:${hovered}`;
    if (marker.stormtraceVisual === signature) return;
    marker.stormtraceVisual = signature;
    const { radius, ...style } = strikePresentationForBand(ageBand, strikeSize(strike));
    marker.setStyle({
      ...style,
      opacity: selected ? 1 : style.opacity,
      fillOpacity: Math.min(1, style.fillOpacity + (selected ? 0.18 : hovered ? 0.1 : 0)),
      weight: selected ? 2.4 : hovered ? 1.8 : 1,
    });
    marker.setRadius(radius + (selected ? 2.2 : hovered ? 1.4 : 0));
  }

  function strikePopup(strike) {
    const age = relativeAge(strike.latest ?? strike.time);
    const source = strike.provenance ? core.getSource(strike.provenance.provider) : null;
    const deviation = strike.satellite ? "Within about 10 km" : strike.deviation > 0 ? `${Math.round(strike.deviation).toLocaleString()} m` : "Not reported";
    const polarity = strike.polarity > 0 ? "Positive" : strike.polarity < 0 ? "Negative" : "Unknown";
    const distance = `<div class="strike-detail" data-strike-distance-row${state.userLocation?'':' hidden'}><span>Distance</span><strong data-strike-distance>${state.userLocation?formatMiles(strikeDistance(strike)):''}</strong></div>`;
    return `<div class="strike-popup-content">
      <div class="strike-popup-heading"><span class="strike-popup-icon">ϟ</span><div><strong>${strike.satellite ? "LIGHTNING" : "LIGHTNING STRIKE"}</strong><span>${escapeHtml(strike.region)}</span></div></div>
      ${strike.satellite ? `<div class="strike-detail"><span>Flashes</span><strong data-strike-flashes>${flashText(strike)}</strong></div>` : ""}
      <div class="strike-detail"><span>${strike.satellite ? "Last seen" : "Detected"}</span><strong data-strike-age>${age}</strong></div>
      <div class="strike-detail"><span>Time</span><strong>${strikeTimeRange(strike)}</strong></div>
      <div class="strike-detail"><span>Coordinates</span><strong>${formatCoordinates(strike.lat, strike.lon)}</strong></div>
      <div class="strike-detail"><span>Location uncertainty</span><strong>${deviation}</strong></div>
      ${strike.satellite ? "" : `<div class="strike-detail"><span>Polarity</span><strong>${polarity}</strong></div>`}
      ${distance}
      <div class="strike-detail"><span>Source</span><strong>${escapeHtml(strike.provenance?.sourceAuthority || 'Original source metadata unavailable')}</strong></div>
      <p class="flood-map-note">Detection location and uncertainty are source estimates; this is not an official safety warning.</p>
      <a class="flood-map-link" href="${escapeHtml(strike.provenance?.sourceUrl || source?.homepage || core.getSource("goes-glm").homepage)}" target="_blank" rel="noopener noreferrer">About this source ↗</a>
      <button type="button" data-close-popup class="mini-button">Close</button>
    </div>`;
  }

  const flashText = (strike) => `${strike.satellite === "meteosat" ? "At least " : ""}${strike.flashes.toLocaleString()}`;

  function strikeTimeRange(strike) {
    return strike.satellite && strike.latest - strike.time > 60000 ? `${formatStrikeTime(strike.time)} to ${UI.time(strike.latest)}` : formatStrikeTime(strike.time);
  }

  function strikeTooltip(strike) {
    return `<div class="strike-tooltip-content"><strong>ϟ ${escapeHtml(strike.region)}</strong><span>${strike.satellite ? `${strike.flashes.toLocaleString()} ${strike.flashes === 1 ? "flash" : "flashes"} · ` : ""}${relativeAge(strike.latest ?? strike.time)} · ${formatCoordinates(strike.lat, strike.lon)}</span></div>`;
  }

  function formatStrikeTime(time) {
    return UI.date(time);
  }

  function updateRate(start) {
    const { recent, previous } = state.flashCounts.length ? satelliteRate() : timelineRate(start);
    const rate = Math.round(recent / 5);
    els.globalRate.textContent = rate.toLocaleString();
    if (!previous) {
      els.rateTrend.textContent = recent ? "Establishing trend" : "Collecting baseline";
    } else {
      const trend = Math.round(((recent - previous) / previous) * 100);
      els.rateTrend.textContent = `${trend >= 0 ? "↑" : "↓"} ${Math.abs(trend)}% in 5 min`;
      els.rateTrend.style.color = trend >= 0 ? "var(--cyan)" : "";
    }
  }

  /** Each satellite is measured to its own newest data, so a slower one does not look quiet. */
  function satelliteRate() {
    const span = 5 * 60 * 1000, wanted = wantedSatellites(), newest = new Map();
    for (const { satellite, time } of state.flashCounts) if (wanted.has(satellite) && time > (newest.get(satellite) ?? 0)) newest.set(satellite, time);
    let recent = 0, previous = 0;
    for (const { satellite, time, flashes } of state.flashCounts) {
      // Quiet weather moves the clock on too, not only the next flash.
      const age = Math.max(newest.get(satellite) ?? NaN, state.satelliteClock.get(satellite) ?? 0) - time;
      if (age < span) recent += flashes; else if (age < 2 * span) previous += flashes;
    }
    return { recent, previous };
  }

  function timelineRate(start) {
    const now = clock.now(), recentStart = Math.max(start, timelineIndexAtOrAfter(now - 5 * 60 * 1000)), previousStart = Math.max(start, timelineIndexAtOrAfter(now - 10 * 60 * 1000));
    return { recent: state.strikeTimeline.length - recentStart, previous: recentStart - previousStart };
  }

  function updateHotspots(strikes, start) {
    const now = clock.now();
    const cutoff = now - 60 * 60 * 1000;
    const recentCutoff = now - 10 * 60 * 1000;
    const groups = new Map();
    for (let index = strikes.length - 1; index >= start; index -= 1) {
      const strike = strikes[index];
      if (strike.time < cutoff - WINDOW_REACH_MS) break;
      if (!strikeIsAfter(strike, cutoff)) continue;
      const name = strike.region;
      const current = groups.get(name) || { name, count: 0, recent: 0, latTotal: 0, lonTotal: 0 };
      const flashes = strike.flashes || 1;
      current.count += flashes;
      if ((strike.latest ?? strike.time) > recentCutoff) current.recent += flashes;
      current.latTotal += strike.lat * flashes;
      current.lonTotal += strike.lon * flashes;
      groups.set(name, current);
    }

    state.hotspots = [...groups.values()]
      .map((item) => ({ ...item, lat: item.latTotal / item.count, lon: item.lonTotal / item.count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 4);

    const signature = state.hotspots
      .map((hotspot) => `${hotspot.name}:${hotspot.count}:${hotspot.recent}:${hotspot.lat.toFixed(3)}:${hotspot.lon.toFixed(3)}`)
      .join("|");
    if (signature === state.hotspotSignature) return;
    state.hotspotSignature = signature;

    if (!state.hotspots.length) {
      els.hotspotList.innerHTML = '<div class="empty-state">Waiting for enough lightning to find active areas…</div>';
      els.hotspotFocus.disabled = true;
      return;
    }

    els.hotspotFocus.disabled = false;
    const max = state.hotspots[0].count, focused = document.activeElement?.closest?.(".hotspot-row")?.dataset.index;
    els.hotspotList.innerHTML = state.hotspots.map((hotspot, index) => `
      <div class="hotspot-row" data-index="${index}" role="button" tabindex="0">
        <span class="hotspot-rank">${String(index + 1).padStart(2, "0")}</span>
        <div class="hotspot-main">
          <div class="hotspot-name-row"><span class="hotspot-name">${escapeHtml(hotspot.name)}</span><span class="hotspot-count">${hotspot.count.toLocaleString()} flashes</span></div>
          <div class="hotspot-detail"><span class="hotspot-bar"><i style="width:${Math.max(4, (hotspot.count / max) * 100)}%"></i></span><span class="hotspot-trend">${hotspot.recent.toLocaleString()} in 10 min</span></div>
        </div>
      </div>
    `).join("");
    // New rows would otherwise take the keyboard's place away.
    if (focused !== undefined) els.hotspotList.querySelector(`[data-index="${focused}"]`)?.focus();
  }

  function focusHotspot(index) {
    const hotspot = state.hotspots[index];
    if (hotspot) state.map?.flyTo([hotspot.lat, hotspot.lon], 5, { ...UI.flyOptions(1.1) });
  }

  function activateHotspotRow(target) {
    const row = target.closest?.(".hotspot-row");
    if (row) focusHotspot(Number(row.dataset.index));
  }

  function describeRegion(lat, lon) {
    const match = REGIONS.find(([, minLat, maxLat, minLon, maxLon]) => lat >= minLat && lat < maxLat && lon >= minLon && lon < maxLon);
    return match?.[0] || `${Math.abs(Math.round(lat))}°${lat >= 0 ? "N" : "S"} / ${Math.abs(Math.round(lon))}°${lon >= 0 ? "E" : "W"}`;
  }

  function updateLatestStrike() {
    if (document.hidden || !state.lastStrike) return;
    els.latestLocation.textContent = `${state.lastStrike.region} · ${formatCoordinates(state.lastStrike.lat, state.lastStrike.lon)}`;
    els.latestAge.dataset.time = String(state.lastStrike.latest ?? state.lastStrike.time);
    els.latestAge.textContent = relativeAge(state.lastStrike.latest ?? state.lastStrike.time);
    if (state.userLocation) {
      const distance = strikeDistance(state.lastStrike);
      els.latestDistance.textContent = `${formatMiles(distance)} from your location`;
    } else {
      els.latestDistance.textContent = state.lastStrike.deviation > 0
        ? (state.lastStrike.satellite ? "Accurate to about 10 km" : `Location uncertainty ${Math.round(state.lastStrike.deviation).toLocaleString()} m`)
        : "Location uncertainty not reported";
    }
  }

  function updateRelativeTimes() {
    if (document.hidden) return;
    updateOpenStrikeDetails(state.selectedStrikeId);
    if (state.hoveredStrikeId !== state.selectedStrikeId) updateOpenStrikeDetails(state.hoveredStrikeId);
    UI.refreshPopupHealth();
    if (state.lastStrike) els.latestAge.textContent = relativeAge(state.lastStrike.latest ?? state.lastStrike.time);
  }

  function updateOpenStrikeDetails(id) {
    if (id === null) return;
    const marker = state.strikeMarkers.get(id);
    const strike = state.strikes.get(id);
    if (!marker || !strike) return;
    if (marker.isTooltipOpen()) marker.setTooltipContent(() => strikeTooltip(strike));
    if (marker.isPopupOpen()) {
      const node=marker.getPopup?.().getElement?.(),age=node?.querySelector('[data-strike-age]');
      if(age){age.textContent=relativeAge(strike.latest ?? strike.time);const flashes=node.querySelector('[data-strike-flashes]');if(flashes&&strike.satellite)flashes.textContent=flashText(strike);const distance=node.querySelector('[data-strike-distance]'),row=node.querySelector('[data-strike-distance-row]');if(row)row.hidden=!state.userLocation;if(distance&&state.userLocation)distance.textContent=formatMiles(strikeDistance(strike));}
      else marker.setPopupContent(() => strikePopup(strike));
    }
  }

  function updateMapReadout() {
    if (!state.map) return;
    const center = state.map.getCenter();
    els.coordinates.textContent = formatCoordinates(center.lat, center.lng);
    els.mapRegion.textContent = state.map.getZoom() <= 2 ? "World view" : describeRegion(center.lat, center.lng);
  }

  function selectWindow(windowValue) {
    state.selectedWindow = String(windowValue);
    syncWindowButtons();
    saveSettings();
    scheduleRender();
    scheduleStats(true);
  }

  function syncWindowButtons() {
    $$(".segment[data-window]").forEach((button) => {button.classList.toggle("active", button.dataset.window === state.selectedWindow);button.setAttribute("aria-pressed",String(button.dataset.window===state.selectedWindow));});
    syncLegend();
  }

  // The legend lists only the strike ages the selected window can contain.
  function syncLegend() {
    const selected = state.selectedWindow;
    const recent = $("#legendRecent")?.querySelector?.("span"), old = $("#legendOld");
    if (recent) recent.textContent = selected === "live" ? "Over 5 min" : "5–60 min";
    if (old) {
      old.hidden = selected === "live" || selected === "60";
      const label = old.querySelector?.("span"); if (label) label.textContent = selected === "360" ? "1–6 hr" : "1–24 hr";
    }
  }

  let choosingMapLocation = false;

  function toggleMapLocation() {
    choosingMapLocation = !choosingMapLocation;
    $("#setHere").textContent = choosingMapLocation ? "Cancel picking" : "Pick on map";
    if (choosingMapLocation) setPane("map");
    $("#setHere").setAttribute("aria-pressed", String(choosingMapLocation));
    $("#map").classList.toggle("choosing-location", choosingMapLocation);
    if (choosingMapLocation) toast("Choose your location", "Zoom and drag to find your point, then click the map to save it.");
  }

  function setMapLocation(event) {
    if (!choosingMapLocation) return;
    const coords = {
      latitude: event.latlng.lat,
      longitude: ((event.latlng.lng + 180) % 360 + 360) % 360 - 180,
      accuracy: 0,
    };
    if (!validLocation(coords)) return;
    locationGeneration++;
    applyLocation(coords, "manual", false);
    els.manualLatitude.value = String(coords.latitude);
    els.manualLongitude.value = String(coords.longitude);
    toggleMapLocation();
  }

  let locationRequest = null;
  let locationGeneration = 0;
  let approximatePosition = null;

  function applyLocation(coords, source = "automatic", recenter = true) {
    state.userLocation = { lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy, source };
    approximatePosition = null;
    els.approximateLocationButton.hidden = true;
    updateLocationLayers();
    updateLocationUI();
    updateLatestStrike();
    updateProximityStats();
    const locationSaved=saveSettings();
    hazardAlerts?.check();
    askRain(true);
    // The service must not go on with the old place if this window ends without a word.
    watchTurns?.start();
    if (recenter) state.map?.flyTo?.([state.userLocation.lat, state.userLocation.lon], 6, { ...UI.flyOptions(1.1) });
    ($("#locationFeedback") || els.permissionNote).textContent = source === "manual"
      ? "Monitoring your manually chosen point. Distance calculations stay local."
      : `Location uncertainty: approximately ${formatMiles(coords.accuracy / 1609.344)}. Distances and alerts use the estimated centre.`;
    toast("Location set", `${formatCoordinates(state.userLocation.lat, state.userLocation.lon)} · ${locationSaved ? "saved on this device" : "applied for this session; saving failed"}.`);
  }

  function useApproximateLocation() {
    if (!approximatePosition) return;
    locationGeneration++;
    applyLocation(approximatePosition.coords);
  }

  function setManualLocation(event) {
    event.preventDefault();
    const latitude = els.manualLatitude.value.trim();
    const longitude = els.manualLongitude.value.trim();
    const coords = { latitude: Number(latitude), longitude: Number(longitude), accuracy: 0 };
    if (!latitude || !longitude || !validLocation(coords)) {
      ($("#locationFeedback") || els.permissionNote).textContent = "Enter latitude from −90 to 90 and longitude from −180 to 180.";
      return false;
    }
    // A pending automatic result must not overwrite a manually chosen point.
    locationGeneration++;
    applyLocation(coords, "manual");
    return true;
  }

  function requestLocation() {
    if (locationRequest) return locationRequest;
    if (!platform.locationAdapter.available()) {
      ($("#locationFeedback") || els.permissionNote).textContent = "Automatic location is unavailable. Enter your coordinates below.";
      toast("Location unavailable", ($("#locationFeedback") || els.permissionNote).textContent);
      return Promise.resolve(false);
    }
    const generation = ++locationGeneration;
    approximatePosition = null;
    els.approximateLocationButton.hidden = true;
    els.enableLocationButton.disabled = true;
    els.locationButton.disabled = true;
    els.enableLocationButton.textContent = "Locating…";
    locationRequest = (async () => {
      try {
        const position = await platform.locationAdapter.current();
        if (generation !== locationGeneration) return false;
        applyLocation(position.coords);
        return true;
      } catch (error) {
        if (generation !== locationGeneration) return false;
        ($("#locationFeedback") || els.permissionNote).textContent = locationErrorMessage(error);
        if (error.code === "coarse" && validLocation(error.position?.coords)) {
          approximatePosition = error.position;
          const coords = error.position.coords;
          els.approximateLocationButton.textContent = `Use ${formatCoordinates(coords.latitude, coords.longitude)} (±${formatMiles(coords.accuracy / 1609.344)})`;
          els.approximateLocationButton.hidden = false;
        }
        toast("Location not updated", ($("#locationFeedback") || els.permissionNote).textContent);
        return false;
      } finally {
        els.enableLocationButton.disabled = false;
        els.locationButton.disabled = false;
        els.enableLocationButton.innerHTML = 'Locate me <kbd>G</kbd>';
        locationRequest = null;
      }
    })();
    return locationRequest;
  }

  /** Whether lightning near the saved location can raise an alert at all. */
  function lightningIsWatchedHere() {
    return !state.userLocation || homeSatellites().size > 0;
  }

  function updateLocationUI() {
    if (!state.userLocation) return;
    // Once a place is saved, finding it again is no longer the main thing to do here.
    els.enableLocationButton.classList?.remove?.("primary");
    els.locationState.innerHTML = `
      <span class="target-icon">⌾</span>
      <div><strong>${formatCoordinates(state.userLocation.lat, state.userLocation.lon)}</strong><span>${state.userLocation.source === "manual" ? "Chosen manually" : `Automatic · uncertainty ±${formatMiles(state.userLocation.accuracy / 1609.344)}`} · ${state.radiusMiles}-mile alert radius${lightningIsWatchedHere() || isDemo ? "" : " · no free lightning satellite watches this place"}</span></div>`;
    els.enableLocationButton.disabled = false;
  }

  function updateLocationLayers() {
    if (!state.map || !state.rangeLayer || !state.homeLayer) return;
    state.rangeLayer.clearLayers();
    state.homeLayer.clearLayers();
    if (!state.userLocation) return;
    L.circle([state.userLocation.lat, state.userLocation.lon], {
      radius: state.radiusMiles * 1609.344,
      color: state.activePalette.violet,
      weight: 1,
      opacity: 0.8,
      fillColor: state.activePalette.violet,
      fillOpacity: 0.07,
      dashArray: "5 6",
    }).addTo(state.rangeLayer);
    L.marker([state.userLocation.lat, state.userLocation.lon], {
      icon: L.divIcon({ className: "", html: '<div class="home-marker"></div>', iconSize: [14, 14], iconAnchor: [7, 7] }),
      zIndexOffset: 1000, interactive: false, keyboard: false, // It has nothing to open.
    }).addTo(state.homeLayer);
    updateLocationUI();
  }

  async function toggleNotifications() {
    if (!els.notificationToggle.checked) {
      state.notificationsEnabled = false;
      updateNotificationUI();
      saveSettings();
      toast("Desktop alerts off", "This includes the hazards ticked below. Your radius and choices are kept.");
      return;
    }

    if (!state.userLocation && !(await requestLocation())) {
      els.notificationToggle.checked = false;
      return;
    }
    if (platform.notificationAdapter.permission() === "unsupported") {
      els.notificationToggle.checked = false;
      toast("Notifications unavailable", "This app does not support desktop notifications.");
      return;
    }
    const permission = platform.notificationAdapter.permission() === "granted" ? "granted" : await platform.notificationAdapter.requestPermission();
    state.notificationsEnabled = permission === "granted";
    updateNotificationUI();
    saveSettings();
    if (state.notificationsEnabled) toast("Desktop alerts on", `You’ll be notified about lightning within ${state.radiusMiles} miles, and about anything ticked below.`);
    else toast("Permission needed", "Enable desktop notifications for Stormtrace.");
  }

  function updateNotificationUI() {
    els.notificationToggle.checked = state.notificationsEnabled;
    const permission = platform.notificationAdapter.permission();
    if (els.notificationState) els.notificationState.textContent = permission === "denied" ? "Blocked by the system" : !state.notificationsEnabled ? "Off" : permission !== "granted" ? "Permission needed" : lightningIsWatchedHere() ? `On · within ${state.radiusMiles} mi` : "On · not for lightning";
    if (permission === "denied") {
      els.permissionNote.textContent = "Desktop notifications are blocked. Location stays on this device.";
    } else if (state.notificationsEnabled) {
      els.permissionNote.textContent = "At most one lightning alert every two minutes. Your location and alerts stay on this device.";
    } else {
      els.permissionNote.textContent = "Notifications remain on this device. Monitoring points and distance calculations stay local. External maps, search and system location may make network requests.";
    }
  }

  function updateRadiusUI() {
    els.radiusRange.value = String(state.radiusMiles);
    els.radiusValue.textContent = String(state.radiusMiles);
    const fill = ((state.radiusMiles - 5) / 45) * 100;
    els.radiusRange.style.setProperty("--range-fill", `${fill}%`);
    updateLocationUI();
    if (els.notificationState) updateNotificationUI();
  }

  function updateProximityStats() {
    if (!state.userLocation) {
      els.nearbyCount.textContent = "—";
      els.closestStrike.textContent = "—";
      state.closestNearby = null;
      state.storm = null;
      renderOutlook();
      publishBarStatus();
      return;
    }
    const cutoff = clock.now() - 60 * 60 * 1000;
    const timeline = state.strikeTimeline;
    const start = timelineIndexAtOrAfter(cutoff - WINDOW_REACH_MS);
    const now = clock.now(), recent = [], lookAhead = stormKey !== (stormKey = [state.userLocation.lat, state.userLocation.lon, state.radiusMiles, state.monitoringPaused].join()) || performance.now() - stormAt >= STORM_LOOK_MS;
    let nearbyCount = 0;
    let closestDistance = Infinity;
    let closest = null;
    let newestNearby = 0;
    for (let index = start; index < timeline.length; index += 1) {
      const strike = timeline[index];
      if (!strikeIsAfter(strike, cutoff)) continue;
      const distance = strikeDistance(strike);
      if (lookAhead && core.isRecentCell(strike)) recent.push(strike);
      if (distance <= state.radiusMiles) {
        nearbyCount += strike.flashes || 1;
        // Meteosat's lightning is older when it arrives.
        const seen = (strike.latest ?? strike.time) + (SATELLITE_DELAY[strike.satellite] ?? 0);
        if (seen > newestNearby) newestNearby = seen;
      }
      if (distance < closestDistance) { closestDistance = distance; closest = strike; }
    }
    // Worked out afresh, so moving the place or the radius also changes what the bar says.
    state.lastNearbyStrikeAt = newestNearby;
    state.closestNearby = closest && { miles: closestDistance, at: closest.latest ?? closest.time, direction: core.compass(core.bearing(state.userLocation, closest)) };
    els.nearbyCount.textContent = nearbyCount ? nearbyCount.toLocaleString() : homeIsUnwatched() || "0";
    els.closestStrike.textContent = Number.isFinite(closestDistance) ? `${closest.satellite ? "~" : ""}${formatMiles(closestDistance)}` : "—";
    if (lookAhead) {
      stormAt = performance.now();
      state.storm = isDemo || state.monitoringPaused ? null : core.stormOutlook({ cells: recent, place: state.userLocation, radiusMiles: state.radiusMiles, now });
      checkStormAlert();
    }
    renderOutlook();
    publishBarStatus();
  }

  // ---- What is on its way ----
  function checkStormAlert() {
    const now = clock.now();
    if (!state.hazardAlerts.storms || !state.notificationsEnabled || !core.stormAlertDue(state.storm, state.lastStormAt, now)) return;
    if (deliverHazardAlert({ kind: "storm", ...core.stormAlertText(state.storm) })) state.lastStormAt = now;
  }

  /** Asks the local service, which reads the radar. The place goes no further than that. */
  async function askRain(now = false) {
    if (!state.rainOutlook || !state.userLocation || isDemo) { state.rainAnswer = null; rainTurn += 1; rainAskedAt = -Infinity; renderOutlook(); return publishBarStatus(); }
    if (!now && performance.now() - rainAskedAt < core.RAIN_CHECK_MS) return renderOutlook();
    // Asked for now means another place or a changed setting, so the last answer is no longer about this.
    if (now) { state.rainAnswer = null; renderOutlook(); }
    rainAskedAt = performance.now();
    const turn = rainTurn += 1;
    let answer = { result: null, reason: "unavailable" };
    try {
      const response = await fetch("/api/rain", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ place: { lat: state.userLocation.lat, lon: state.userLocation.lon } }), signal: AbortSignal.timeout(90000) });
      if (response.ok) answer = await response.json();
    } catch { /* asked again in ten minutes */ }
    // The place or the setting can have changed since.
    if (turn !== rainTurn) return;
    state.rainAnswer = core.nextRain(state.rainAnswer, answer);
    renderOutlook(); publishBarStatus();
  }

  function renderOutlook() {
    const node = $("#outlook");
    if (!node) return;
    const waiting = state.rainOutlook && state.userLocation && !isDemo && !state.rainAnswer ? { title: "Checking the radar", detail: "The first check can take a minute.", urgent: false } : null;
    const lines = [state.storm?.line, core.rainStatus(state.rainAnswer, clock.now(), { reasons: true, time: UI.time }) || waiting].filter(Boolean);
    node.hidden = !lines.length;
    node.replaceChildren(...lines.map(({ title, detail, urgent }) => {
      const row = document.createElement("div"), strong = document.createElement("strong"), span = document.createElement("span");
      row.className = `outlook-line${urgent ? " is-urgent" : ""}`; strong.textContent = title; span.textContent = detail; row.append(strong, span);
      return row;
    }));
  }

  // ---- Hazard location alerts and the bar status ----
  function startHazardAlerts() {
    if (!globalThis.StormtraceHazardAlerts) return;
    hazardAlerts ||= globalThis.StormtraceHazardAlerts.create({
      getLocation: () => state.userLocation, getSettings: () => state.hazardAlerts,
      notify: deliverHazardAlert, onChange: renderHazardAlerts, now: clock.now, demo: isDemo,
    });
    hazardAlerts.start();
  }

  function deliverHazardAlert(match) {
    // The service may have announced it already. Until it has said so this is not marked as shown, and comes again.
    if (watchTurns && !watchTurns.settled) { alertsWaiting = true; return false; }
    if (state.notificationsEnabled && platform.notificationAdapter.permission() === "granted") {
      const notification = platform.notificationAdapter.show({ title: match.title, body: match.body, icon: "/icon.svg", tag: `stormtrace-${match.kind}` });
      notification.onclick = () => { window.focus(); notification.close(); };
    }
    toast(match.title, match.body);
    return true;
  }

  const HAZARD_LABELS = { warning: "Severe weather warnings", flood: "Flood warnings", earthquake: "Earthquakes" };
  function renderHazardAlerts(alertState = hazardAlerts?.state) {
    const node = $("#hazardAlertStatus");
    if (!node || !alertState) return;
    const enabled = state.hazardAlerts.warnings || state.hazardAlerts.floods || state.hazardAlerts.quakes;
    if (!enabled) node.textContent = "";
    else if (isDemo) node.textContent = "Hazard alerts are off in demo mode.";
    else if (!state.userLocation) node.textContent = "Set your location to check hazards there.";
    else if (alertState.checking && !Object.keys(alertState.status).length) node.textContent = "Checking official sources…";
    else {
      const parts = Object.entries(alertState.status).map(([kind, status]) => {
        const count = alertState.matches.filter((m) => m.kind === kind).length;
        if (status.uncovered) return `${HAZARD_LABELS[kind]}: no source for your location`;
        if (status.error && !status.checkedAt) return `${HAZARD_LABELS[kind]}: check failed, retrying`;
        if (!status.checkedAt && !count) return `${HAZARD_LABELS[kind]}: checking`;
        return `${HAZARD_LABELS[kind]}: ${count ? `${count} affecting you` : status.unchecked ? "none found yet" : status.unplaced || status.unreadable ? "none found" : "none affecting you"}${status.unchecked ? ` (${status.unchecked} ${status.unchecked === 1 ? "area" : "areas"} still to check)` : ""}${status.unplaced ? ` (${status.unplaced} without a usable map area)` : ""}${status.unreadable ? ` (${status.unreadable} could not be read)` : ""}${status.error ? " (last check failed)" : ""}`;
      });
      const checked = Math.max(0, ...Object.values(alertState.status).map((s) => s.checkedAt || 0));
      const vague = state.userLocation.source !== "manual" && state.userLocation.accuracy >= 1000 ? state.userLocation.accuracy : 0;
      node.textContent = `${parts.join(" · ")}.${checked ? ` Checked ${UI.date(checked)}.` : ""}${state.notificationsEnabled ? "" : " Turn on Desktop alerts for notifications."}${vague ? ` Your location is only known to within ${formatMiles(vague / 1609.344)}, so check the maps for warnings close by.` : ""}`;
    }
    publishBarStatus();
  }

  // The bar shows the most urgent current alert: nearby lightning first, then hazards.
  function currentBarAlert() {
    if (!state.userLocation) return null;
    if (clock.now() - state.lastNearbyStrikeAt < 10 * 60 * 1000) return { kind: "lightning", title: `Lightning within ${state.radiusMiles} miles` };
    const match = hazardAlerts?.state.matches[0];
    return match ? { kind: match.kind, title: match.title } : null;
  }

  /** The lines of the card under the bar icon. */
  function currentGlance() {
    const since = state.userLocation ? state.coverage.since(homeSatellites(), clock.now()) : null;
    return core.glanceLines({
      place: state.userLocation, radiusMiles: state.radiusMiles, now: clock.now(), storm: state.storm?.line, rain: core.rainStatus(state.rainAnswer, clock.now(), { time: UI.time }), hazards: hazardAlerts?.state.matches, hazardStatus: hazardAlerts?.state.status,
      lightning: { covered: Boolean(state.userLocation) && homeSatellites().size > 0, state: state.monitoringPaused ? "paused" : state.homeLightning, gaps: state.homeGaps, since, closest: state.closestNearby },
    });
  }

  function publishBarStatus() {
    if (isDemo) return;
    const alert = currentBarAlert(), lines = currentGlance(), signature = JSON.stringify([alert, lines]);
    // Changes go at once; the rest is sent again before it expires in the service.
    if (signature === barSignature && Date.now() - barPublishedAt < 2 * 60 * 1000) return;
    barSignature = signature; barPublishedAt = Date.now();
    const until = Date.now() + 5 * 60 * 1000;
    fetch("/api/bar-status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ alert: alert ? { ...alert, until } : null, glance: { lines, until } }) }).catch(() => { barSignature = ""; });
  }

  function checkProximityAlert(strike) {
    if (!state.notificationsEnabled || !state.userLocation || platform.notificationAdapter.permission() !== "granted") return;
    if (!core.lightningAlertDue(strike, state.lastAlertAt, clock.now())) return;
    const distance = strikeDistance(strike);
    if (distance > state.radiusMiles) return;
    state.lastAlertAt = clock.now();
    const notification = platform.notificationAdapter.show({ title: "Lightning inside your alert radius",
      body: `${strike.satellite ? "About " : ""}${formatMiles(distance)} away · ${strike.region} · ${strike.satellite === "meteosat" ? "seen" : "detected"} ${relativeAge(strike.latest ?? strike.time)}`,
      icon: "/icon.svg",
      tag: "stormtrace-nearby",
    });
    notification.onclick = () => {
      window.focus();
      state.map?.flyTo([strike.lat, strike.lon], 9);
      notification.close();
    };
    setTimeout(() => notification.close(), 12000);
    toast("Nearby lightning detected", `${formatMiles(distance)} from your location.`);
  }

  const ANGLE = String.raw`([-+]?\d+(?:\.\d+)?)\s*(?:°\s*(?:(\d+(?:\.\d+)?)\s*['′]\s*(?:(\d+(?:\.\d+)?)\s*["″]\s*)?)?)?`;
  const COORDINATES = new RegExp(`^${ANGLE}([NSEW])?(?:\\s*[,;/]\\s*|\\s+|(?<=[NSEW°'′"″]))${ANGLE}([NSEW])?$`, "i");
  const LETTERS_FIRST = new RegExp(`^([NSEW])\\s*${ANGLE}[\\s,;/]*([NSEW])\\s*${ANGLE}$`, "i");
  /** Two coordinates as people, or this page, write them; null for anything else. They are read here and never looked up. */
  function readCoordinates(text) {
    const plain = text.trim().replace(/[−–]/g, "-"), before = LETTERS_FIRST.exec(plain);
    const match = before ? [plain, ...before.slice(2, 5), before[1], ...before.slice(6, 9), before[5]] : COORDINATES.exec(plain);
    // No place is called this: degrees written in a way that is not understood stay on this device as well.
    if (!match) return /^[-+\d\s.,;:/°'′"″NSEW]+$/i.test(plain) && /\d\s*°/.test(plain) ? { lat: NaN, lon: NaN } : null;
    const read = ([degrees, minutes = 0, seconds = 0, letter = ""]) => {
      const size = Math.abs(Number(degrees)) + Number(minutes) / 60 + Number(seconds) / 3600;
      return { value: degrees.startsWith("-") || /[SW]/i.test(letter) ? -size : size, axis: /[NS]/i.test(letter) ? "lat" : letter ? "lon" : "" };
    };
    const first = read(match.slice(1, 5)), second = read(match.slice(5, 9));
    if (first.axis && first.axis === second.axis) return { lat: NaN, lon: NaN };
    const swapped = first.axis === "lon" || second.axis === "lat";
    return { lat: (swapped ? second : first).value, lon: (swapped ? first : second).value };
  }

  let searchGeneration=0, searchSelection=-1;
  async function runSearch(query) {
    const generation=++searchGeneration;searchSelection=-1;
    const value = query.trim();
    if (!value) return;
    const coordinates = readCoordinates(value);
    if (coordinates) {
      const { lat, lon } = coordinates;
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        state.map?.flyTo([lat, lon], 7, { ...UI.flyOptions(1) });
        els.placeSearch.value = formatCoordinates(lat, lon);
        hideSearchResults();
        return;
      }
    }

    if (coordinates) { $('#searchStatus').textContent='Coordinates are out of range. Use latitude −90 to 90, longitude −180 to 180.';toast('Check coordinates',$('#searchStatus').textContent);return; }
    els.searchResults.hidden = false;els.placeSearch.setAttribute('aria-expanded','true');
    els.searchResults.innerHTML = '<div class="empty-state" style="padding:9px">Searching map index…</div>';
    try {
      const result = await placeProvider.search(value);
      if (generation !== searchGeneration) return;
      $('#searchStatus').textContent=`Results for ${value}: ${result.records.length} matches.`;
      state.providerHealth[placeProvider.id] = result.health;
      showSearchResults(result.records);
    } catch {
      if (generation !== searchGeneration) return;
      $("#searchStatus").textContent="Place search unavailable. Retry or enter valid coordinates.";
      state.providerHealth[placeProvider.id] = { ...placeProvider.health, freshness: core.freshness(placeProvider.health) };
      els.searchResults.innerHTML = '<div class="empty-state" style="padding:9px">Place search is offline. Coordinates still work.</div>';
    }
  }

  function showSearchResults(results) {
    if (!results.length) {
      els.searchResults.innerHTML = '<div class="empty-state" style="padding:9px">No matching place found.</div>';
      return;
    }
    els.searchResults.innerHTML = results.map((result, index) => {
      const primary = result.name;
      return `<button class="search-result" id="place-result-${index}" data-index="${index}" role="option" aria-selected="false">${escapeHtml(primary)}<small>${escapeHtml(result.description)}</small></button>`;
    }).join("");
    els.searchResults.querySelectorAll(".search-result").forEach((button) => {
      button.addEventListener("click", () => {
        const result = results[Number(button.dataset.index)];
        state.map?.flyTo([Number(result.lat), Number(result.lon)], 7, { ...UI.flyOptions(1) });
        els.placeSearch.value = result.label;
        hideSearchResults();
      });
    });
  }

  function hideSearchResults() { searchGeneration++;searchSelection=-1;els.searchResults.hidden=true;els.placeSearch.setAttribute("aria-expanded","false");els.placeSearch.removeAttribute?.("aria-activedescendant"); }

  function showMapMessage(title, body) {
    els.mapMessageTitle.textContent = title;
    els.mapMessageBody.textContent = body;
    els.mapMessage.hidden = false;
  }

  function toast(title, body) {
    const node = document.createElement("div");
    node.className = "toast";
    node.innerHTML = `<i aria-hidden="true">ϟ</i><div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(body)}</span></div>`;
    els.toastStack.append(node);
    setTimeout(() => node.remove(), 5000);
  }

  function updateClock() {
    if (document.hidden) return;
    els.clock.textContent = state.timeZone === "system"
      ? `Local ${new Intl.DateTimeFormat("en-GB",{timeStyle:"short"}).format(Date.now())}`
      : `UK local ${new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",timeStyle:"short"}).format(Date.now())}`;
  }

  function relativeAge(time) {
    const seconds = Math.max(0, Math.round((clock.now() - time) / 1000));
    if (seconds < 5) return "just now";
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${minutes % 60}m ago`;
  }

  function formatCoordinates(lat, lon) {
    return `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? "N" : "S"} / ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? "E" : "W"}`;
  }

  function formatMiles(miles) {
    if (!Number.isFinite(miles)) return "—";
    return miles < 10 ? `${miles.toFixed(1)} mi` : `${Math.round(miles).toLocaleString()} mi`;
  }

  function strikeDistance(strike) {
    if (!state.userLocation) return Infinity;
    const { lat, lon } = state.userLocation;
    if (state.distanceLatitude !== lat || state.distanceLongitude !== lon) {
      state.distanceCache = new WeakMap();
      state.distanceLatitude = lat;
      state.distanceLongitude = lon;
    }
    let distance = state.distanceCache.get(strike);
    if (distance === undefined) {
      distance = haversineMiles(lat, lon, strike.lat, strike.lon);
      state.distanceCache.set(strike, distance);
    }
    return distance;
  }

  function haversineMiles(lat1, lon1, lat2, lon2) {
    const toRadians = (value) => value * Math.PI / 180;
    const dLat = toRadians(lat2 - lat1);
    const dLon = toRadians(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
    return 3958.7613 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function escapeHtml(value) {
    const span = document.createElement("span");
    span.textContent = String(value ?? "");
    return span.innerHTML;
  }

  function applyReadingScale() {
    document.documentElement.style.setProperty("--reading-scale", String(state.readingScale));
    document.documentElement.toggleAttribute?.("data-larger-text", state.readingScale > 1);
  }

  function saveSettings() {
    const saved=writeSettings({
      window: state.selectedWindow,
      keepWatching: state.keepWatching,
      rainOutlook: state.rainOutlook,
      radiusMiles: state.radiusMiles,
      notificationsEnabled: state.notificationsEnabled,
      userLocation: state.userLocation,
      themeSource: state.themeSource,
      themeMode: state.themeMode,
      customPalette: state.customPalette,
      readingScale: state.readingScale,
      timeZone: state.timeZone,
      hazardAlerts: state.hazardAlerts,
      welcomeSeen: state.welcomeSeen,
      mapBrightness: state.mapBrightness,
      mapOpacity: state.mapOpacity,
      mapShade: state.mapShade,
    });
    shareKeepWatching();
    const status=$('#settingsSaveStatus');if(status)status.hidden=saved;return saved;
  }

  function openDatabase() { return platform.strikeStorage.open(); }

  // One after the other: a second reading must not see cells that the first is just joining into hours.
  let reading = Promise.resolve();
  function loadHistory() { return reading = reading.then(readHistory, readHistory); }
  async function readHistory() {
    if (!state.db) { addSaved(joinWatchedLightning([]).records); historyLoaded = true; return; }
    const saved = await platform.strikeStorage.load(state.db, clock.now() - HISTORY_HOURS * 60 * 60 * 1000, MAX_STORED_STRIKES);
    // Lightning that versions before 2.0 saved came from a network whose data may not be used this way.
    const retired = saved.filter((record) => !record.satellite && !String(record.id).startsWith("provider:") && record.provenance?.provider !== "lightning-history");
    const gone = new Set(retired);
    if (retired.length) platform.strikeStorage.replace(state.db, retired.map((record) => record.id), []);
    const records = retired.length ? saved.filter((record) => !gone.has(record)) : saved;
    state.loadedHistoryCount = records.length;
    // Thousands of cells come from the same file; they share one copy of its details, as they did when they arrived.
    const origins = new Map();
    for (const record of records) if (record.satellite && record.provenance) {
      const key = `${record.provenance.provider}:${record.provenance.upstreamId}:${record.provenance.fetchedAt}`;
      if (origins.has(key)) record.provenance = origins.get(key); else origins.set(key, record.provenance);
    }
    // Before older cells are joined into hours, while both counts of the same five minutes can still be compared.
    addSaved(joinWatchedLightning(records).records);
    historyLoaded = true;
    archiveOlderCells(true);
    els.historyState.textContent = records.length ? `${records.length.toLocaleString()} saved points` : "Building from this session";
  }

  function storeStrikes(strikes) {
    strikes.forEach((strike) => state.pendingWrites.set(strike.id, strike));
    if (state.pendingWrites.size >= 1000) flushStrikes();
    else if (state.writeTimer === null) state.writeTimer = setTimeout(flushStrikes, 2000);
  }

  function flushStrikes() {
    clearTimeout(state.writeTimer);
    state.writeTimer = null;
    if (!state.db || !state.pendingWrites.size) return;
    const strikes = [...state.pendingWrites.values()];
    state.pendingWrites.clear();
    try {
      platform.strikeStorage.write(state.db, strikes, () => scheduleDatabaseMaintenance());
      persistRevisions(strikes);
    } catch { /* private-mode quota or a closing tab */ }
  }

  function scheduleDatabaseMaintenance(delay = 60000) {
    if (state.databaseMaintenanceTimer !== null) return;
    state.databaseMaintenanceTimer = setTimeout(() => {
      state.databaseMaintenanceTimer = null;
      pruneDatabase();
    }, delay);
  }

  function pruneDatabase() {
    if (!state.db) return;
    // To a clock that is a day out, everything saved looks expired. Until it has been checked only the number is limited.
    const now = clock.now(), oldest = now - HISTORY_HOURS * 60 * 60 * 1000;
    try { if (clock.known) platform.strikeStorage.prune(state.db, oldest, MAX_STORED_STRIKES); else platform.strikeStorage.cap(state.db, MAX_STORED_STRIKES); }
    catch { /* profile may be closing */ }
    if (!clock.known) return;
    const expired = { "lightning-history": oldest, [RETIRED_SOURCE]: now };
    for (const [provider, before] of Object.entries(expired)) state.revisionHistory?.retain({ before, keepLatest: false, provider, maxEvents: MAX_STORED_STRIKES }).catch(reportStorageError);
  }

  function reportStorageError() { console.warn("Stormtrace revision storage unavailable"); }

  async function initializeRevisionHistory() {
    try {
      const storage = await platform.IndexedDBStorageAdapter.open();
      state.revisionHistory = new core.RevisionHistory(storage);
      await persistRevisions([...state.strikes.values()]);
    } catch { reportStorageError(); }
  }

  async function persistRevisions(strikes) {
    if (!state.revisionHistory || isDemo) return;
    try { for (const strike of strikes) { const event = core.lightningEvent(strike); if (event) await state.revisionHistory.record(event); } }
    catch { reportStorageError(); }
  }

  async function loadProviderHistory() {
    try {
      const response = await fetch("/api/history?since_minutes=1440");
      const payload = await response.json();
      if (payload.health) state.providerHealth["lightning-history"] = payload.health;
      if (!response.ok) return;
      if (payload.configured && Array.isArray(payload.flashes)) {
        // Satellites already hold the time since they were first read here; the key fills in what came before, and the places
        // they do not see.
        const since = new Map();
        for (const strike of state.strikes.values()) if (strike.satellite) since.set(strike.satellite, Math.min(strike.time, since.get(strike.satellite) ?? Infinity));
        ingestStrikes(core.normalizeBackfillResponse(payload).filter((strike) => !(strike.time >= since.get(core.lightningSatellite(strike.lat, strike.lon)?.id))), false, true);
        els.historyState.textContent = `${payload.flashes.length.toLocaleString()} points from your history provider`;
      }
    } catch { state.providerHealth["lightning-history"] = { lastError: { code: "network" }, freshness: "provider_error" }; }
  }

  function startDemo() {
    stopDemo();
    state.strikes.clear();
    state.strikeTimeline.length = 0;
    state.strikeTimelineStart = 0;
    state.lastStrike = null;
    const seedStrikes = generateDemoStrikes(760);
    ingestStrikes(seedStrikes, false, false);
    resumeDemo();
  }

  function resumeDemo() {
    stopDemo();
    if (state.monitoringPaused) return;
    setStatus("live", "Demo", "Simulated lightning");
    els.historyState.textContent = "24h demonstration archive";
    state.demoTimer = setInterval(() => {
      const strike = generateDemoStrikes(1, true);
      ingestStrikes(strike, true, false);
    }, 2300);
  }

  function stopDemo() {
    clearInterval(state.demoTimer);
    state.demoTimer = null;
  }

  function generateDemoStrikes(count, current = false) {
    const centers = [
      { lat: -2, lon: 118, spread: 8, weight: 1.4 },
      { lat: 4, lon: 24, spread: 10, weight: 1.2 },
      { lat: 17, lon: -91, spread: 7, weight: 0.9 },
      { lat: 31, lon: -96, spread: 9, weight: 1.0 },
      { lat: 23, lon: 82, spread: 9, weight: 1.15 },
      { lat: -12, lon: -59, spread: 10, weight: 0.8 },
      { lat: 46, lon: 14, spread: 7, weight: 0.6 },
    ];
    let seed = current ? Date.now() >>> 0 : 724193;
    const random = () => {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    const weighted = centers.flatMap((center) => Array(Math.ceil(center.weight * 5)).fill(center));
    return Array.from({ length: count }, (_, index) => {
      const center = weighted[Math.floor(random() * weighted.length)];
      const age = current ? random() * 4000 : Math.pow(random(), 1.75) * HISTORY_HOURS * 60 * 60 * 1000;
      const lat = Math.max(-82, Math.min(82, center.lat + (random() - 0.5) * center.spread));
      const lon = center.lon + (random() - 0.5) * center.spread * 1.6;
      return { id: `demo:${current ? Date.now() : 1}:${index}:${Math.round(random() * 1e7)}`, time: Date.now() - age, lat, lon, dev: 250 + random() * 6000 };
    });
  }
})();
