(() => {
  'use strict';
  const C = globalThis.StormtraceCore;
  const caches = new WeakMap(), popupStates=new WeakMap();
  // Display zone is a viewer preference; stored source times stay unchanged.
  // Met Office warnings use fixedUkDate because NSWWS requires UK-local times.
  let zone = 'uk';
  function setTimeZone(value) { zone = value === 'system' ? 'system' : 'uk'; }
  function timeZone() { return zone; }
  const time = (value) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(zone === 'system' ? {} : { timeZone: 'Europe/London' }) }).format(value);
  // A warning's validity period as the most prominent detail: whether it is in force,
  // then the period itself. NSWWS requires UK-local times, so this ignores the time preference.
  const ukPart = (value, options) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', ...options }).format(value);
  function ukPeriod(from, to) {
    const day = (v) => ukPart(v, { weekday: 'short', day: 'numeric', month: 'short' }), time = (v) => ukPart(v, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return day(from) === day(to) ? `${day(from)}, ${time(from)} – ${time(to)}` : `${day(from)}, ${time(from)} – ${day(to)}, ${time(to)}`;
  }
  function duration(ms) {
    const hours = Math.round(ms / 3600000);
    if (ms < 3600000) { const minutes = Math.max(1, Math.round(ms / 60000)); return `${minutes} minute${minutes === 1 ? '' : 's'}`; }
    if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
    const days = Math.round(ms / 86400000); return `${days} days`;
  }
  function validityStatus(from, to, now) {
    if (now >= to) return { state: 'ended', text: 'Ended' };
    if (now >= from) return { state: 'active', text: `In force now · ends in ${duration(to - now)}` };
    return { state: 'upcoming', text: `Starts in ${duration(from - now)}` };
  }
  function validity(parent, from, to, now = Date.now()) {
    const block = document.createElement('div'); block.className = 'warning-validity';
    if (![from, to].every(Number.isFinite)) { text(block, 'strong', 'Validity period not supplied', 'warning-validity-period'); parent.append(block); return block; }
    const status = validityStatus(from, to, now); block.dataset.state = status.state;
    text(block, 'span', status.text, 'warning-validity-status');
    // Keep each end of the period together so a narrow popup wraps at the dash.
    text(block, 'strong', ukPeriod(from, to).split(' – ').map((end) => end.replace(/ /g, '\u00a0')).join(' – '), 'warning-validity-period');
    text(block, 'span', 'UK local time', 'warning-validity-zone');
    parent.append(block); return block;
  }
  const fixedUkDate = (value) => value == null ? 'Time not supplied' : new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'medium', timeStyle: 'short' }).format(value) + ' UK local';
  const date = (value) => value == null ? 'Time not supplied' : zone === 'system' ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(value) + ' ' + zoneName(value) : fixedUkDate(value);
  function zoneName(value) { return new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' }).formatToParts(value).find((part) => part.type === 'timeZoneName')?.value || 'local'; }
  function text(parent, tag, value, cls = '') { const n = document.createElement(tag); n.textContent = value; n.className = cls; parent.append(n); return n; }
  function keyed(container, records, build, extra = '') {
    const old = caches.get(container) || new Map(), next = new Map(), nodes = [];
    for (const r of records) {
      const copy = JSON.parse(JSON.stringify(r)); if (copy.provenance) delete copy.provenance.fetchedAt;
      const signature = C.canonical(copy) + (typeof extra === 'function' ? extra(r) : extra);
      let item = old.get(r.id);
      if (!item || item.signature !== signature) {
        const temp = document.createElement('div'); build(temp, r); const node = temp.firstElementChild || temp.children[0];
        if (item) {
          const details = [...(item.node.querySelectorAll?.('details') || [])];
          [...(node.querySelectorAll?.('details') || [])].forEach((d,i) => { d.open = details[i]?.open || false; });
          const controls=[...(item.node.querySelectorAll?.('button,a,summary,input,select')||[])],focused=document.activeElement;
          const focusKey=n=>`${n.tagName}:${n.getAttribute?.('aria-label')||n.textContent}`;
          const focusedKey=controls.includes(focused)?focusKey(focused):null;
          const history=item.node.querySelector?.('.warning-history'),newHistory=node.querySelector?.('.warning-history');if(history&&newHistory)newHistory.replaceChildren(...history.childNodes);
          if(focusedKey)node.restoreFocus=()=>{const target=[...node.querySelectorAll('button,a,summary,input,select')].find(n=>focusKey(n)===focusedKey);if(target)target.focus();else{node.tabIndex=-1;node.focus();}};
        }
        item = { node, signature };
      }
      next.set(r.id, item); nodes.push(item.node);
    }
    // Do not detach unchanged nodes, preserving focus, disclosure and scroll state.
    if (container.insertBefore) {
      for (const {node} of old.values()) if (!nodes.includes(node)) node.remove();
      nodes.forEach((node,i) => { if (container.children[i] !== node) container.insertBefore(node,container.children[i] || null); node.restoreFocus?.(); delete node.restoreFocus; });
    } else { container.replaceChildren(...nodes); }
    caches.set(container,next);
  }
  function healthMessage(state, now = Date.now(), noun = 'items', count = state.records?.length || 0) {
    // count is the displayed set; callers that filter records must pass it.
    const h = state.health || {}, checked = h.lastSuccessfulFetch == null ? 'Not checked yet.' : `Checked ${date(h.lastSuccessfulFetch)}.`;
    if (state.loading) return `Checking the source… ${checked}`;
    if (state.configured === false) return 'Setup required. Use the setup link or the official source.';
    const fresh = C.freshness(h,now);
    const componentFailure=state.components?.some(c=>c.error);
    const retry = state.retryAt || h.retryAt;
    const wait = retry > now ? ` Next source attempt after ${date(retry)}.` : '';
    const reason=h.lastError?.status===403?'The source blocked access (403); use its official website.':h.lastError?.code==='parse'||h.lastError?.code==='malformed'?'The source response could not be read. Try again or use the official website.':h.lastError?.code==='network'||h.lastError?.code==='timeout'?'Connection failed. Check network access and retry.':h.lastError||componentFailure?'One or more source products could not be retrieved.':h.lastSuccessfulFetch?'Source information is older than expected.':'Not checked yet. Select Refresh to retrieve data.';
    if (state.cached || h.lastError || !['fresh','delayed'].includes(fresh)) return `${count ? 'Cached information. ' : ''}${checked} ${reason}${wait}`;
    const partial=state.components?.filter(c=>c.error).length;
    // Entries that could not be read may matter here, so an empty list must not look complete.
    const lost=(state.components||[]).reduce((sum,c)=>sum+(c.unreadable||0),0),odd=lost?` ${lost} ${lost===1?'entry':'entries'} could not be read; check the official source.`:'';
    return `${partial?'Partial coverage. ':''}${checked}${fresh === 'delayed' ? ' Source information is delayed.' : ''} ${count} ${noun}.${odd}${count?'':' An empty feed is not an all-clear.'}`;
  }
  // Display rounding only; the source value stays unchanged in the record.
  function depth(km) { return km == null ? 'not supplied' : `${Math.round(km * 10) / 10} km`; }
  function announce(id, message) { const n=document.getElementById(id); if (n) n.textContent=message; }
  function sourceStatus(id,state) {
    const n=document.getElementById(id);if (!n) return;
    const label=n.dataset?.label || n.textContent; if (n.dataset) n.dataset.label=label;
    const partial=state.components?.some(c=>c.error);
    const [kind,status]=partial?['partial','Partial coverage']:state.loading?['checking','Checking…']:state.configured===false?['setup','Setup required']:state.health?.lastError?['failed','Retrieval failed']:state.cached?['cached','Cached']:state.health?.lastSuccessfulFetch?['ok',`Checked ${date(state.health.lastSuccessfulFetch)}`]:['idle','Not checked yet'];
    if (n.dataset) n.dataset.state=kind;
    n.title=`${label} · ${status}. Checked only while open.`;
    n.setAttribute?.('aria-label',`${label}, ${status}`);
  }
  function refreshPopupHealth() {
    for(const n of document.querySelectorAll?.('.popup-retrieval')||[]) {
      const state=popupStates.get(n);if(!state)continue;const {health:h,cached,format=date}=state;
      const stale=C.freshness({...h,available:h.available??true},Date.now())==='stale';
      const message=`${cached||h.lastError?'Cached after retrieval failure. ':''}${h.lastSuccessfulFetch==null?'Retrieval time unavailable.':`Last checked ${format(h.lastSuccessfulFetch)}.`}${stale?' Information is older than expected; reopen the source view to check it.':''} Check the official source for current information.`;
      if(n.textContent!==message)n.textContent=message;
    }
  }
  function popupHealth(parent,health={},cached=false,format=date) {
    const n=text(parent,'p','','flood-map-time popup-retrieval');
    const update=(h=health,cache=cached)=>{popupStates.set(n,{health:h,cached:cache,format});n.textContent=`${cache||h.lastError?'Cached after retrieval failure. ':''}${h.lastSuccessfulFetch==null?'Retrieval time unavailable.':`Last checked ${format(h.lastSuccessfulFetch)}.`} Check the official source for current information.`;refreshPopupHealth();};update();return update;
  }
  // MapLibre 6 requires WebGL2 and the module loader; without either, use raster tiles.
  function vectorMapAvailable() {
    if (!globalThis.maplibregl?.Map || !globalThis.L?.maplibreGL) return false;
    try { return Boolean(document.createElement('canvas').getContext('webgl2')); } catch { return false; }
  }
  const POPUP_PAD_TOP = 60, POPUP_PAD_BOTTOM = 84, POPUP_WIDEST = 620;
  const OVER_CONTROLS = { autoPanPaddingTopLeft: [24, 10], autoPanPaddingBottomRight: [64, 42] };
  // One popup behaviour for every map layer: same surface, width, and auto-pan
  // clearance from the map's overlays (Layers, controls and the strike strip).
  function popupOptions(extra = {}) {
    return { className: 'hazard-popup flood-map-popup', maxWidth: 380, minWidth: 280, autoPan: true, autoPanPaddingTopLeft: [24, POPUP_PAD_TOP], autoPanPaddingBottomRight: [64, POPUP_PAD_BOTTOM], overControls: true, ...extra };
  }
  // The space for a popup's text: the map less the auto-pan paddings, with 24px
  // of its height for the popup's tip and borders.
  function popupRoom(map, { autoPanPaddingTopLeft: [left, top], autoPanPaddingBottomRight: [right, bottom] }) {
    return { width: Math.max(246, Math.floor(map.x - left - right)), height: Math.max(160, Math.floor(map.y - top - bottom - 24)) };
  }
  /** The narrowest width at which the text needs no scrolling, or the widest allowed if none is enough. */
  function popupWidth(start, widest, room, heightAt) {
    let width = start;
    while (width < widest && heightAt(width) > room) width = Math.min(widest, width + 20);
    return width;
  }
  /**
   * Every popup on every map takes the size of its text. It grows as tall as the clear part of the map, then wider, then
   * closes up its spacing, then takes the place of the bars over the map until it closes. Text that is only just too long
   * is drawn a little smaller. It scrolls only when all of that is not enough. `fixedWidth` keeps a width the viewer chose; `overControls` says that this map has such bars.
   */
  function sizePopups(L) {
    if (!L?.Popup || L.Popup.prototype.fit) return;
    const layout = L.Popup.prototype._updateLayout;
    L.Popup.include({
      _updateLayout() {
        const node = this._contentNode, scrolled = node.scrollTop;
        node.style.maxHeight = 'none'; node.classList.remove('popup-tight', 'popup-snug');
        layout.call(this);
        const clear = this._clearPadding ||= { autoPanPaddingTopLeft: this.options.autoPanPaddingTopLeft, autoPanPaddingBottomRight: this.options.autoPanPaddingBottomRight };
        let room = popupRoom(this._map.getSize(), Object.assign(this.options, clear));
        const start = Math.min(node.offsetWidth, room.width), widest = this.options.fixedWidth ? start : Math.max(start, Math.min(POPUP_WIDEST, room.width));
        const heightAt = (width) => { node.style.width = `${width}px`; return node.scrollHeight; };
        const overflows = () => heightAt(popupWidth(start, widest, room.height, heightAt)) > room.height;
        let scrolls = overflows();
        if (scrolls) { node.classList.add('popup-tight'); scrolls = overflows(); }
        const over = scrolls && Boolean(this.options.overControls);
        if (over) { room = popupRoom(this._map.getSize(), Object.assign(this.options, OVER_CONTROLS)); scrolls = overflows(); }
        if (scrolls) { node.classList.add('popup-snug'); scrolls = overflows(); if (scrolls) { node.classList.remove('popup-snug'); overflows(); } }
        this._map.getContainer().classList.toggle('popup-over-controls', over);
        node.style.maxHeight = `${room.height}px`;
        node.scrollTop = scrolled;
        // Text that does scroll can be reached and moved with the keyboard.
        if (scrolls) { node.tabIndex = 0; node.setAttribute('role', 'region'); node.setAttribute('aria-label', 'Details'); }
        else for (const name of ['tabindex', 'role', 'aria-label']) node.removeAttribute(name);
        this._containerWidth = this._container.offsetWidth;
        this.watchContent?.();
      },
      /** Sizes an open popup again and moves it into view, without replacing its content as update() would. */
      fit() { if (this._map && this.isOpen()) { this._updateLayout(); this._updatePosition(); this._adjustPan(); } },
    });
    L.Map.addInitHook(function () {
      let open = null, watcher = null;
      this.on('popupopen', ({ popup }) => {
        watcher?.disconnect(); open = popup; watcher = null;
        if (!globalThis.ResizeObserver) return;
        // Text can still arrive, unfold or be replaced after the popup has opened.
        let content = null, height = 0;
        watcher = new ResizeObserver(() => { if (content?.isConnected && content.offsetHeight !== height) { popup.fit(); height = content.offsetHeight; } });
        popup.watchContent = () => {
          const current = popup.getElement?.()?.querySelector('.leaflet-popup-content > *') || null;
          if (current === content) return;
          watcher.disconnect(); content = current;
          if (content) { height = content.offsetHeight; watcher.observe(content); }
        };
        popup.watchContent();
      });
      this.on('popupclose', ({ popup }) => { if (popup === open) { watcher?.disconnect(); popup.watchContent = open = watcher = null; this.getContainer().classList.remove('popup-over-controls'); } });
      this.on('resize', () => open?.fit());
    });
  }
  /** Draws a dialog or panel a little smaller when that saves it from scrolling by a few pixels. Longer content scrolls at full size. */
  function fitPanel(panel) {
    const overflows = () => [panel, ...panel.children].some((node) => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight);
    panel.classList.remove('panel-snug');
    if (!overflows()) return;
    panel.classList.add('panel-snug');
    if (overflows()) panel.classList.remove('panel-snug');
  }
  /** Fits each panel when it opens, when its content changes and when the window is resized. */
  function fitPanels(panels) {
    if (!globalThis.ResizeObserver) return;
    const visible = (panel) => panel.getClientRects().length > 0;
    const watcher = new ResizeObserver((entries) => { for (const panel of new Set(entries.map((entry) => entry.target.closest('.dialog-card, .layers-panel')))) if (panel && visible(panel)) fitPanel(panel); });
    for (const panel of panels) for (const node of [panel, ...panel.children]) watcher.observe(node);
    globalThis.addEventListener('resize', () => { for (const panel of panels) if (visible(panel)) fitPanel(panel); });
  }
  // Lowest zoom at which the Web Mercator world (256px tall at zoom 0) is at
  // least as tall as the map, so no empty band shows beyond the poles.
  function worldMinZoom(mapHeight) {
    return Math.max(2, Math.log2(Math.max(1, mapHeight) / 256));
  }
  // Leaflet does not auto-pan a popup while the map is still moving, so finish
  // the move first (instantly), then open the popup so it can pan into view.
  function showOnMap(map, move, layer) {
    move({ animate: false });
    layer.openPopup?.();
  }
  // Every hazard card has its actions in one place, directly under the heading:
  // Show on map (only when the event has a location) and the official link.
  function cardActions(card, { onShowMap = null, link = null } = {}) {
    const row = text(card, 'div', '', 'card-actions');
    if (onShowMap) { const button = text(row, 'button', 'Show on map', 'mini-button card-map-button'); button.type = 'button'; button.addEventListener('click', onShowMap); }
    if (link?.url) { const a = text(row, 'a', `${link.label} ↗`, 'card-source-link'); a.href = link.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    return row;
  }
  function scrollTo(node) { node?.scrollIntoView?.({block:'nearest',behavior:'auto'}); }
  function reducedMotion() { return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches); }
  function flyOptions(duration = 1) { return {duration: reducedMotion()?0:duration,animate:!reducedMotion()}; }
  function collection(dialog,list,archive,historyButton) {
    if (!dialog?.querySelector || !historyButton) return {filter:()=>'',limit:()=>100,reset(){}};
    const header=dialog.querySelector('header') || dialog.querySelector('.dialog-card');
    const tools=text(header,'div','', 'collection-tools');
    const current=text(tools,'button','Current','mini-button');current.type='button';current.setAttribute('aria-pressed','true');
    historyButton.textContent='Saved history';
    historyButton.setAttribute('aria-pressed','false');
    tools.append(historyButton);
    const label=text(tools,'label','Filter');const search=document.createElement('input');search.type='search';search.placeholder='Place, title, source or status';label.append(search);
    const more=text(tools,'button','Show 100 more','mini-button');more.type='button';more.hidden=true;let limit=100;
    // Storage notes describe saved history, so they appear only in that view.
    const notes=dialog.querySelector('.history-notes');
    const summary=text(header,'p','', 'collection-summary');summary.setAttribute('role','status');
    const change=()=>{ if (!archive.hidden) archive.renderArchive?.(); dialog.dispatchEvent?.(new Event('collectionchange')); };
    const reset=()=>{ list.hidden=false;archive.hidden=true;if(notes)notes.hidden=true;current.setAttribute('aria-pressed','true');historyButton.setAttribute('aria-pressed','false'); };
    reset();
    current.addEventListener('click',()=>{reset();change();});
    historyButton.addEventListener('click',()=>{list.hidden=true;archive.hidden=false;if(notes)notes.hidden=false;current.setAttribute('aria-pressed','false');historyButton.setAttribute('aria-pressed','true');archive.tabIndex=0;archive.focus?.();});
    search.addEventListener('input',()=>{limit=100;change();});more.addEventListener('click',()=>{limit+=100;change();});
    dialog.addEventListener('close',()=>{reset();archive.renderArchive=null;});
    return {filter:()=>search.value.trim().toLowerCase(),limit:()=>limit,reset,isHistory:()=>!archive.hidden,// Before the first answer nobody knows whether there are any; the status line says why.
      summary(count,total,state=null){summary.textContent=state&&state.health?.lastSuccessfulFetch==null&&total===0?'':total===0?'No records in this view.':`${Math.min(count,limit)} shown of ${count}${count!==total?` matching (${total} total)`:''}.${count===0?' Clear the filter to see all records.':''}`;more.hidden=count<=limit;}};
  }
  function archiveView(archive,rows,build,collection) {
    archive.replaceChildren(); text(archive,'h3','Saved on this device');
    const count=text(archive,'p',''); const body=text(archive,'div','');
    archive.renderArchive=()=> {
      const selected=rows.filter(row=>matches(row.event,collection.filter()));const bounded=selected.slice(0,collection.limit());
      count.textContent=`${selected.length} saved versions match; showing ${bounded.length}. Saved by this device while views were open; these are not current alerts.${selected.length?'':' Nothing saved yet.'}`;
      collection.summary?.(selected.length,rows.length);
      keyed(body,bounded.map(row=>({id:row.event.id+':'+row.sequence,event:row.event})),(parent,row)=>build(parent,row.event,true));
    };archive.renderArchive();
  }
  function matches(r, query) { return !query || JSON.stringify([r.sourceAuthority,r.domainPayload.title,r.domainPayload.headline,r.domainPayload.place,r.domainPayload.classification,r.domainPayload.status,r.domainPayload.centre,r.domainPayload.county,r.domainPayload.riverOrSea,r.domainPayload.badge,r.kind,r.domainPayload.classificationLabel,r.domainPayload.affectedAreas,r.domainPayload.areas,r.domainPayload.weatherTypes,r.domainPayload.details]).toLowerCase().includes(query); }
  globalThis.StormtraceUI={date,time,fixedUkDate,setTimeZone,timeZone,depth,text,keyed,healthMessage,sourceStatus,popupHealth,refreshPopupHealth,scrollTo,cardActions,validity,validityStatus,ukPeriod,popupOptions,popupRoom,popupWidth,sizePopups,fitPanel,fitPanels,worldMinZoom,showOnMap,vectorMapAvailable,reducedMotion,flyOptions,collection,archiveView,matches};
})();
