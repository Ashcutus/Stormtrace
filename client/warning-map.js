(() => {
  'use strict';
  const C=globalThis.StormtraceCore,UI=globalThis.StormtraceUI;
  const ID='metoffice-warnings-esri', colours={RED:'#CC0033',AMBER:'#FF9900',YELLOW:'#FFE923'};
  function valid(result) {
    return C.keepReadable(globalThis.StormtracePublicHazards.validBatch(ID,result),r=>{if(!colours[r.domainPayload.badge]||!['Polygon','MultiPolygon'].includes(r.geometry?.type)||![r.observedAt,r.validFrom,r.validTo].every(Number.isFinite)||typeof r.domainPayload.whatToExpect!=='string')throw new C.ProviderError('malformed',ID,'local_response');},ID);
  }
  // Warning summaries and map areas come from separate Met Office services with no shared ID, so a
  // warning is matched to its area by severity, weather type and the places each lists.
  const placeKey=value=>String(value||'').trim().toLowerCase();
  // Compare [regions matched, places shared, -places differing, -start time gap] in order.
  const outranks=(a,b)=>{const i=a.findIndex((v,n)=>v!==b[n]);return i>=0&&a[i]>b[i];};
  function matchArea(query,records) {
    const types=new Set((query.types||[]).map(placeKey));let best=null;
    for(const r of records){
      const p=r.domainPayload;if(p.badge!==query.level||(types.size&&!types.has(placeKey(p.title))))continue;
      const regions=new Map((p.affectedAreas||[]).map(a=>[placeKey(a.regionName),new Set(a.subRegions.map(placeKey))]));
      let regionsMatched=0,shared=0,differing=0,wholeRegion=false;
      for(const area of query.areas||[]){
        const wanted=new Set(area.subRegions.map(placeKey));
        // The services name some regions differently: "Dumfries, Galloway, Lothian & Borders" is "SW Scotland, Lothian Borders"
        // on the map. A place belongs to one region only, so a shared place identifies the region as well as its name does.
        const places=regions.get(placeKey(area.regionName))||[...regions.values()].find(known=>[...wanted].some(place=>known.has(place)));
        if(!places)continue;regionsMatched++;
        if(!wanted.size||!places.size)wholeRegion=true;
        for(const place of wanted)if(places.has(place))shared++;else differing++;
        for(const place of places)if(!wanted.has(place))differing++;
      }
      // Same region but not one place in common is another warning, not this one.
      if(!regionsMatched||(!shared&&!wholeRegion))continue;
      const timing=Number.isFinite(query.validFrom)?Math.abs(r.validFrom-query.validFrom):0;
      const score=[regionsMatched,shared,-differing,-timing];
      if(!best||outranks(score,best.score))best={record:r,score};
    }
    return best?.record||null;
  }
  // Unwrap US rings for display so a segment across the date line stays short.
  // The normalized coordinates remain available for matching the saved location.
  function displayGeometry(geometry, group) {
    if (group !== 'us') return geometry;
    const wrap = (lon, around) => around + ((lon - around + 540) % 360 - 180);
    const polygon = rings => {
      const reference = wrap(rings[0][0][0], -110);
      return rings.map(ring => {
        let previous = reference;
        return ring.map(([lon, lat]) => [previous = wrap(lon, previous), lat]);
      });
    };
    return { ...geometry, coordinates: geometry.type === 'Polygon' ? polygon(geometry.coordinates) : geometry.coordinates.map(polygon) };
  }
  let api=null;
  function mount({demo=false}={}) {
    const $=id=>document.getElementById(id),dialog=$('warningMapDialog');if(!dialog)return;
    const panel=dialog.querySelector?.('.dialog-card');
    if(panel) UI.fitPanels([panel]);
    let map=null,base=null,layer=null,timer=null,signature='',updates=[],highlighted=null,pinned=null,pending=null;const levels=new Set(Object.keys(colours));const features=new Map();
    const W=globalThis.StormtraceWarnings;
    let region=C.WARNING_REGIONS[0], canvas=null, worldPopupLayer=null, worldHealth=null, mapRecords=new Map();
    const hiddenLevels=new Set(),select=$('warningMapRegion');
    const source=C.getSource(ID),ctrl=new W.WarningController({id:ID,endpoint:'/api/hazards?source='+ID,interval:source.expectedUpdateInterval,validate:valid,onChange:render});
    let active=ctrl;
    $('warningMapAttribution').textContent=source.attribution;
    W.regionSelector(select,next=>{pending=null;setRegion(next);render();poll();schedule();});
    W.worldObservers.add(id=>{if(region.id===id)render();});
    // A popup takes the size of its text unless the viewer chooses a width, which is remembered. Content scrolls in one
    // place: the popup itself, with collapsible sections rather than a scroll box inside it.
    const SIZES={auto:{label:'Auto',name:'Automatic',width:440},small:{label:'S',name:'Small',width:320},medium:{label:'M',name:'Medium',width:440},large:{label:'L',name:'Large',width:620}},SIZE_KEY='stormtrace:warning-popup-size',sizeButtons=new Set();
    const storage=()=>globalThis.StormtracePlatform?.settingsStorage;
    let popupSize=(()=>{try{const v=storage()?.getItem(SIZE_KEY);return Object.hasOwn(SIZES,v)?v:'auto';}catch{return 'auto';}})();
    function sizeOptions(){const width=SIZES[popupSize].width;return {minWidth:width,maxWidth:width,fixedWidth:popupSize!=='auto'};}
    function applySize(popup){if(!popup)return;Object.assign(popup.options,sizeOptions());popup.fit?.();}
    function setPopupSize(size){
      if(!Object.hasOwn(SIZES,size))return;popupSize=size;try{storage()?.setItem(SIZE_KEY,size);}catch{/* the choice still applies this session */}
      for(const button of sizeButtons)button.setAttribute('aria-pressed',String(button.dataset.popupSize===size));
      for(const [,geo] of features)applySize(geo.getPopup?.());
      applySize(worldPopupLayer);
    }
    function section(parent,title,value,open){
      const d=document.createElement('details');d.className='warning-popup-section';d.open=open;parent.append(d);
      UI.text(d,'summary',title);for(const part of String(value||'').split(/\n\s*\n/).map(s=>s.trim()).filter(Boolean))UI.text(d,'p',part);return d;
    }
    function popupSizes(head) {
      const sizes=UI.text(head,'div','','warning-popup-size');sizes.setAttribute('role','group');sizes.setAttribute('aria-label','Popup size');
      for(const [key,size] of Object.entries(SIZES)){const b=UI.text(sizes,'button',size.label,'');b.type='button';b.dataset.popupSize=key;b.title=size.name+' popup';b.setAttribute('aria-label',size.name+' popup');b.setAttribute('aria-pressed',String(key===popupSize));b.addEventListener('click',()=>setPopupSize(key));sizeButtons.add(b);}
    }
    function popup(r) {
      const p=r.domainPayload,n=document.createElement('section');n.className='flood-map-card warning-area-card';n.style.borderTopColor=colours[p.badge];
      const head=UI.text(n,'div','','warning-popup-head');
      const badge=UI.text(head,'span',p.badge+' · '+p.title,'flood-map-badge');badge.style.background=colours[p.badge];badge.style.color=p.badge==='RED'?'#fff':'#000';
      popupSizes(head);
      // NSWWS presentation requires UK-local times regardless of the viewer's time preference.
      UI.text(n,'h3',p.headline,'flood-map-title');UI.validity(n,r.validFrom,r.validTo,ctrl.now()).style.setProperty('--warning-colour',colours[p.badge]);UI.text(n,'p',`Issued ${UI.fixedUkDate(r.observedAt)}`,'flood-map-time');
      if(p.whatToExpect)section(n,'What to expect',p.whatToExpect,true);
      const more=section(n,'Further details',p.body,false);for(const d of p.details)UI.text(more,'p',d);
      UI.text(n,'p',`Met Office Weather Warnings · © Crown copyright ${new Date(r.observedAt).getUTCFullYear()}, Met Office`,'flood-map-attribution');updates.push(UI.popupHealth(n,ctrl.state.health,ctrl.state.cached,UI.fixedUkDate));
      const link=UI.text(n,'a','Read current Met Office warnings ↗','flood-map-link');link.href=p.url;link.target='_blank';link.rel='noopener noreferrer';
      const close=UI.text(n,'button','Close','mini-button');close.type='button';close.addEventListener('click',()=>map.closePopup());return n;
    }
    // Emphasise one area and its list entry; official colours stay unchanged, only weight and opacity vary.
    // Hovering previews an area; a focused area stays emphasised until its details close.
    function highlight(hover) {
      highlighted=hover;const id=hover??pinned;
      for(const [key,geo] of features)geo.setStyle(id==null?{weight:2,opacity:1,fillOpacity:.4}:key===id?{weight:5,opacity:1,fillOpacity:.7}:{weight:1,opacity:.45,fillOpacity:.12});
      features.get(id)?.bringToFront();
      for(const [key,geo] of features){const label=geo.getTooltip?.()?.getElement?.();if(label){label.style.setProperty('--warning-colour',geo.options?.style?.color);label.classList.toggle('active',key===id);label.classList.toggle('dimmed',id!=null&&key!==id);}}
      for(const button of $('warningMapList').querySelectorAll('[data-warning-id]'))button.classList.toggle('active',button.dataset.warningId===id);
      declutter();
    }
    // Centre labels collide where areas overlap: place the emphasised label, then the most
    // severe, and hide any label that would cover one already placed. Areas stay selectable.
    function declutter() {
      const id=highlighted??pinned,order=[...features].reverse().sort(([a],[b])=>(b===id)-(a===id)),placed=[];
      for(const [,geo] of order){const label=geo.getTooltip?.()?.getElement?.(),r=label?.getBoundingClientRect?.();if(!r)continue;
        let fits=true;
        if(region.id!==ID&&map.latLngToContainerPoint){const bounds=geo.getBounds(),a=map.latLngToContainerPoint(bounds.getNorthWest()),b=map.latLngToContainerPoint(bounds.getSouthEast()),size=map.getSize();fits=r.width<=Math.abs(b.x-a.x)&&r.height<=Math.abs(b.y-a.y)&&r.width<=size.x&&r.height<=size.y;}
        const hit=!fits||placed.some(p=>r.left<p.right&&r.right>p.left&&r.top<p.bottom&&r.bottom>p.top);label.classList.toggle('collided',hit);if(!hit)placed.push(r);}
    }
    function worldPopup(r) {
      const p = r.domainPayload, source = C.getSource(region.id);
      const n = document.createElement('section');
      n.className = 'flood-map-card warning-area-card world-warning-card';
      n.style.borderTopColor = W.worldColour(source, p.badge);
      const head = UI.text(n, 'div', '', 'warning-popup-head');
      const badge = UI.text(head, 'span', p.badge, 'flood-map-badge');
      badge.style.background = W.worldColour(source, p.badge);
      badge.style.color = '#000';
      popupSizes(head);
      UI.text(n, 'h3', p.event, 'flood-map-title');
      W.sourceLink(n, 'Read the official warning', p.url, 'flood-map-link');
      UI.text(n, 'p', source.attribution, 'flood-map-attribution');
      if (source.delayNotice) W.sourceLink(n, 'MeteoAlarm website', source.homepage, 'flood-map-link');
      W.worldTimes(n, r, active.now()).style.setProperty('--warning-colour', W.worldColour(source, p.badge));
      UI.text(n, 'p', p.area, 'warning-text');
      if (p.headline !== p.event) UI.text(n, 'p', p.headline, 'warning-text');
      if (p.authority !== source.authority) UI.text(n, 'p', p.authority, 'flood-map-attribution');
      if (p.geometryNote) UI.text(n, 'p', p.geometryNote, 'world-warning-note');
      W.delayNotice(n, source);
      W.worldDetails(n, p);
      worldHealth = UI.popupHealth(n, active.state.health, active.state.cached);
      return n;
    }

    function openWorldPopup(r, geo, point) {
      map.closePopup();
      sizeButtons.clear();
      pinned = r.id;
      highlight(null);
      worldPopupLayer = globalThis.L.popup(UI.popupOptions({
        className: 'hazard-popup flood-map-popup warning-area-popup world-warning-popup', overControls: false,
        autoPanPaddingTopLeft: [56,12], autoPanPaddingBottomRight: [16,24], ...sizeOptions()
      })).setLatLng(point || geo.getBounds().getCenter()).setContent(worldPopup(r)).openOn(map);
      worldPopupLayer.getElement()?.querySelector('.leaflet-popup-close-button')?.focus({ preventScroll: true });
    }

    function renderWorld() {
      const source = C.getSource(region.id), s = active.state;
      $('warningMapRefresh').disabled = demo || s.loading;
      const current = demo ? [] : W.worldRecords(s.records, '', active.now());
      const mapped = current.filter(r => r.geometry);
      const counts = new Map();
      for (const r of mapped) counts.set(r.domainPayload.badge, (counts.get(r.domainPayload.badge) || 0) + 1);
      const target = pending?.id && !s.loading ? mapped.find(r => r.id === pending.id) : null;
      if (target) hiddenLevels.delete(target.domainPayload.badge);
      const records = mapped.filter(r => !hiddenLevels.has(r.domainPayload.badge));
      const controls = $('warningMapWorldLevels');
      if (controls) UI.keyed(controls, [...counts].map(([id, count]) => ({ id, count })), (parent, entry) => {
        const button = UI.text(parent, 'button', entry.id + ' ' + entry.count, 'severity-chip');
        button.type = 'button';
        button.style.setProperty('--level', W.worldColour(source, entry.id));
        button.setAttribute('aria-pressed', String(!hiddenLevels.has(entry.id)));
        button.addEventListener('click', () => {
          if (hiddenLevels.has(entry.id)) hiddenLevels.delete(entry.id);
          else hiddenLevels.add(entry.id);
          button.setAttribute('aria-pressed', String(!hiddenLevels.has(entry.id)));
          render();
        });
      }, region.id);
      const noArea = current.length - mapped.length;
      $('warningMapStatus').textContent = demo ? 'Live warning areas are disabled in demo mode.' :
        UI.healthMessage(s, active.now(), 'warnings with areas', mapped.length) +
        (records.length !== mapped.length ? ' ' + records.length + ' shown.' : '') +
        (noArea ? ' ' + noArea + ' warnings have no map area. See the warnings list.' : '');
      worldHealth?.(s.health, s.cached);
      const next = region.id + C.canonical(records.map(r => ({ id: r.id, p: r.domainPayload, time: [r.observedAt, r.validFrom, r.validTo], geometry: r.geometry })));
      if (!map) return;
      if (signature !== next) {
        signature = next;
        map.closePopup();
        layer.clearLayers();
        features.clear();
        sizeButtons.clear();
        const areaCount = records.reduce((n, r) => n + (r.geometry.type === 'MultiPolygon' ? r.geometry.coordinates.length : 1), 0);
        const renderer = areaCount > 150 ? (canvas ||= globalThis.L.canvas({ padding: 0.25 })) : undefined;
        for (const r of [...records].reverse()) {
          const p = r.domainPayload, colour = W.worldColour(source, p.badge);
          const geo = globalThis.L.geoJSON(displayGeometry(r.geometry, region.group), { renderer, style: { color: colour, fillColor: colour, fillOpacity: .4, weight: 2 } });
          if (!renderer) {
            const label = document.createElement('span');
            label.textContent = p.badge + ' · ' + p.event;
            geo.bindTooltip(label, { permanent: true, direction: 'center', className: 'warning-area-label' });
          }
          geo.on('click', e => openWorldPopup(r, geo, e.latlng))
            .on('mouseover', () => highlight(r.id)).on('mouseout', () => highlight(null));
          layer.addLayer(geo);
          features.set(r.id, geo);
        }
        mapRecords = new Map(records.map(r => [r.id, r]));
        UI.keyed($('warningMapList'), records, (parent, r) => {
          const p = r.domainPayload, colour = W.worldColour(source, p.badge);
          const b = UI.text(parent, 'button', '', 'mini-button warning-area-button');
          b.type = 'button';
          b.dataset.warningId = r.id;
          b.style.setProperty('--warning-colour', colour);
          const badge = UI.text(b, 'span', p.badge + ' · ' + p.event, 'warning-area-badge');
          badge.style.background = colour;
          badge.style.color = '#000';
          UI.text(b, 'span', p.area);
          if (source.delayNotice) UI.text(b, 'span', 'Issued ' + UI.date(r.observedAt));
          b.addEventListener('click', () => focusArea(r.id));
          for (const name of ['mouseenter','focus']) b.addEventListener(name, () => highlight(r.id));
          for (const name of ['mouseleave','blur']) b.addEventListener(name, () => { if (highlighted === r.id) highlight(null); });
        }, region.id + UI.timeZone());
        highlight(null);
      }
      if (target) { pending = null; focusArea(target.id); }
      else if (pending && !s.loading && (s.health.lastSuccessfulFetch != null || s.health.lastError)) {
        pending = null;
        $('warningMapStatus').textContent += ' The selected warning has no area on this map.';
      }
    }

    function setRegion(next) {
      const changed = region.id !== next.id;
      if (changed) {
        region = next;
        active = region.id === ID ? ctrl : W.worldController(region.id);
        signature = '';
        highlighted = pinned = null;
        hiddenLevels.clear();
        map?.closePopup();
      }
      if (select) select.value = region.id;
      const uk = region.id === ID;
      const sourceLinks = $('warningMapSourceLinks');
      if (sourceLinks && sourceLinks.dataset.source !== region.id) {
        if (uk) {
          sourceLinks.replaceChildren();
          W.sourceLink(sourceLinks, 'Met Office warnings ↗', source.homepage);
          UI.text(sourceLinks, 'span', ' · ');
          W.sourceLink(sourceLinks, 'Source licence', source.licence.termsUrl);
        } else {
          W.worldSource(sourceLinks, C.getSource(region.id));
        }
        sourceLinks.dataset.source = region.id;
      }
      const ukLevels = $('warningMapUkLevels'), worldLevels = $('warningMapWorldLevels'), note = $('warningMapWorldNote');
      if (ukLevels) ukLevels.hidden = !uk;
      if (worldLevels) worldLevels.hidden = uk;
      for (const item of dialog.querySelectorAll('[data-warning-map-uk]')) item.hidden = !uk;
      if (note) {
        note.hidden = uk;
        const metadata = C.getSource(region.id);
        note.textContent = uk ? '' : [metadata.summary, region.group === 'us' ? 'Stormtrace sets the colours for US warning levels.' : '',
          metadata.delayNotice || 'Updates can take time to reach Stormtrace. Check the official source for current advice.'].filter(Boolean).join(' ');
      }
      $('warningMapAttribution').textContent = C.getSource(region.id).attribution;
      $('warningAreaMap').setAttribute('aria-label', region.name + ' weather warning areas');
      if (map && changed) fitRegion();
    }

    function fitRegion() {
      if (region.id === ID) { map.fitBounds([[49.5,-11],[61.5,2.5]]); return; }
      // Use the main US viewport so outlying territories do not shrink the mainland.
      const boxes = region.group === 'us' ? [[-126,23,-65.5,50]] : region.bounds;
      map.fitBounds(boxes.flatMap(([west,south,east,north]) => [[south,west],[north,east]]), { animate: false, padding: [8,8] });
    }

    function render() {
      if(!dialog.open)return;
      if(region.id!==ID){renderWorld();return;}
      const s=ctrl.state;$('warningMapRefresh').disabled=demo||s.loading;
      $('warningMapStatus').textContent=demo?'Live warning areas are disabled in demo mode.':UI.healthMessage(s,ctrl.now(),s.records?.length===1?'warning area':'warning areas')+' Areas come from the Met Office public map service (beta); check the Met Office for current guidance.';
      for(const update of updates)update(s.health,s.cached);
      const current=s.records.filter(r=>r.validTo>ctrl.now()).sort((a,b)=>({RED:2,AMBER:1,YELLOW:0}[a.domainPayload.badge])-({RED:2,AMBER:1,YELLOW:0}[b.domainPayload.badge]));
      // A warning opened from the list must be visible even if its level was hidden.
      const target=pending&&!s.loading&&s.configured!=null?matchArea(pending,current):null;
      if(target)levels.add(target.domainPayload.badge);
      const records=current.filter(r=>levels.has(r.domainPayload.badge));
      for(const chip of dialog.querySelectorAll('.severity-chip')){const level=chip.dataset.level;if(!level)continue;const count=current.filter(r=>r.domainPayload.badge===level).length;chip.textContent=`${level[0]+level.slice(1).toLowerCase()} ${count}`;chip.setAttribute('aria-pressed',String(levels.has(level)));}
      if(!demo)$('warningMapStatus').textContent+=records.length===current.length?` ${current.length} current or future area${current.length===1?'':'s'} shown.`:` ${records.length} of ${current.length} current or future areas shown; other severity levels are hidden.`;
      const years=[...new Set(records.map(r=>new Date(r.observedAt).getUTCFullYear()))];$('warningMapAttribution').textContent=source.attribution+(years.length?` · © Crown copyright ${years.join(', ')}, Met Office`:'');
      const next=[...levels].join()+C.canonical(records.map(r=>({id:r.id,geometry:r.geometry,p:r.domainPayload,start:r.validFrom,end:r.validTo})));
      if(!map)return;
      if(next===signature){focusPending(target,s);return;}
      signature=next;updates=[];features.clear();layer.clearLayers();sizeButtons.clear();
      for(const r of records){const p=r.domainPayload,geo=globalThis.L.geoJSON(r.geometry,{style:{color:colours[p.badge],fillColor:colours[p.badge],fillOpacity:.4,weight:2}});const label=document.createElement('span');label.textContent=p.badge+' · '+p.title;geo.bindTooltip(label,{permanent:true,direction:'center',className:'warning-area-label'});geo.bindPopup(popup(r),UI.popupOptions({className:'hazard-popup flood-map-popup warning-area-popup',autoPanPaddingTopLeft:[56,12],autoPanPaddingBottomRight:[16,24],overControls:false,...sizeOptions()}));geo.on('mouseover',()=>highlight(r.id)).on('mouseout',()=>highlight(null)).on('popupclose',()=>{if(pinned===r.id){pinned=null;highlight(null);}});layer.addLayer(geo);features.set(r.id,geo);}
      UI.keyed($('warningMapList'),records,(parent,r)=>{
        const p=r.domainPayload,button=UI.text(parent,'button','','mini-button warning-area-button');button.type='button';button.dataset.warningId=r.id;button.style.setProperty('--warning-colour',colours[p.badge]);
        const badge=UI.text(button,'span',p.badge+' · '+p.title,'warning-area-badge');badge.style.background=colours[p.badge];badge.style.color=p.badge==='RED'?'#fff':'#000';
        UI.text(button,'span',p.details.join(' · '));
        button.addEventListener('click',()=>focusArea(r.id));
        for(const name of ['mouseenter','focus'])button.addEventListener(name,()=>highlight(r.id));
        for(const name of ['mouseleave','blur'])button.addEventListener(name,()=>{if(highlighted===r.id)highlight(null);});
      });
      highlight(null);
      focusPending(target,s);
    }
    function focusArea(id) {
      const geo=features.get(id);if(!geo)return;
      map.fitBounds(geo.getBounds(),{padding:[25,25],maxZoom:7,animate:false});pinned=id;highlight(null);
      if(region.id===ID)geo.openPopup();else openWorldPopup(mapRecords.get(id),geo);
      [...$('warningMapList').querySelectorAll('[data-warning-id]')].find(b=>b.dataset.warningId===id)?.scrollIntoView?.({block:'nearest'});
    }
    // Resolve a warning opened from the list once this service has answered.
    function focusPending(target,s) {
      if(!pending||s.loading||s.configured==null)return;
      pending=null;
      if(target)focusArea(target.id);
      else $('warningMapStatus').textContent+=' The warning you selected has no matching area on this map service yet; it can lag behind the Met Office website.';
    }
    async function poll(force=false) {
      if(!demo&&dialog.open&&!document.hidden&&(region.id===ID||force||active.now()>=active.state.retryAt)) await active.refresh();
    }
    function schedule() {
      clearInterval(timer);
      if (!demo && dialog.open) timer=setInterval(poll,region.id===ID?60000:15000);
    }
    function open(query=null) {
      pending=query;
      $('warningsDialog').close();if(!dialog.open)dialog.showModal();
      setRegion(C.WARNING_REGIONS.find(r=>r.id===query?.region)||W.regionFor());
      if(demo){render();return;}
      if(!map){
        UI.sizePopups(globalThis.L);
        map=globalThis.L.map('warningAreaMap',{zoomControl:true,attributionControl:true}).setView([55,-4],5);map.attributionControl.setPrefix(false);
        // Match the main map's English-labelled basemap; fall back to raster tiles without WebGL.
        try {
          if(!UI.vectorMapAvailable())throw new Error('vector map unavailable');
          const style='/client/map-style.json',gl=globalThis.L.maplibreGL({style,attributionControl:false}).addTo(map).getMaplibreMap?.();
          map.attributionControl.addAttribution('<a href="https://openfreemap.org/" target="_blank" rel="noreferrer">OpenFreeMap</a> · © OpenMapTiles · © OpenStreetMap contributors');
          base=globalThis.StormtraceBaseMap.keepLoaded({again:()=>gl.setStyle(style,{diff:false})});
          gl?.on?.('sourcedata',event=>{if(event.sourceId==='openmaptiles'&&event.tile)base.loaded();});
          gl?.on?.('error',event=>{const {message=event?.message,status}=event?.error||{};if(!/webgl|context/i.test(String(message||''))&&!(status>=400&&status<500))base.failed();});
        } catch {
          const tiles=globalThis.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:18,attribution:'© OpenStreetMap contributors'});
          base=globalThis.StormtraceBaseMap.keepLoaded({again:()=>tiles.redraw()});
          tiles.on('tileload',()=>base.loaded()).on('tileerror',()=>base.failed()).addTo(map);
        }
        layer=globalThis.L.layerGroup().addTo(map);
        map.on('zoomend',declutter).on('moveend',declutter).on('popupclose',({popup})=>{
          if(popup!==worldPopupLayer)return;
          worldPopupLayer=null;worldHealth=null;sizeButtons.clear();pinned=null;highlight(null);
        });
        fitRegion();
      }
      map.invalidateSize();render();poll();schedule();
    }
    globalThis.addEventListener?.('online',()=>base?.refresh());
    $('warningMapButton').addEventListener('click',()=>open());
    $('warningMapRefresh').addEventListener('click',()=>poll(true));
    for(const chip of dialog.querySelectorAll('.severity-chip'))chip.addEventListener('click',()=>{const level=chip.dataset.level;if(levels.has(level))levels.delete(level);else levels.add(level);render();});
    $('warningMapBack')?.addEventListener('click',()=>{dialog.close();$('warningsButton').click();});
    dialog.addEventListener('close',()=>{clearInterval(timer);timer=null;if(region.id!==ID)map?.closePopup();});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden&&dialog.open)poll();});
    api={controller:ctrl,show:open};
    return api;
  }
  // Open the map focused on a warning: {level, types, areas:[{regionName, subRegions}], validFrom?}.
  function show(query){api?.show(query);}
  globalThis.StormtraceWarningMap={mount,valid,show,matchArea,displayGeometry};
})();
