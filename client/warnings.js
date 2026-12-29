(() => {
  "use strict";
  const C = globalThis.StormtraceCore;
  const P = globalThis.StormtracePlatform;
  const UI = globalThis.StormtraceUI;
  const ID = "metoffice-warnings";
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const levelRank = { RED: 0, AMBER: 1, YELLOW: 2 };
  const weatherName = (name) => name.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
  const ukDate = (time) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(time);
  function visibleWarnings(records, now = Date.now()) {
    return records.filter((r) => r.domainPayload.status === "ISSUED" && r.validTo > now)
      .sort((a, b) => levelRank[a.domainPayload.classification] - levelRank[b.domainPayload.classification] || a.validFrom - b.validFrom || a.domainPayload.weatherTypes.join().localeCompare(b.domainPayload.weatherTypes.join()) || a.id.localeCompare(b.id));
  }
  function validBatch(payload) {
    if (!payload || typeof payload.configured !== "boolean" || !payload.health || (payload.configured && (!Array.isArray(payload.records) || !Array.isArray(payload.observations)))) throw new C.ProviderError("malformed", ID, "local_response");
    for (const item of [...(payload.records || []), ...(payload.observations || [])]) {
      try { C.event(item); } catch { throw new C.ProviderError("malformed", ID, "local_response"); }
      const p = item.domainPayload;
      if (![item.updatedAt, item.validFrom, item.validTo].every(Number.isFinite) || typeof p.headline !== "string" || typeof p.version !== "string" || ![p.description, p.instruction, p.updateReason].every((v) => typeof v === "string") || !p.weatherTypes?.every((v) => typeof v === "string") || !p.whatToExpect?.every((v) => typeof v === "string") || !p.affectedAreas?.every((a) => a && typeof a.regionName === "string" && Array.isArray(a.subRegions) && a.subRegions.every((v) => typeof v === "string"))) throw new C.ProviderError("malformed", ID, "local_response");
      if (item.kind !== "warning" || item.provider !== ID || !["RED", "AMBER", "YELLOW"].includes(item.domainPayload.classification) || !["ISSUED", "CANCELLED", "EXPIRED"].includes(item.domainPayload.status) || !Array.isArray(item.domainPayload.weatherTypes) || !Array.isArray(item.domainPayload.whatToExpect) || !Array.isArray(item.domainPayload.affectedAreas)) throw new C.ProviderError("malformed", ID, "local_response");
    }
    return payload;
  }
  class WarningController {
    constructor({ id = ID, endpoint = "/api/warnings", validate = validBatch, interval = 60000, retentionDays = 90, maxEvents = 5000, retainInterval = 3600000, isOlder = () => false, fetch: fetcher = (...args) => globalThis.fetch(...args), now = Date.now, history = null, snapshotStorage = null, onChange = () => {}, location = () => null, log = (entry) => console.warn("Stormtrace warnings", entry) } = {}) {
      Object.assign(this, { id, endpoint, validate, retentionDays, maxEvents, retainInterval, isOlder, fetch: fetcher, now, history, snapshotStorage, onChange, location, log });
      this.state = { components: [], retryAt: 0, records: [], health: C.health(interval), configured: null, cached: false, storageError: false, loading: false };
      this.inflight = null; this.lastRetainedAt = null;
    }
    async restore() {
      try {
        const snapshot = await this.snapshotStorage?.get("latest");
        if (snapshot) {
          this.validate({ ...snapshot, observations: [] });
          Object.assign(this.state, { records: snapshot.records, health: snapshot.health, configured: snapshot.configured, components: snapshot.components || [], cached: true });
          this.changed();
        }
      } catch { this.storageFailure(); }
    }
    storageFailure() { this.state.storageError = true; try { this.log({ provider: this.id, operation: "storage", code: "unavailable" }); } catch { /* diagnostics cannot break presentation */ } }
    changed() { this.onChange(this.state); }
    async recordObserved(records) {
      if (!this.history) return;
      // Observations and current records can overlap; process each revision once.
      const seen = new Set();
      for (const event of records) {
        const identity = JSON.stringify([event.id, C.revisionContent(event)]);
        if (seen.has(identity)) continue;
        seen.add(identity);
        const revisions = await this.history.revisions(this.id, event.id);
        const latest = revisions.at(-1)?.event;
        // Source revisions may be replayed after a server restart. Do not revert history.
        if (latest && (this.isOlder(event, latest) || latest.updatedAt > event.updatedAt || (latest.updatedAt === event.updatedAt && Number(latest.domainPayload.version) > Number(event.domainPayload.version)))) continue;
        if (latest && C.revisionContent(latest)===C.revisionContent(event)) continue;
        await this.history.record(event);
      }
    }
    refresh() {
      if (this.inflight) return this.inflight;
      this.inflight = this.load().finally(() => { this.inflight = null; }); return this.inflight;
    }
    async load() {
      this.state.loading = true; this.changed();
      const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 60000);
      try {
        const response = await this.fetch(this.endpoint, { cache: "no-store", signal: controller.signal });
        let payload;
        try { payload = await response.json(); } catch { throw new C.ProviderError("parse", this.id, "local_response"); }
        if (!response.ok) {
          this.state.retryAt = payload.retryAt || payload.health?.retryAt || this.now()+Math.max(60000,(payload.providerError?.retryAfter||60)*1000);
          this.state.health = payload.health || { ...this.state.health, lastError: payload.providerError || { code: "upstream" } };
          this.state.cached = true; this.state.configured = payload.configured ?? this.state.configured;
          return;
        }
        this.validate(payload);
        Object.assign(this.state, { records: clone(payload.records || []), health: clone(payload.health), configured: payload.configured, components: clone(payload.components || []), retryAt: payload.components?.some(c=>c.error) ? Math.min(...payload.components.filter(c=>c.error).map(c=>c.retryAt||this.now())) : payload.health?.lastSuccessfulFetch ? payload.health.lastSuccessfulFetch+payload.health.expectedUpdateInterval : 0, cached: false });
        try {
          await this.recordObserved([...(payload.observations || []), ...(payload.records || [])]);
          if (this.snapshotStorage) {
            const snapshot = { records: this.state.records, health: this.state.health, configured: this.state.configured, components: this.state.components };
            const signature = C.canonical(snapshot);
            if (signature !== this.snapshotSignature) {
              await this.snapshotStorage.update("latest", () => snapshot);
              this.snapshotSignature = signature;
            }
          }
          // Retention scans the shared archive; bound it independently of the poll rate.
          if (this.history && (this.lastRetainedAt == null || this.now() - this.lastRetainedAt >= this.retainInterval)) {
            await this.history.retain({ provider: this.id, before: this.now() - this.retentionDays * 86400000, keepLatest: false, maxEvents: this.maxEvents });
            this.lastRetainedAt = this.now();
          }
        } catch { this.storageFailure(); }
      } catch (error) {
        // Local connectivity failure has its own short retry window; a previous
        // successful source-cache deadline must not prevent reconnection.
        this.state.retryAt = this.now() + 60000;
        this.state.health = { ...this.state.health, lastAttemptedFetch: this.now(), lastError: C.providerError(error, this.id, "local_fetch").toJSON(), consecutiveFailures: this.state.health.consecutiveFailures + 1 };
        this.state.cached = true;
      } finally { clearTimeout(timeout); this.state.loading = false; this.changed(); }
    }
  }

  const REGION_KEY = "stormtrace:warning-region";
  const UK = "metoffice-warnings-esri";
  let savedLocation = () => null;
  let chosenRegion = null;

  function regionFor(location) {
    let saved;
    try { saved = (globalThis.StormtracePlatform?.settingsStorage || globalThis.localStorage)?.getItem(REGION_KEY); } catch { /* Storage may be unavailable. */ }
    const remembered = C.WARNING_REGIONS.find(region => region.id === (chosenRegion || saved));
    if (remembered) return remembered;
    const point = (location || savedLocation)();
    const [id] = C.warningSourcesFor(point?.lat, point?.lon);
    return C.WARNING_REGIONS.find(region => region.id === id)
      || C.WARNING_REGIONS[0];
  }

  function regionSelector(select, onChange) {
    if (!select) return;
    const europe = document.createElement("optgroup");
    europe.label = "Europe";
    for (const region of C.WARNING_REGIONS) {
      const option = UI.text(region.group === "europe" ? europe : select, "option", region.name);
      option.value = region.id;
    }
    select.append(europe);
    select.addEventListener("change", () => {
      const region = C.WARNING_REGIONS.find(candidate => candidate.id === select.value);
      if (!region) return;
      chosenRegion = region.id;
      try { (globalThis.StormtracePlatform?.settingsStorage || globalThis.localStorage)?.setItem(REGION_KEY, region.id); } catch { /* Keep the selection for this session. */ }
      onChange(region);
    });
  }

  function worldBatch(id, result) {
    const source = C.getSource(id);
    const hosts = { "nws-warnings": ["forecast.weather.gov", "www.weather.gov"], "eccc-warnings": ["weather.gc.ca", "www.weather.gc.ca"],
      "meteoalarm-warnings": ["meteoalarm.org", "www.meteoalarm.org"] };
    const malformed = () => new C.ProviderError("malformed", id, "local_response");
    if (result?.configured !== true || !result.health || !Array.isArray(result.records) ||
        !Array.isArray(result.observations) || result.records.length > (source.id === "meteoalarm-warnings" ? 3000 : 2000)) throw malformed();
    for (const record of result.records) {
      const p = record?.domainPayload;
      try { C.event(record); } catch { throw malformed(); }
      let url;
      try { url = new URL(p.url); } catch { throw malformed(); }
      if (record.kind !== "warning" || record.provider !== source.id || p.status !== "ISSUED" ||
          p.mode !== "bulletin" || typeof p.major !== "boolean" ||
          !["badge", "event", "headline", "area", "authority", "body", "instruction"].every(key => typeof p[key] === "string") ||
          ![record.observedAt, record.validFrom, record.validTo].every(Number.isFinite) ||
          (record.geometry && !["Polygon", "MultiPolygon"].includes(record.geometry.type)) ||
          url.protocol !== "https:" || url.username || url.password || !hosts[source.id].includes(url.host) ||
          (p.bulletins && (!Array.isArray(p.bulletins) || !p.bulletins.every(b => b && ["area","body","instruction"].every(k => typeof b[k] === "string"))))) throw malformed();
    }
    return result;
  }

  const worldControllers = new Map();
  const worldObservers = new Set();
  function worldController(id) {
    if (!worldControllers.has(id)) {
      worldControllers.set(id, new WarningController({
        id, endpoint: "/api/hazards?source=" + id, interval: C.getSource(id).expectedUpdateInterval,
        validate: result => worldBatch(id, result),
        onChange: () => { for (const notify of worldObservers) notify(id); }
      }));
    }
    return worldControllers.get(id);
  }

  const priority = { urgent: 0, high: 1, normal: 2, low: 3 };
  const badgeRank = { RED: 0, ORANGE: 1, YELLOW: 2, WARNING: 0, WATCH: 1, ADVISORY: 2, STATEMENT: 3 };
  function worldRecords(records, query = "", now = Date.now()) {
    return records.filter(({ validTo, domainPayload: p }) =>
      validTo > now && (!query || [p.event, p.area].some(value => value.toLowerCase().includes(query))))
      .sort((a, b) => (priority[a.displayPriority] ?? 2) - (priority[b.displayPriority] ?? 2) ||
        (badgeRank[a.domainPayload.badge] ?? 3) - (badgeRank[b.domainPayload.badge] ?? 3) ||
        b.observedAt - a.observedAt || a.id.localeCompare(b.id));
  }

  function sourceLink(parent, label, href, className = "") {
    const link = UI.text(parent, "a", label, className);
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  }

  function delayNotice(parent, source) {
    const notice = source.delayNotice || "Updates can take time to reach Stormtrace. Check the official source for current advice.";
    UI.text(parent, "p", notice, "world-warning-note");
  }

  function worldSource(parent, source) {
    parent.replaceChildren();
    sourceLink(parent, source.name, source.homepage);
    if (source.licence?.termsUrl) {
      UI.text(parent, "span", " · ");
      sourceLink(parent, "Source licence", source.licence.termsUrl);
    }
  }

  const worldColour = (source, badge) => source.colours?.[badge] || "#d4d8df";
  function worldTimes(parent, r, now) {
    const block = UI.text(parent, "div", "", "warning-validity");
    const status = UI.validityStatus(r.validFrom, r.validTo, now);
    block.dataset.state = status.state;
    UI.text(block, "span", status.text, "warning-validity-status");
    UI.text(block, "span", "Issued " + UI.date(r.observedAt));
    UI.text(block, "strong", UI.date(r.validFrom) + " to " + UI.date(r.validTo), "warning-validity-period");
    return block;
  }

  function worldDetails(parent, p) {
    const bulletins = p.bulletins?.length ? p.bulletins : [p];
    if (!bulletins.some(b => b.body || b.instruction)) return;
    const details = UI.text(parent, "details", "", "warning-popup-section");
    UI.text(details, "summary", "Warning text and instructions");
    for (const bulletin of bulletins) {
      if (bulletins.length > 1 && bulletin.area) UI.text(details, "h4", bulletin.area);
      if (Number.isFinite(bulletin.issuedAt)) UI.text(details, "p", "Issued " + UI.date(bulletin.issuedAt));
      if (bulletin.body) UI.text(details, "p", bulletin.body, "warning-text");
      if (bulletin.instruction) {
        UI.text(details, "h4", "Instructions");
        UI.text(details, "p", bulletin.instruction, "warning-text");
      }
    }
  }

  function mountWarnings({ getLocation = () => null, demo = false } = {}) {
    savedLocation = getLocation;
    const $ = (id) => document.getElementById(id);
    const dialog = $("warningsDialog"), list = $("warningList"), status = $("warningStatus"), refresh = $("warningRefresh");
    const panel = dialog.querySelector?.(".dialog-card");
    if (panel) UI.fitPanels([panel]);
    const controller = new WarningController({ location: getLocation, onChange: render });
    const summaries = new WarningController({ id: 'metoffice-warnings-rss', endpoint: '/api/hazards?source=metoffice-warnings-rss', interval: 300000, validate: payload => globalThis.StormtracePublicHazards.validBatch('metoffice-warnings-rss',payload), onChange: render });
    $("warningAttribution").textContent = C.getSource(ID).attribution;
    const collection = UI.collection(dialog,list,$("warningArchive"),$("warningHistory"));
    dialog.addEventListener("collectionchange",render);
    let timer = null, initialization = null, region = C.WARNING_REGIONS[0];
    const select = $("warningRegion");
    const historyButton = $("warningHistory");
    const historyNote = $("warningWorldHistory");
    const ukLinks = $("warningUkLinks");
    const sourceLinks = $("warningWorldLinks");
    const delay = $("warningWorldDelay");
    regionSelector(select, chooseRegion);
    worldObservers.add(id => { if (region.id === id) render(); });

    function chooseRegion(next) {
      if (region.id !== next.id) collection.reset();
      region = next;
      if (select) select.value = region.id;
      render();
      poll();
      clearInterval(timer);
      if (dialog.open && !demo) timer = setInterval(poll, region.id === UK ? 60000 : 15000);
    }

    function renderWorld() {
      const source = C.getSource(region.id);
      const active = worldController(region.id), state = active.state;
      const all = demo ? [] : worldRecords(state.records, "", active.now());
      const filtered = worldRecords(all, collection.filter(), active.now());
      refresh.disabled = demo || state.loading;
      status.textContent = demo ? "Live warnings are disabled in demo mode." : UI.healthMessage(state, active.now(), "warnings", all.length);
      if (!demo) UI.sourceStatus("warningsButton", state);
      collection.summary?.(filtered.length, all.length);
      UI.keyed(list, filtered.slice(0, collection.limit()), (parent, r) => {
        const p = r.domainPayload;
        const card = text(parent, "article", "", "warning-card world-warning-card");
        card.style.setProperty("--world-warning-colour", worldColour(source, p.badge));
        text(card, "span", p.badge, "warning-badge");
        text(card, "h3", p.event);
        UI.cardActions(card, {
          onShowMap: r.geometry ? () => globalThis.StormtraceWarningMap?.show({ region: region.id, id: r.id }) : null,
          link: { label: "Read the official warning", url: p.url }
        });
        if (p.headline !== p.event) text(card, "p", p.headline);
        text(card, "p", p.area);
        worldTimes(card, r, active.now());
        worldDetails(card, p);
        const geometryNote = p.geometryNote || (!r.geometry && "No map area is available for this warning.");
        if (geometryNote) text(card, "p", geometryNote, "world-warning-note");
        text(card, "p", source.attribution + (p.authority !== source.authority ? " · " + p.authority : ""), "dialog-attribution");
        if (source.delayNotice) {
          sourceLink(card, "MeteoAlarm website", source.homepage);
          delayNotice(card, source);
        }
      }, UI.timeZone());
    }
    function initialize() {
      return initialization ||= initializeStorage();
    }
    async function initializeStorage() {
      try {
        const [revisions, snapshots] = await Promise.all([P.IndexedDBStorageAdapter.open(), P.IndexedDBStorageAdapter.open(undefined, "stormtrace-warning-state")]);
        controller.history = new C.RevisionHistory(revisions); controller.snapshotStorage = snapshots;
        await controller.restore();
      } catch { controller.storageFailure(); }
    }
    function text(parent, tag, value, className = "") { const node = document.createElement(tag); node.textContent = value; node.className = className; parent.append(node); return node; }
    // Selecting a card opens the warning map focused on the matching area; its own links and buttons keep their actions.
    function linkToMap(card, query) {
      const show = () => globalThis.StormtraceWarningMap?.show(query);
      card.classList?.add("warning-card-mappable");
      card.addEventListener("click", (e) => { if (!e.target?.closest?.("a,button,summary,ul,input")) show(); });
      return show;
    }
    function paragraph(parent, heading, value) { if (!value) return; text(parent, "h4", heading); text(parent, "p", value, "warning-text"); }
    function render() {
      if (!dialog.open) return;
      const isUK = region.id === UK;
      historyButton.hidden = !isUK;
      if (ukLinks) ukLinks.hidden = !isUK;
      if (historyNote) historyNote.hidden = isUK;
      if (sourceLinks) sourceLinks.hidden = isUK;
      if (delay) delay.hidden = isUK;
      const source = C.getSource(isUK ? ID : region.id);
      $("warningAttribution").textContent = source.attribution;
      if (!isUK) {
        if (sourceLinks && sourceLinks.dataset.source !== source.id) {
          worldSource(sourceLinks, source);
          sourceLinks.dataset.source = source.id;
        }
        if (delay) delay.textContent = source.delayNotice || "";
        renderWorld();
        return;
      }
      const state = controller.state;
      refresh.disabled = state.loading || demo;
      $("warningHistory").disabled = demo;

      if (demo) { status.textContent = "Live warnings are disabled in demo mode."; return; }
      UI.sourceStatus("warningsButton",state);
      if (state.configured === false) {
        collection.reset();
        const s=summaries.state;
        status.textContent = `Showing public summaries. ${UI.healthMessage(s,summaries.now(),s.records?.length===1?'warning summary':'warning summaries')} Full warning details need a free Met Office key; see the setup link.`;
        refresh.disabled=s.loading||demo;
        $("warningHistory").disabled=true;
        $("warningStorageStatus").textContent='Public summaries are not saved on this device. They do not include warning areas or per-warning issue and expiry times. A summary disappearing does not mean the warning was cancelled.';
        UI.sourceStatus('warningsButton',s);
        const records=s.records.filter(r=>UI.matches(r,collection.filter())).sort((a,b)=>levelRank[a.domainPayload.badge]-levelRank[b.domainPayload.badge]);
        collection.summary?.(records.length,s.records.length);
        UI.keyed(list,records.slice(0,collection.limit()),(parent,r)=>{
          const p=r.domainPayload,card=text(parent,'article','','warning-card');card.dataset.level=p.badge;
          text(card,'span',weatherName(p.badge),'warning-badge');text(card,'h3',p.title);
          UI.cardActions(card,{onShowMap:linkToMap(card,{level:p.badge,types:p.weatherTypes,areas:p.affectedAreas||[]}),link:{label:'Read the full Met Office warning',url:p.url}});
          text(card,'p',p.body,'warning-text');
          text(card,'p','Official summary. Open the warning for full details, timing and advice.','warning-text');
        });
        return;
      }
      const all = visibleWarnings(state.records, controller.now()), records = all.filter(r=>UI.matches(r,collection.filter()));
      if (!collection.isHistory?.()) collection.summary?.(records.length,all.length);
      UI.sourceStatus("warningsButton",state);
      status.textContent = UI.healthMessage(state,controller.now(),"issued warnings",all.length);
      if (state.storageError) document.getElementById('warningStatus').textContent += ' Saved history is unavailable.';
      $("warningStorageStatus").textContent = state.storageError ? "Saved history is unavailable on this device; live warnings remain viewable." : "This device keeps warning versions seen while this view was open, for up to 90 days, including cancellations.";
      UI.keyed(list, records.slice(0,collection.limit()), (list,event) => {
        const p = event.domainPayload;
        const card = text(list, "article", "", "warning-card"); card.dataset.level = p.classification;
        text(card, "span", weatherName(p.classification), "warning-badge");
        text(card, "h3", p.weatherTypes.map(weatherName).join(" & "));
        UI.cardActions(card, { onShowMap: linkToMap(card, { level: p.classification, types: p.weatherTypes, areas: p.affectedAreas, validFrom: event.validFrom }) });
        UI.validity(card, event.validFrom, event.validTo, controller.now());
        text(card, "p", `Issued ${ukDate(event.observedAt)} · updated ${ukDate(event.updatedAt)} · version ${p.version}`);
        text(card, "h4", p.headline);
        const point = getLocation();
        if (point && C.pointInPolygon([point.lon, point.lat], event.geometry)) text(card, "p", "Your saved monitoring point is within this warning area.", "warning-relevance");
        paragraph(card, "Affected areas", p.affectedAreas.map((a) => `${a.regionName}${a.subRegions.length ? `: ${a.subRegions.join(", ")}` : ""}`).join("\n"));
        text(card, "h4", "What to expect"); const ul = document.createElement("ul"); card.append(ul); for (const value of p.whatToExpect) text(ul, "li", value);
        paragraph(card, "Further details", p.description);
        paragraph(card, "What should I do", p.instruction);
        paragraph(card, "Update reason", p.updateReason);
        const historyButton = text(card, "button", "Revisions of this warning", "text-button"); historyButton.type = "button";
        const historyText = text(card, "div", "", "warning-history");
        historyButton.addEventListener("click", async () => {
          historyText.replaceChildren();
          try {
            const revisions = await controller.history?.revisions(ID, event.id) || [];
            if (!revisions.length) text(historyText, "p", "No revisions saved on this device yet.");
            for (const revision of revisions) {
              const old = revision.event;
              text(historyText, "p", `${ukDate(old.updatedAt)} · ${old.domainPayload.classification} · ${old.domainPayload.status} · version ${old.domainPayload.version}`);
              paragraph(historyText, "Update reason", old.domainPayload.updateReason);
            }
          } catch { text(historyText, "p", "Saved history is unavailable on this device."); }
        });
      },JSON.stringify(getLocation()));
    }
    async function poll(force = false) {
      if (demo || document.hidden || !dialog.open) return;
      if (region.id !== UK) {
        const active = worldController(region.id);
        if (force || active.now() >= active.state.retryAt) await active.refresh();
        return;
      }
      await initialize();
      if (dialog.open && !document.hidden && region.id === UK) {
        await controller.refresh();
        if (controller.state.configured === false && dialog.open && region.id === UK) await summaries.refresh();
      }
    }
    $("warningsButton").addEventListener("click", () => {
      dialog.showModal();
      chooseRegion(regionFor(getLocation));
    });
    refresh.addEventListener("click", () => poll(true));
    $("warningHistory").addEventListener("click", async () => {
      const archive = $("warningArchive"); archive.replaceChildren();
      await initialize();
      try {
        const revisions = await controller.history?.query({ provider: ID }) || [];
        revisions.sort((a, b) => b.event.updatedAt - a.event.updatedAt || b.sequence - a.sequence);
        UI.archiveView(archive,revisions,(archive,event) => {
          const p = event.domainPayload;
          const card = text(archive, "article", "", "warning-card"); card.dataset.level = p.classification;
          text(card, "span", weatherName(p.classification), "warning-badge");
          text(card, "h4", p.headline);
          text(card, "p", `${ukDate(event.updatedAt)} · ${p.status} · version ${p.version}`);
          UI.validity(card, event.validFrom, event.validTo, controller.now());
          paragraph(card, "Update reason", p.updateReason);
          paragraph(card, "Affected areas", p.affectedAreas.map((a) => `${a.regionName}: ${a.subRegions.join(", ")}`).join("\n"));
          text(card, "h4", "What to expect"); const ul = document.createElement("ul"); card.append(ul); for (const value of p.whatToExpect) text(ul, "li", value);
          paragraph(card, "Further details", p.description); paragraph(card, "What should I do", p.instruction);
        },collection);
      } catch { text(archive, "p", "Saved history is unavailable on this device."); }
    });
    dialog.addEventListener("close", () => { clearInterval(timer); timer = null; });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && dialog.open) poll(); });
    return controller;
  }
  globalThis.StormtraceWarnings = {
    WarningController, visibleWarnings, validBatch, ukDate, mountWarnings, regionFor, regionSelector,
    worldController, worldObservers, worldRecords, worldColour, worldTimes, worldDetails, worldSource,
    worldBatch, delayNotice, sourceLink
  };
})();
