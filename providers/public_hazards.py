"""Bounded anonymous hazard retrieval and shared Node/Python normalization.

Metadata is read from the JSON blocks in registry.js, its canonical source.
No third-party/scientific packages are required.
"""
from concurrent.futures import ThreadPoolExecutor
import csv
import datetime as dt
import fcntl
import gzip
import hashlib
import io
import email.utils
import json
import math
import os
from pathlib import Path
import re
import subprocess
import tempfile
import sys
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlparse
from urllib.request import Request, build_opener
import xml.etree.ElementTree as ET
import zlib
from providers.entries import left_out, read_each
from providers.metoffice_warnings import NoRedirect

from providers.source_registry import SOURCES
URLS = {
    'metoffice-warnings-esri': ['https://services.arcgis.com/Lq3V5RFuTBC9I7kv/arcgis/rest/services/Met_Office_National_Severe_Weather_Warning_Service_Live/FeatureServer/0/query?where=1%3D1&outFields=%2A&outSR=4326&f=geojson'],
    'metoffice-warnings-rss': ['https://www.metoffice.gov.uk/public/data/PWSCache/WarningsRSS/Region/UK'],
    'nhc': ['https://www.nhc.noaa.gov/CurrentStorms.json'],
    # Elevated notices, then USGS's own volcano list for summit locations (joined by vnum).
    'usgs-volcano': ['https://volcanoes.usgs.gov/hans-public/api/volcano/getElevatedVolcanoes', 'https://volcanoes.usgs.gov/hans-public/api/volcano/getUSVolcanoes'],
    'gvp': ['https://volcano.si.edu/news/WeeklyVolcanoRSS.xml'],
    'noaa-tsunami': ['https://www.tsunami.gov/events/xml/PAAQCAP.xml', 'https://www.tsunami.gov/events/xml/PHEBCAP.xml'],
    'swpc': ['https://services.swpc.noaa.gov/products/noaa-scales.json', 'https://services.swpc.noaa.gov/products/alerts.json'],
}
MAX_BYTES = 2_000_000

class HazardError(Exception):
    def __init__(self, code='malformed', provider='', status=None, retry_after=None):
        self.code, self.provider, self.status, self.retry_after = code, provider, status, retry_after
        super().__init__(code)
    def as_dict(self):
        return dict(code=self.code, provider=self.provider, operation='current', status=self.status, retryAfter=self.retry_after)

def require(ok):
    if not ok: raise HazardError()

def string(v, required=False):
    require(isinstance(v, str) and len(v) <= 100000 and (not required or bool(v.strip())))
    return v.strip()

def instant(v, utc=False):
    if v in (None, ''): return None
    require(isinstance(v, str))
    if utc and not re.search(r'(Z|[+-]\d\d:\d\d)$', v): v = v.replace(' ', 'T') + 'Z'
    try:
        parsed = dt.datetime.fromisoformat(v.replace('Z', '+00:00'))
        require(parsed.tzinfo is not None)
        value = int(parsed.timestamp() * 1000)
        require(0 <= value <= 8640000000000000)
        return value
    except (ValueError, OverflowError): raise HazardError() from None

def rss_time(v):
    if not v: return None
    try:
        parsed = email.utils.parsedate_to_datetime(v)
        require(parsed.tzinfo is not None)
        return int(parsed.timestamp() * 1000)
    except (ValueError, TypeError): return instant(v)

def number(v):
    if v in (None, ''): return None
    require(not isinstance(v, bool) and isinstance(v, (int, float, str)))
    try: n = float(v)
    except ValueError: raise HazardError() from None
    require(math.isfinite(n))
    return n

def official_link(v, hosts, fallback):
    if not v: return fallback
    v = string(v)
    try: p = urlparse(v)
    except ValueError: raise HazardError() from None
    require(p.scheme in ('http', 'https') and p.netloc in hosts and not p.username and not p.password)
    # Explicit HTTPS transformation for official legacy HTTP links; no arbitrary retrieval.
    return p._replace(scheme='https').geturl()

def event(provider, id, payload, fetched, issued=None, updated=None, valid_from=None, valid_to=None, geometry=None, severity=None, authority=None):
    s = SOURCES[provider]
    authority = authority or s['authority']
    return dict(id=string(str(id), True), kind=s['categories'][0], provider=provider, sourceAuthority=authority,
                observedAt=issued, updatedAt=updated, validFrom=valid_from, validTo=valid_to, geometry=geometry,
                sourceSeverity=severity, displayPriority='normal',
                provenance=dict(provider=provider, sourceAuthority=authority, sourceUrl=s['homepage'], upstreamId=str(id), fetchedAt=fetched, observedAt=issued, updatedAt=updated, transformations=['public-hazards-v1-normalization']), domainPayload=payload)

def payload(title, badge, url, details=None, body='', instruction='', **extra):
    return dict(title=title, badge=badge, url=url, details=details or [], body=body, instruction=instruction, **extra)

def area_list(text):
    # "Region (place, place); Region (place)" as published in Met Office area text.
    found = []
    for part in (text or '').split(')')[:-1]:
        before, _, places = part.rpartition('(')
        region = re.split('[;(]', before)[-1].strip()
        if region: found.append(dict(regionName=region, subRegions=[place.strip() for place in places.split(',') if place.strip()]))
    return found

def unique(records, limit=2000):
    require(len(records) <= limit and len({r['id'] for r in records}) == len(records))
    return records

def normalize_cyclones(raw, fetched):
    require(isinstance(raw, dict) and isinstance(raw.get('activeStorms'), list) and len(raw['activeStorms']) <= 100)
    records = []
    for r in raw['activeStorms']:
        require(isinstance(r, dict))
        id, name, classification = (string(r.get(k), True) for k in ('id', 'name', 'classification'))
        require(re.fullmatch(r'(al|ep|cp)\d{6}', id.lower()) is not None)
        issued = instant(r.get('lastUpdate')); require(issued is not None)
        lon, lat = number(r.get('longitudeNumeric')), number(r.get('latitudeNumeric'))
        require(lon is not None and lat is not None and abs(lon) <= 180 and abs(lat) <= 90)
        wind, pressure, direction, speed = (number(r.get(k)) for k in ('intensity', 'pressure', 'movementDir', 'movementSpeed'))
        require(wind is None or wind >= 0); require(speed is None or speed >= 0)
        require(direction is None or 0 <= direction <= 360)
        details = []
        for label, value, unit in [('Maximum sustained wind', wind, 'kt'), ('Central pressure', pressure, 'hPa'), ('Movement direction', direction, '°'), ('Movement speed', speed, 'kt')]:
            if value is not None: details.append(f'{label}: {value:g} {unit}')
        details.append(f'Centre: {lat:g}°, {lon:g}°')
        links=[]
        for key, label in [('publicAdvisory', 'Official public advisory'), ('forecastAdvisory', 'Official forecast advisory'), ('forecastGraphics', 'Official forecast graphics and cone')]:
            product=r.get(key)
            if product is None: continue
            require(isinstance(product,dict))
            if product.get('url'):
                links.append(dict(label=label,url=official_link(product['url'],['www.nhc.noaa.gov','www.hurricanes.gov','www.weather.gov'],SOURCES['nhc']['homepage']),issuedAt=instant(product.get('issuance')),advisoryNumber=product.get('advNum')))
        p=payload(name, classification, links[0]['url'] if links else SOURCES['nhc']['homepage'], details,
                  classification=classification, classificationLabel={'HU':'Hurricane','TS':'Tropical storm','TD':'Tropical depression','SS':'Subtropical storm','SD':'Subtropical depression','PTC':'Potential tropical cyclone','EX':'Extratropical cyclone','LO':'Low-pressure system'}.get(classification,classification), status='CURRENT_SUMMARY', links=links, sourceFields=r,
                  tracks=[], forecast=[], cones=[], mode='current')
        records.append(event('nhc', id, p, fetched, issued, issued, geometry=dict(type='Point',coordinates=[lon,lat]),severity=dict(classification=classification,windKnots=wind)))
    return unique(records)

def volcano_locations(raw):
    """Summit coordinates by USGS volcano number; entries without valid coordinates are skipped."""
    require(isinstance(raw,list) and len(raw)<=5000)
    locations={}
    for v in raw:
        if not isinstance(v,dict): continue
        vnum=v.get('vnum'); lat=number(v.get('latitude')); lon=number(v.get('longitude'))
        if isinstance(vnum,str) and re.fullmatch(r'\d+',vnum) and lat is not None and lon is not None and -90<=lat<=90 and -180<=lon<=180:
            locations[vnum]=[lon,lat]
    return locations

def normalize_volcanoes(raw, fetched):
    # Accept notices alone, or [notices, USGS volcano list] to add summit locations.
    locations={}
    if isinstance(raw,list) and len(raw)==2 and all(isinstance(part,list) for part in raw):
        raw,locations=raw[0],volcano_locations(raw[1])
    require(isinstance(raw,list) and len(raw)<=1000)
    records=[]
    for r in raw:
        require(isinstance(r,dict))
        vnum=string(r.get('vnum'),True); require(re.fullmatch(r'\d+',vnum) is not None)
        id=string(r.get('notice_identifier'),True)
        name=string(r.get('volcano_name'),True); colour=string(r.get('color_code'),True); level=string(r.get('alert_level'),True)
        require(colour in ('GREEN','YELLOW','ORANGE','RED','UNASSIGNED') and level in ('NORMAL','ADVISORY','WATCH','WARNING','UNASSIGNED'))
        sent=number(r.get('sent_unixtime')); require(sent is not None and 0<sent<=8640000000000)
        issued=int(sent*1000)
        p=payload(name,level,official_link(r.get('notice_url'),['volcanoes.usgs.gov'],SOURCES['usgs-volcano']['homepage']),
                  [f'Ground alert: {level}',f'Aviation colour: {colour}',f'Observatory: {string(r.get("obs_fullname"),True)}'],
                  volcanoId=vnum,activity=level,aviationColour=colour,bulletin='',status='ELEVATED',mode='notice',sourceFields=r)
        location=locations.get(vnum)
        record=event('usgs-volcano',vnum+':'+id,p,fetched,issued,issued,geometry=dict(type='Point',coordinates=location) if location else None,severity=dict(alertLevel=level,aviationColour=colour),authority=r['obs_fullname'])
        if location: record['provenance']['transformations'].append('usgs-volcano-location-join-by-vnum')
        records.append(record)
    return unique(records)

def decode(body):
    """Text as the source says it is written: most send UTF-8, but the Smithsonian's reports declare ISO-8859-1."""
    declared=re.match(rb'\s*<\?xml[^>]*\bencoding=["\']([A-Za-z0-9._-]+)["\']',body[:200])
    name=declared.group(1).decode('ascii').lower() if declared else 'utf-8'
    return body.decode({'iso-8859-1':'cp1252','latin-1':'cp1252','windows-1252':'cp1252'}.get(name,'utf-8-sig'),'strict' if name.startswith('utf') else 'replace')

def xml(raw, limit=MAX_BYTES, nodes=20000):
    require(isinstance(raw,str) and len(raw.encode())<=limit and not re.search(r'<!DOCTYPE|<!ENTITY',raw,re.I))
    try: root=ET.fromstring(raw)
    except ET.ParseError: raise HazardError('parse') from None
    require(sum(1 for _ in root.iter())<=nodes)
    pending=[(root,1)]
    while pending:
        node,depth=pending.pop();require(depth<=64)
        pending.extend((child,depth+1) for child in node)
    return root

def text(node, tag, namespace=''):
    return ''.join(node.find(namespace+tag).itertext()).strip() if node.find(namespace+tag) is not None else ''

def normalize_gvp(raw, fetched):
    root=xml(raw); require(root.tag=='rss')
    channel=root.find('channel');require(channel is not None)
    records=[]
    for item in channel.findall('item'):
        title=string(text(item,'title'),True)
        link=official_link(text(item,'link'),['volcano.si.edu'],SOURCES['gvp']['homepage'])
        id=text(item,'guid') or text(item,'link');require(bool(id))
        issued=rss_time(text(item,'pubDate'))
        description=text(item,'description')
        # Provider HTML is converted to text before presentation, never injected.
        from html.parser import HTMLParser
        class Plain(HTMLParser):
            def __init__(self): super().__init__();self.parts=[]
            def handle_data(self,value): self.parts.append(value)
        parser=Plain();parser.feed(description)
        body=' '.join(parser.parts)
        p=payload(title,'Weekly report',link,body=body,volcanoId='',activity='Weekly report',bulletin=body,mode='report',status='REPORT',sourceFields=dict(guid=id,pubDate=text(item,'pubDate'),description=description))
        records.append(event('gvp',id,p,fetched,issued,issued))
    return unique(records)

def normalize_tsunamis(raws, fetched, centres=('NTWC','PTWC')):
    require(isinstance(raws,list) and len(raws)==len(centres))
    records=[]
    ns='{urn:oasis:names:tc:emergency:cap:1.2}'
    for centre,raw in zip(centres,raws):
        root=xml(raw);require(root.tag==ns+'alert')
        id=string(text(root,'identifier',ns),True);sender=string(text(root,'sender',ns),True)
        sent=instant(text(root,'sent',ns));require(sent is not None)
        status=string(text(root,'status',ns),True);msg_type=string(text(root,'msgType',ns),True)
        require(text(root,'scope',ns)=='Public')
        require(status in ('Actual','Exercise','System','Test','Draft') and msg_type in ('Alert','Update','Cancel','Ack','Error'))
        references=[]
        for ref in text(root,'references',ns).split():
            parts=ref.split(',');require(len(parts)==3 and bool(parts[0]) and bool(parts[1]))
            references.append(dict(sender=parts[0],identifier=parts[1],sent=instant(parts[2])))
        infos=root.findall(ns+'info')
        if not infos:
            require(msg_type in ('Cancel','Ack','Error'))
            p=payload(f'{centre} {msg_type} bulletin',msg_type,SOURCES['noaa-tsunami']['homepage'],[f'Centre: {centre}',f'Message: {msg_type} · {status}'],bulletin='',areas=[],status=status,msgType=msg_type,references=references,centre=centre,mode='bulletin',sourceFields=dict(sender=sender,source=text(root,'source',ns),incidents=text(root,'incidents',ns)))
            records.append(event('noaa-tsunami',centre+':'+id+':0',p,fetched,sent,sent,authority=SOURCES['noaa-tsunami']['authority']))
            continue
        for index,info in enumerate(infos):
            language=text(info,'language',ns)
            if language and not language.lower().startswith('en'): continue
            event_name=string(text(info,'event',ns),True)
            issued=sent;expires=instant(text(info,'expires',ns))
            effective=instant(text(info,'effective',ns));onset=instant(text(info,'onset',ns))
            require(expires is None or expires>=sent)
            severity={k:text(info,k,ns) for k in ('event','urgency','severity','certainty')}
            areas=[text(a,'areaDesc',ns) for a in info.findall(ns+'area')]
            parameters=[dict(valueName=text(p,'valueName',ns),value=text(p,'value',ns)) for p in info.findall(ns+'parameter')]
            title=text(info,'headline',ns) or event_name
            instruction=text(info,'instruction',ns)
            url=official_link(text(info,'web',ns),['www.tsunami.gov','tsunami.gov'],SOURCES['noaa-tsunami']['homepage'])
            p=payload(title,event_name,url,[f'Centre: {centre}',f'Message: {msg_type} · {status}']+[f'Area: {a}' for a in areas],body=text(info,'description',ns),instruction=instruction,
                      bulletin=text(info,'description',ns),areas=areas,status=status,msgType=msg_type,references=references,centre=centre,mode='bulletin',sourceFields=dict(sender=sender,source=text(root,'source',ns),incidents=text(root,'incidents',ns),language=language,parameters=parameters,capInfoXml=ET.tostring(info,encoding='unicode')))
            records.append(event('noaa-tsunami',centre+':'+id+':'+str(index),p,fetched,issued,sent,effective or onset,expires,severity=severity,authority=text(info,'senderName',ns) or SOURCES['noaa-tsunami']['authority']))
    return unique(records)

def normalize_space(raws, fetched, capability='all'):
    require(isinstance(raws,list) and len(raws)==2)
    scales,alerts=raws;require(isinstance(scales,dict) and (capability=='messages' or '0' in scales) and isinstance(alerts,list) and len(alerts)<=1000)
    records=[]
    for key,label in [('0','Current conditions'),('-1','Previous 24-hour maximum'),('1','Forecast day 1'),('2','Forecast day 2'),('3','Forecast day 3')]:
        if key not in scales: continue
        row=scales[key];require(isinstance(row,dict))
        issued=instant(string(row.get('DateStamp'),True)+'T'+string(row.get('TimeStamp'),True)+'Z')
        details=[];native=[]
        for scale,name in [('R','Radio blackouts'),('S','Solar radiation storms'),('G','Geomagnetic storms')]:
            value=row.get(scale);require(isinstance(value,dict))
            n=number(value.get('Scale'));require(n is None or n in range(6))
            native.append(dict(scale=scale,value=value.get('Scale')))
            details.append(f'{name}: {scale+str(int(n)) if n is not None else "scale not supplied"} · {value.get("Text") or "description not supplied"}')
            for field in ('MinorProb','MajorProb','Prob'):
                probability=number(value.get(field))
                if probability is not None:
                    require(0<=probability<=100)
                    meaning={'MinorProb':'R1–R2 radio blackouts','MajorProb':'R3–R5 radio blackouts','Prob':'S1 or greater solar radiation storm'}[field]
                    details.append(f'Probability of {meaning} for this forecast period: {probability:g}%')
        p=payload(label,'Forecast' if key in ('1','2','3') else 'Observed',SOURCES['swpc']['homepage'],details,mode='forecast' if key in ('1','2','3') else 'measurement',eventType='scale_snapshot',nativeScales=native,linkedEvents=[],status='SNAPSHOT',referenceTime=issued,sourceFields=row)
        records.append(event('swpc','scales:'+key,p,fetched,None if p['mode']=='forecast' else issued,None if p['mode']=='forecast' else issued,valid_from=issued if p['mode']=='forecast' else None,severity=native))
    for r in alerts:
        require(isinstance(r,dict))
        product=string(r.get('product_id'),True);raw_time=string(r.get('issue_datetime'),True);issued=instant(raw_time,utc=True)
        message=string(r.get('message'),True)
        code=re.search(r'Space Weather Message Code:\s*(\S+)',message)
        heading=next((line.strip() for line in message.splitlines() if re.match(r'^(?:CANCEL|WARNING:|WATCH:|ALERT:|SUMMARY:)',line.strip())),product)
        p=payload(heading,'Issued message',SOURCES['swpc']['homepage'],[f'Product: {product}'],body=message,mode='bulletin',eventType=code.group(1) if code else product,linkedEvents=[],nativeScales=[],status='ISSUED_MESSAGE',sourceFields=r)
        records.append(event('swpc',product+':'+raw_time,p,fetched,issued,issued))
    return unique(records)

def normalize_warning_summaries(raw, fetched):
    root=xml(raw)
    require(root.tag=='rss' and root.find('channel') is not None)
    channel=root.find('channel');require(channel.findtext('title')=='Met Office warnings for UK')
    records,seen=[],set()
    def read(item):
        title=string(item.findtext('title'),True);body=string(item.findtext('description'),True)
        match=re.fullmatch(r'(Yellow|Amber|Red) warning of (.+) affecting (.+)',title)
        require(match is not None)
        link=official_link(item.findtext('link'),['www.metoffice.gov.uk','weather.metoffice.gov.uk'],SOURCES['metoffice-warnings-rss']['homepage'])
        # Each official host publishes the warnings page under its own path.
        parsed=urlparse(link)
        require(parsed.path=={'www.metoffice.gov.uk':'/weather/warnings-and-advice/uk-warnings','weather.metoffice.gov.uk':'/warnings-and-advice/uk-warnings'}.get(parsed.netloc))
        identity=string(item.findtext('guid'),True);require(identity not in seen)
        native=match[1].upper()
        # The summary sentence lists the region's places; keep them only when that wording is present.
        places=re.search(re.escape(match[3])+r': (.+?) valid from ',body)
        areas=[dict(regionName=match[3],subRegions=[place.strip() for place in places[1].split(',') if place.strip()] if places else [])]
        p=payload(title,native,link,body=body,mode='summary',status='LISTED',weatherTypes=[match[2]],region=match[3],affectedAreas=areas,sourceFields=dict(title=title,description=body,link=link,guid=identity,feedPubDate=channel.findtext('pubDate')))
        record=event('metoffice-warnings-rss',identity,p,fetched,severity=dict(classification=native))
        record['provenance']['transformations'].append('affected-areas-from-summary-text')
        record['displayPriority']={'RED':'urgent','AMBER':'high','YELLOW':'normal'}[native]
        records.append(record);seen.add(identity)
    unreadable=read_each(channel.findall('item'),read,HazardError)
    return unique(records),unreadable

def normalize_warning_areas(raw, fetched):
    from providers.map_overlays import normalize_overlay
    require(isinstance(raw,dict) and raw.get('type')=='FeatureCollection' and isinstance(raw.get('features'),list) and len(raw['features'])<=500)
    require(not raw.get('exceededTransferLimit') and not raw.get('properties',{}).get('exceededTransferLimit'))
    records,seen=[],set()
    def read(feature):
        p=feature.get('properties',{});require(isinstance(p,dict))
        native=string(p.get('warninglevel'),True);require(native in ('RED','AMBER','YELLOW'))
        identity=string(p.get('GlobalID'),True);require(identity not in seen)
        issued=number(p.get('issuedDate'));start=number(p.get('validfromdate'));end=number(p.get('validtodate'))
        require(all(t is not None and 0<t<8640000000000 for t in (issued,start,end)) and start<=end)
        try:geometry=normalize_overlay(feature,'metoffice-warnings-esri',URLS['metoffice-warnings-esri'][0],fetched)[0]['geometry']
        except Exception:raise HazardError('malformed','metoffice-warnings-esri') from None
        # The service may leave its texts empty. The level, the weather, the area on the map and the times make the warning.
        weather=string(p.get('weathertype'),True);headline=string(p.get('warningheadline') or '') or weather;areas=string(p.get('affectedAreas') or '')
        value=payload(weather,native,SOURCES['metoffice-warnings-esri']['homepage'],[areas] if areas else [],body=string(p.get('warningFurtherDetails') or ''),mode='bulletin',status='LISTED',affectedAreas=area_list(areas),headline=headline,whatToExpect=string(p.get('whatToExpect') or ''),version=string(p.get('warningVersion') or ''),sourceFields=p,major=native in ('AMBER','RED'))
        record=event('metoffice-warnings-esri',identity,value,fetched,issued,None,start,end,geometry,severity=dict(classification=native,impact=p.get('warningImpact'),likelihood=p.get('warningLikelihood')))
        record['displayPriority']={'RED':'urgent','AMBER':'high','YELLOW':'normal'}[native]
        record['provenance']['sourceUrl']=URLS['metoffice-warnings-esri'][0]
        record['provenance']['transformations']=['metoffice-esri-geojson-normalization-v1','epsg4326-requested','affected-areas-from-area-text']
        records.append(record);seen.add(identity)
    unreadable=read_each(raw['features'],read,HazardError)
    return unique(records),unreadable

WORLD_WARNING_IDS = tuple(r['id'] for r in json.loads(
    (Path(__file__).parent.parent / 'core' / 'warning-regions.js').read_text()
    .split('const regions = ', 1)[1].split(';\n  // END WARNING REGIONS JSON', 1)[0]
) if r['group'] != 'uk')
PUBLIC_HAZARD_IDS = (*URLS, *WORLD_WARNING_IDS)
METEOALARM = 'meteoalarm-warnings'
ATOM = '{http://www.w3.org/2005/Atom}'
CAP = '{urn:oasis:names:tc:emergency:cap:1.2}'
SHAPES_BASE = 'https://gitlab.com/meteoalarm-pm-group/documents/-/raw/master/'
SHAPES_URL = SHAPES_BASE + 'MeteoAlarm_Geocodes_2026_11_13.json'
ALIASES_URL = SHAPES_BASE + 'MeteoAlarm_Geocodes-Aliases_2026_11_13.csv'
URLS.update({
    'nws-warnings': ['https://api.weather.gov/alerts/active?status=actual&message_type=alert,update',
                     'https://mapservices.weather.noaa.gov/eventdriven/rest/services/WWA/watch_warn_adv/MapServer/1/query?where=1%3D1&outFields=prod_type,phenom,sig,wfo,url,issuance,onset,ends,expiration,cap_id&f=geojson&maxAllowableOffset=0.03&geometryPrecision=2'],
    'eccc-warnings': ['https://api.weather.gc.ca/collections/weather-alerts/items?f=json&limit=5000'],
    **{id: ['https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-' + id.removeprefix('meteoalarm-')]
       for id in WORLD_WARNING_IDS if id.startswith('meteoalarm-')},
})


def features(raw, limit):
    require(raw.get('type') == 'FeatureCollection' and isinstance(raw.get('features'), list))
    rows = raw['features']
    require(len(rows) <= limit and not exceeded(raw))
    return rows


def polygons(geometry):
    if geometry is None:
        return []
    require(geometry.get('type') in ('Polygon', 'MultiPolygon'))
    coords = geometry['coordinates']
    result = [coords] if geometry['type'] == 'Polygon' else coords
    require(isinstance(result, list) and result)
    for polygon in result:
        require(isinstance(polygon, list) and polygon)
        for ring in polygon:
            require(isinstance(ring, list) and len(ring) >= 4 and ring[0] == ring[-1])
            for point in ring:
                require(isinstance(point, list) and len(point) >= 2 and all(
                    type(v) in (int, float) and math.isfinite(v) for v in point
                ) and abs(point[0]) <= 180 and abs(point[1]) <= 90)
    return result


def multi(coords):
    return dict(type='MultiPolygon', coordinates=coords) if coords else None


def wording(value):
    if value is None:
        return ''
    string(value)
    return value


def warning(provider, id, fetched, issued, start, end, *, title, badge, area, url, severity,
            authority=None, headline=None, body='', instruction='', geometry=None, major=False, **extra):
    require(issued is not None and start is not None and end is not None)
    authority = authority or SOURCES[provider]['authority']
    p = payload(title, badge, url, [area], body=body, instruction=instruction, event=title,
                headline=headline or title, area=area, authority=authority, status='ISSUED',
                mode='bulletin', major=major, **extra)
    return event(provider, id, p, fetched, issued, None, start, end, geometry, severity, authority)


def exceeded(raw):
    extra = raw.get('properties')
    return bool(raw.get('exceededTransferLimit') or isinstance(extra, dict) and extra.get('exceededTransferLimit'))


def normalize_nws(raw, fetched, known=None):
    """Alerts, and their areas from a second service. That one can fail, and while it is being filled it answers with a few
    areas or none, as if all were well. The alert names its areas, so it shows when some have not arrived. An alert never
    changes, so it keeps the outline that `known` has for it: its geometry and the note that came with that."""
    alerts, areas = raw
    warnings = features(alerts, 5000)
    joined, short, note = {}, [], 'Some warning areas are unavailable on the map.'
    def read_area(row):
        p = row['properties']
        group = joined.setdefault(string(p.get('cap_id'), True), {'shapes': [], 'sig': None, 'missing': False, 'rows': 0})
        group['rows'] += 1
        group['sig'] = group['sig'] or string(p.get('sig') or '') or None
        try:
            group['shapes'].extend(polygons(row.get('geometry')))
        except (HazardError, KeyError, TypeError, AttributeError):
            group['missing'] = True
    rows = areas.get('features') if isinstance(areas, dict) else None
    complete, lost = not warnings or bool(rows) and isinstance(rows, list) and not exceeded(areas), 0
    try:
        lost = read_each(rows if isinstance(rows, list) else [], read_area, HazardError)
    except HazardError:
        complete = False
    records = []
    def read(row):
        p = row['properties']
        require(p['status'] == 'Actual' and p['messageType'] in ('Alert', 'Update'))
        id = string(p['id'], True)
        title = wording(p['event'])
        require(title.strip())
        group = joined.get(id, {'shapes': [], 'sig': None, 'missing': False, 'rows': 0})
        suffix = re.search(r'\b(Warning|Watch|Advisory|Statement)\s*$', title, re.I)
        badge = suffix[1].upper() if suffix else {'W':'WARNING','A':'WATCH','Y':'ADVISORY','S':'STATEMENT'}.get(group['sig'], 'STATEMENT')
        native = {k: string(p.get(k), True) for k in ('severity', 'certainty', 'urgency')}
        native['significance'] = group['sig']
        issued = instant(p['sent'])
        # The number the office gives an event stays the same through every update of it (VTEC).
        parameters = p.get('parameters') or {}
        tracking = re.match(r'/[A-Z]\.[A-Z]{3}\.([A-Z]{4}\.[A-Z]{2}\.[A-Z]\.\d{4})\.', str((parameters.get('VTEC') or [''])[0]))
        # The office's own page for this type of warning. The alert's address in the feed is data, not a page to read.
        office = re.fullmatch(r'[A-Z0-9]{3}([A-Z]{3})', str((parameters.get('AWIPSidentifier') or [''])[0]))
        link = 'https://forecast.weather.gov/wwamap/wwatxtget.php?' + urlencode({'cwa': office[1], 'wwa': title.strip().lower()}) if office else SOURCES['nws-warnings']['homepage']
        # The alert's own outline is the exact one: the other service rounds the edges off, and has some alerts later.
        try:
            own = polygons(row.get('geometry'))
        except (HazardError, KeyError, TypeError, AttributeError):
            own = []
        geometry, (before, before_note) = multi(own or group['shapes']), (known or {}).get(id) or (None, '')
        codes = (p.get('geocode') or {}).get('UGC')
        fewer = not own and isinstance(codes, list) and group['rows'] < len(codes)
        kept = not own and before is not None and len(before['coordinates']) > len(group['shapes'])
        if kept:
            geometry = before
        major = bool(suffix and suffix[1].lower() == 'warning' and native['severity'] in ('Extreme', 'Severe'))
        if fewer and (not kept or before_note):
            short.append(major and fetched - issued < 3600000)
        r = warning('nws-warnings', id, fetched, issued, instant(p.get('onset') or p.get('effective')) or issued,
                    instant(p.get('ends') or p['expires']), title=title, badge=badge, area=wording(p['areaDesc']),
                    url=link, severity=native, authority=string(p.get('senderName') or '') or None,
                    headline=wording(p.get('headline')), body=wording(p.get('description')),
                    instruction=wording(p.get('instruction')), geometry=geometry,
                    geometryNote=before_note if kept else note if geometry and not own and (group['missing'] or fewer) else '',
                    major=major,
                    **({'tracking': tracking[1]} if tracking else {}))
        r['displayPriority'] = {'Extreme':'urgent','Severe':'high','Moderate':'normal','Minor':'low'}.get(native['severity'], 'normal')
        r['provenance'].update(sourceUrl=URLS['nws-warnings'][0], areaSourceUrl=URLS['nws-warnings'][1],
                               sourceTimes={k: p.get(k) for k in ('sent', 'effective', 'onset', 'ends', 'expires')},
                               transformations=['outline-from-an-earlier-answer'] if kept else ['nws-cap-id-area-join'] if group['shapes'] and not own else [])
        records.append(r)
    unreadable = read_each(warnings, read, HazardError)
    # A severe one that is new, or many at once, will have their areas soon. A few others may never get them.
    if any(short) or len(short) > max(3, len(warnings) // 20):
        complete = False
    return unique(records, limit=5000), unreadable + lost, complete


AREA_PAUSE = 3


def nws_areas(opener, url):
    """All pages of the area service, or what arrived of them, marked as not everything. Its gaps last for seconds, so a
    page that fails, or a list without any area, is asked for again."""
    rows, misses, deadline = [], 0, time.monotonic() + 25
    for _request in range(8):
        try:
            raw = json.loads(download(opener, url + (f'&resultOffset={len(rows)}' if rows else ''), 12_000_000, max(1, deadline - time.monotonic())))
            part = raw['features']
            require(isinstance(part, list) and (part or rows))
        except (HazardError, HTTPError, URLError, OSError, ValueError, KeyError, TypeError):
            misses += 1
            if misses > 2 or time.monotonic() + AREA_PAUSE + 1 > deadline:
                break
            time.sleep(AREA_PAUSE)
            continue
        rows.extend(part)
        if not exceeded(raw):
            return dict(type='FeatureCollection', features=rows)
        if not part:
            break
    return dict(type='FeatureCollection', features=rows, exceededTransferLimit=True) if rows else None


def normalize_eccc(raw, fetched):
    rows = features(raw, 5000)
    matched = raw.get('numberMatched')
    require(type(matched) is int and matched == len(rows) and raw.get('numberReturned', len(rows)) == len(rows))
    records = []
    def read(row):
        p = row['properties']
        status = string(p['status_en'], True)
        if status.lower() == 'ended':
            return
        category = string(p['alert_type'], True)
        colour = string(p.get('risk_colour_en') or '').lower()
        badge = (colour if category.lower() == 'warning' and colour else category).upper()
        area = ', '.join(filter(None, (wording(p['feature_name_en']), wording(p.get('province')))))
        geometry = row.get('geometry')
        polygons(geometry)
        title = wording(p['alert_name_en'])
        require(title.strip())
        r = warning('eccc-warnings', string(row['id'], True), fetched, instant(p['publication_datetime']),
                    instant(p['validity_datetime']), instant(p.get('event_end_datetime') or p['expiration_datetime']),
                    title=title, badge=badge, area=area, url=SOURCES['eccc-warnings']['homepage'], geometry=geometry,
                    body=wording(p['alert_text_en']), instruction=wording(p.get('instruction_en')), major=category.lower() == 'warning' and colour in ('orange', 'red'),
                    severity={k: p.get(k) for k in ('risk_colour_en','alert_type','confidence_en','impact_en','status_en')})
        r['displayPriority'] = {'RED':'urgent','ORANGE':'high','YELLOW':'normal'}.get(badge, 'low')
        r['provenance'].update(sourceUrl=URLS['eccc-warnings'][0], featureId=p.get('feature_id'),
                               sourceTimes={k: p.get(k) for k in ('publication_datetime', 'validity_datetime',
                                                                 'event_end_datetime', 'expiration_datetime')})
        records.append(r)
    unreadable = read_each(rows, read, HazardError)
    return unique(records, limit=5000), unreadable


def meteo_feed(raw):
    root = xml(raw, limit=24_000_000, nodes=400_000)
    require(root.tag == ATOM + 'feed')
    entries = root.findall(ATOM + 'entry')
    require(len(entries) <= 10000)
    return entries


def meteo_codes(entry):
    # In the legacy Atom feed unprefixed children inherit Atom, even inside a CAP element.
    def value(node, tag):
        return text(node, tag, CAP) or text(node, tag, ATOM) or text(node, tag)
    return [(value(node, 'valueName'), value(node, 'value')) for node in entry.findall(CAP + 'geocode')]


def cap_polygon(value):
    points = []
    for pair in value.split():
        lat, lon = pair.split(',')
        points.append([number(lon), number(lat)])
    if points and points[0] != points[-1]:
        points.append(points[0])
    return polygons(dict(type='Polygon', coordinates=[points]))


def normalize_meteo(provider, raw, fetched, shapes=None):
    groups = {}

    def read(entry):
        field = lambda name: text(entry, name, CAP)
        severity = field('severity')
        # The colour in the title is the warning. Germany and Israel mark the severity lower than the colour they publish.
        named = re.match(r'\s*(Red|Orange|Yellow|Green)\b', text(entry, 'title', ATOM), re.I)
        badge = named[1].upper() if named else {'Minor':'GREEN','Moderate':'YELLOW','Severe':'ORANGE','Extreme':'RED'}.get(severity)
        if badge == 'GREEN' or field('status') and field('status') != 'Actual' or field('message_type') == 'Cancel':
            return
        require(badge)
        title = field('event')
        require(title)
        issued = instant(field('sent') or text(entry, 'published', ATOM))
        start = instant(field('onset') or field('effective')) or issued
        end = instant(field('expires'))
        require(issued is not None and end is not None)
        upstream = field('identifier')
        entry_id = text(entry, 'id', ATOM)
        require(upstream or entry_id)
        key = (title, badge, start, end)
        # Nothing is added to the group until the whole entry has been read.
        shape, missing = [], False
        area = field('areaDesc')
        link = next((node.get('href') for node in entry.findall(ATOM + 'link')
                     if node.get('rel') == 'related' and node.get('href', '').startswith('https://meteoalarm.org')), None)
        url = official_link(link, ('meteoalarm.org','www.meteoalarm.org'), SOURCES[METEOALARM]['homepage'])
        item = dict(id=upstream or entry_id, entryId=entry_id or None, issued=issued,
                                   updated=instant(text(entry,'updated',ATOM)), authority=field('senderName') or None,
                                   severity=severity or None, certainty=field('certainty') or None, urgency=field('urgency') or None,
                                   body=wording(entry.findtext(CAP+'description')), instruction=wording(entry.findtext(CAP+'instruction')),
                                   headline=wording(entry.findtext(CAP+'headline') or entry.findtext(ATOM+'title')), area=area, url=url)
        explicit = entry.findall(CAP+'polygon')
        if explicit:
            for node in explicit:
                shape.extend(cap_polygon(node.text or ''))
        else:
            codes = meteo_codes(entry)
            if not codes:
                missing = True
            for system, code in codes:
                ids = [code] if system == 'EMMA_ID' else (shapes or {}).get('aliases', {}).get(system, {}).get(code, [])
                parts = [(shapes or {}).get('areas', {}).get(id) for id in ids]
                missing |= not parts or any(not g for g in parts)
                for g in parts:
                    if g:
                        shape.extend(g)
        group = groups.setdefault(key, {'items': [], 'areas': {}, 'polygons': [], 'missing': False})
        group['items'].append(item)
        group['polygons'].extend(shape)
        group['missing'] |= missing
        if area:
            group['areas'][area] = None
    unreadable = read_each(meteo_feed(raw), read, HazardError)
    records = []
    for (title, badge, start, end), group in groups.items():
        items = sorted(group['items'], key=lambda i: (-i['issued'], i['id'], i['entryId'] or ''))
        item = items[0]
        id = provider + ':' + hashlib.sha256(json.dumps([title,badge,start,end]).encode()).hexdigest()
        geometry = multi(distinct_polygons(group['polygons']))
        bulletins = list({(i['area'],i['issued'],i['body'],i['instruction']): dict(area=i['area'],issuedAt=i['issued'],body=i['body'],instruction=i['instruction'])
                          for i in items if i['body'] or i['instruction']}.values())
        authorities = list(dict.fromkeys(i['authority'] for i in items if i['authority']))
        r = warning(METEOALARM,id,fetched,item['issued'],start,end,title=title,badge=badge,
                    area=', '.join(group['areas']),url=item['url'],severity=dict(severity=item['severity'],
                    certainty=item['certainty'],urgency=item['urgency']),authority=', '.join(authorities) or None,
                    headline=item['headline'] if len(items)==1 else title,body=item['body'],instruction=item['instruction'],
                    geometry=geometry,major=badge in ('RED','ORANGE'),bulletins=bulletins,
                    geometryNote='Some warning areas are unavailable on the map.' if group['missing'] else '')
        r['displayPriority'] = {'RED':'urgent','ORANGE':'high','YELLOW':'normal'}[badge]
        r['provenance'].update(sourceUrl=URLS[provider][0], upstreamId=item['id'],
                               upstreamEntries=[{k:i[k] for k in ('id','entryId','issued','updated','authority','severity','certainty','urgency')} for i in items],
                               transformations=['meteoalarm-colour-from-title','meteoalarm-group-by-event-colour-onset-expiry','cap-or-geocode-areas'])
        records.append(r)
    return unique(records, limit=5000), unreadable


def distinct_polygons(coords):
    return list({json.dumps(p, separators=(',', ':')): p for p in coords}.values())


def simplify_shapes(raw, aliases):
    crs = (raw.get('crs') or {}).get('properties', {}).get('name')
    require(crs in (None, 'urn:ogc:def:crs:OGC:1.3:CRS84', 'urn:ogc:def:crs:EPSG::4326'))
    areas = {}
    for row in features(raw, 25000):
        p = row['properties']
        if p.get('type') != 'EMMA_ID':
            continue
        code = string(p['code'], True)
        parts = []
        for polygon in polygons(row.get('geometry')):
            rings = []
            for ring in polygon:
                points = []
                for lon, lat, *_ in ring:
                    pt = [round(lon, 2), round(lat, 2)]
                    if not points or pt != points[-1]:
                        points.append(pt)
                if len(points) >= 4 and len(set(map(tuple,points[:-1]))) >= 3:
                    rings.append(points)
                elif not rings:
                    break
            if rings:
                parts.append(rings)
        if parts:
            areas.setdefault(code, []).extend(parts)
    mappings = {'NUTS2': {}, 'NUTS3': {}}
    reader = csv.DictReader(io.StringIO(aliases))
    require(set(reader.fieldnames or ()) >= {'CODE','ALIAS_CODE','ALIAS_TYPE'})
    for row in reader:
        system, code, alias = (string(row[k], True) for k in ('ALIAS_TYPE','CODE','ALIAS_CODE'))
        if system in mappings:
            codes = mappings[system].setdefault(alias, [])
            if code not in codes:
                codes.append(code)
    require(areas)
    return dict(areas=areas, aliases=mappings)


NORMALIZERS={'nhc':normalize_cyclones,'usgs-volcano':normalize_volcanoes,'gvp':normalize_gvp,'noaa-tsunami':normalize_tsunamis,'swpc':normalize_space,'metoffice-warnings-rss':normalize_warning_summaries,'metoffice-warnings-esri':normalize_warning_areas}

def normalize(provider, raw, fetched, shapes=None):
    try:
        if provider not in PUBLIC_HAZARD_IDS:
            raise HazardError('configuration', provider)
        if provider == 'nws-warnings':
            records, *rest = normalize_nws(raw, fetched, shapes)
            records, complete = (records, rest[0]), rest[1]
        elif provider == 'eccc-warnings':
            records = normalize_eccc(raw, fetched)
        elif provider in WORLD_WARNING_IDS:
            records = normalize_meteo(provider, raw, fetched, shapes)
        else:
            records = NORMALIZERS[provider](raw, fetched)
        records, unreadable = records if isinstance(records, tuple) else (records, 0)
        if provider in WORLD_WARNING_IDS:
            result = dict(records=records, observations=[], sourceDataTimestamp=max(
                (r['observedAt'] for r in records), default=None), **left_out(unreadable, fetched))
            if provider == 'nws-warnings' and not complete:
                without_areas(result, fetched)
            return result
        timestamps=[r['updatedAt'] for r in records if r['updatedAt'] is not None]
        return dict(records=records,observations=[r for r in records if r['domainPayload']['mode'] not in ('measurement','forecast')],sourceDataTimestamp=next((r['updatedAt'] for r in records if r['id']=='scales:0'),None) if provider=='swpc' else max(timestamps) if timestamps else None,**left_out(unreadable,fetched))
    except HazardError as error:
        error.provider=provider;raise
    except (KeyError,TypeError,ValueError,AttributeError,OverflowError): raise HazardError('malformed',provider) from None

def download(opener, url, limit=MAX_BYTES, timeout=15):
    # MeteoAlarm answers 406 to any list of types without */*, even one that names its own.
    headers = {'Accept':'application/geo+json, application/json, application/atom+xml, */*;q=0.1',
               'Accept-Encoding':'gzip', 'User-Agent':'Stormtrace weather and hazard viewer'}
    deadline = time.monotonic() + timeout
    try:
        with opener(Request(url, headers=headers), timeout=timeout) as response:
            encoding = response.headers.get('Content-Encoding', 'identity').lower()
            require(encoding in ('identity', 'gzip'))
            stream = gzip.GzipFile(fileobj=response) if encoding == 'gzip' else response
            read = getattr(stream, 'read1', stream.read)
            body = bytearray()
            while True:
                if time.monotonic() >= deadline:
                    raise HazardError('timeout')
                part = read(min(65536, limit + 1 - len(body)))
                if not part:
                    return decode(bytes(body))
                body.extend(part)
                require(len(body) <= limit)
    except (EOFError, gzip.BadGzipFile, zlib.error):
        raise HazardError('parse') from None


def shape_path():
    return Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'stormtrace' / 'meteoalarm-areas-2026-11-13.json'


def shape_retry(path):
    retry = path.with_suffix('.retry')
    try:
        return time.time() - retry.stat().st_mtime < 900
    except FileNotFoundError:
        return False


def shapes_coming(path):
    """Whether the outlines are being downloaded now: that takes up to a minute and a half."""
    try:
        return time.time() - path.with_suffix('.retry').stat().st_mtime < 120
    except FileNotFoundError:
        return cached_meteo_shapes(path) is None


def without_areas(result, fetched):
    """The warnings are here, some of their areas are not: said, and asked for again soon."""
    result.update(partial=True, components=[
        dict(id='alerts', lastSuccessfulFetch=fetched, error=None),
        dict(id='areas', lastSuccessfulFetch=None, error=dict(code='upstream', status=None), retryAt=fetched + 60000),
        *result.get('components', [])])
    return result


def download_meteo_shapes(path, opener):
    """One cache writer across fallback requests and short-lived Node workers."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_suffix('.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        if cached_meteo_shapes(path) is not None or shape_retry(path):
            return
        # Record the attempt before retrieval so a worker killed mid-download also backs off.
        path.with_suffix('.retry').touch()
        raw = json.loads(download(opener, SHAPES_URL, 40_000_000, 60))
        aliases = download(opener, ALIASES_URL, 4_000_000, 25)
        shapes = simplify_shapes(raw, aliases)
        temp = None
        try:
            with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False, encoding='utf8') as out:
                temp = Path(out.name)
                json.dump(shapes, out, separators=(',', ':'), allow_nan=False)
            temp.replace(path)
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)


def schedule_meteo_shapes():
    path = shape_path()
    if cached_meteo_shapes(path) is not None or shape_retry(path):
        return
    # A detached worker can finish after the HTTP response and outlive a Node hazard worker.
    child = subprocess.Popen([sys.executable, '-m', 'providers.public_hazards', 'meteoalarm-shapes'],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=True)
    threading.Thread(target=child.wait, daemon=True).start()


def cached_meteo_shapes(path=None):
    try:
        with (path or shape_path()).open(encoding='utf8') as stream:
            raw = stream.read(8_000_001)
        require(len(raw) <= 8_000_000)
        shapes = json.loads(raw)
        require(isinstance(shapes.get('areas'), dict) and isinstance(shapes.get('aliases'), dict))
        return shapes
    except (OSError, ValueError, TypeError, AttributeError, HazardError):
        return None


class PublicHazardProvider:
    source_ids = PUBLIC_HAZARD_IDS

    def __init__(self, provider, opener=None, clock=lambda:int(time.time()*1000), schedule_shapes=schedule_meteo_shapes):
        if provider not in self.source_ids:
            raise HazardError('configuration', provider)
        source_id = METEOALARM if provider.startswith('meteoalarm-') else provider
        self.id,self.source,self.clock=provider,SOURCES[source_id],clock
        self.schedule_shapes = schedule_shapes
        self.opener=opener or build_opener(NoRedirect()).open
        self.components={};self.lock=threading.Lock();self.last_result=None;self.previous={};self.retry_at=0;self.last_error=None
        self.health=dict(lastAttemptedFetch=None,lastSuccessfulFetch=None,sourceDataTimestamp=None,expectedUpdateInterval=self.source['expectedUpdateInterval'],lastError=None,consecutiveFailures=0,available=False,freshnessBasis='source' if provider=='swpc' else 'fetch')
    def freshness(self):
        h=self.health
        if h['lastError']: return 'malformed' if h['lastError']['code'] in ('parse','malformed') else 'provider_error'
        if h['lastSuccessfulFetch'] is None:return 'never_loaded'
        basis=h['lastSuccessfulFetch'] if h['freshnessBasis']=='fetch' else min(h['lastSuccessfulFetch'],h['sourceDataTimestamp'] or h['lastSuccessfulFetch'])
        age=self.clock()-basis;interval=h['expectedUpdateInterval']
        return 'stale' if age>interval*3 else 'delayed' if age>interval*1.5 else 'fresh'
    def restore_components(self, previous):
        self.previous=previous
        for c in previous.get('components',[]):
            self.components[c['id']]={**c,'records':[r for r in previous.get('records',[]) if r['domainPayload'].get('capability')==c['id']]}
    def parts(self):
        definitions=[('NTWC',URLS[self.id][0]),('PTWC',URLS[self.id][1])] if self.id=='noaa-tsunami' else [('conditions',URLS[self.id][0]),('messages',URLS[self.id][1])]
        result=[];components=[]
        for key,url in definitions:
            prior=self.components.get(key,{})
            checked=prior.get('lastSuccessfulFetch')
            retry=prior.get('retryAt',0)
            if (not prior.get('error') and checked is not None and self.clock()-checked<self.source['expectedUpdateInterval']) or self.clock()<retry:
                component=prior
            else:
                try:
                    with self.opener(Request(url,headers={'Accept':'application/json, application/xml, text/xml','User-Agent':'Stormtrace weather and hazard viewer'}),timeout=15) as response:
                        body=response.read(MAX_BYTES+1);require(len(body)<=MAX_BYTES)
                    raw=decode(body)
                    records=normalize_tsunamis([raw],self.clock(),(key,)) if self.id=='noaa-tsunami' else normalize_space([json.loads(raw),[]] if key=='conditions' else [{},json.loads(raw)],self.clock(),key)
                    for r in records:r['domainPayload']['capability']=key
                    component=dict(id=key,records=records,lastSuccessfulFetch=self.clock(),error=None,retryAt=0,cached=False)
                except (HazardError,HTTPError,URLError,OSError,ValueError) as error:
                    code=error.code if isinstance(error,HazardError) else 'rate_limited' if isinstance(error,HTTPError) and error.code==429 else 'upstream' if isinstance(error,HTTPError) else 'parse' if isinstance(error,ValueError) else 'network'
                    retry_after=error.headers.get('Retry-After','0') if isinstance(error,HTTPError) and error.headers else '0'
                    try:delay=max(60000,min(86400000,int(retry_after)*1000))
                    except ValueError:delay=60000
                    component={**prior,'id':key,'records':prior.get('records',[]),'error':dict(code=code,status=error.code if isinstance(error,HTTPError) else None),'retryAt':self.clock()+delay,'cached':bool(prior.get('records'))}
                self.components[key]=component
            result.extend(component.get('records',[]));components.append({k:v for k,v in component.items() if k!='records'})
        partial=any(c.get('error') for c in components)
        timestamp=next((r['updatedAt'] for r in result if r['id']=='scales:0'),None) if self.id=='swpc' else max((r['updatedAt'] for r in result if r['updatedAt'] is not None),default=None)
        self.health.update(lastAttemptedFetch=self.clock(),lastSuccessfulFetch=max((c.get('lastSuccessfulFetch',0) for c in components),default=0) or None,sourceDataTimestamp=timestamp,available=any(c.get('lastSuccessfulFetch') for c in components),lastError=None)
        return dict(records=unique(result),observations=[r for r in result if not r['domainPayload']['mode'] in ('measurement','forecast') and not next(c for c in components if c['id']==r['domainPayload']['capability']).get('error')],components=components,partial=partial,sourceDataTimestamp=timestamp,health={**self.health,'freshness':self.freshness()})
    def retrieve(self):
        urls = URLS[self.id]
        if self.id == 'nws-warnings':
            with ThreadPoolExecutor(max_workers=2) as pool:
                alerts = pool.submit(download, self.opener, urls[0], 12_000_000, 15)
                areas = pool.submit(nws_areas, self.opener, urls[1])
                known = {r['id']: (r['geometry'], r['domainPayload'].get('geometryNote') or '') for r in (self.last_result or self.previous).get('records', []) if r.get('geometry')}
                return normalize(self.id, [json.loads(alerts.result()), areas.result()], self.clock(), known)
        if self.id.startswith('meteoalarm-'):
            raw = download(self.opener, urls[0], 24_000_000)
            shapes, coming = None, False
            if any(meteo_codes(entry) and not entry.findall(CAP+'polygon') for entry in meteo_feed(raw)):
                shapes = cached_meteo_shapes()
                if shapes is None:
                    coming = shapes_coming(shape_path())
                    try:
                        self.schedule_shapes()
                    except OSError:
                        pass
            fetched = self.clock()
            result = normalize(self.id, raw, fetched, shapes)
            return without_areas(result, fetched) if coming else result
        if self.id == 'eccc-warnings':
            return normalize(self.id, json.loads(download(self.opener, urls[0], 30_000_000, 25)), self.clock())
        values = []
        for url in urls:
            with self.opener(Request(url,headers={'Accept':'application/json, application/xml, text/xml, application/rss+xml','User-Agent':'Stormtrace weather and hazard viewer'}),timeout=15) as response:
                body=response.read(MAX_BYTES+1);require(len(body)<=MAX_BYTES)
            decoded=decode(body)
            values.append(decoded if self.id in ('gvp','metoffice-warnings-rss') else json.loads(decoded))
        return normalize(self.id, values if self.id == 'usgs-volcano' else values[0], self.clock())

    def current(self):
        with self.lock:
            if self.id in ('swpc','noaa-tsunami'):return self.parts()

            if self.clock()<self.retry_at:raise self.last_error
            if self.last_result and self.clock()-self.health['lastSuccessfulFetch']<(60000 if self.last_result.get('partial') else self.source['expectedUpdateInterval']):
                return json.loads(json.dumps({**self.last_result,'health':{**self.health,'freshness':self.freshness()}}))
            self.health['lastAttemptedFetch']=self.clock()
            try:
                result=self.retrieve()
                self.health.update(lastSuccessfulFetch=self.clock(),sourceDataTimestamp=result['sourceDataTimestamp'],lastError=None,consecutiveFailures=0,available=True)
                self.last_result=result;self.last_error=None
                return json.loads(json.dumps({**result,'health':{**self.health,'freshness':self.freshness()}}))
            except (HazardError,HTTPError,URLError,OSError,ValueError) as error:
                if isinstance(error,HazardError): typed=error;typed.provider=self.id
                elif isinstance(error,HTTPError):
                    retry=error.headers.get('Retry-After') if error.headers else None
                    try:retry=int(retry)
                    except (ValueError,TypeError):retry=None
                    typed=HazardError('authentication' if error.code in (401,403) else 'rate_limited' if error.code==429 else 'upstream',self.id,error.code,retry)
                elif isinstance(error,ValueError):typed=HazardError('parse',self.id)
                else:typed=HazardError('timeout' if isinstance(error,TimeoutError) or isinstance(getattr(error,'reason',None),TimeoutError) else 'network',self.id)
                self.health['lastError']=typed.as_dict();self.health['consecutiveFailures']+=1
                self.retry_at=self.clock()+max(60000,min(86400000,(typed.retry_after or 0)*1000),min(3600000,60000*2**min(self.health['consecutiveFailures']-1,6)))
                self.last_error=typed;raise typed from None

if __name__=='__main__':
    try:
        provider=sys.argv[1]
        # Deterministic normalization mode is also used by parity/fixture tests.
        if provider == 'meteoalarm-shapes':
            try:
                download_meteo_shapes(shape_path(), build_opener(NoRedirect()).open)
            except (HazardError, HTTPError, URLError, OSError, ValueError, TypeError, KeyError, AttributeError):
                sys.exit(1)
            sys.exit(0)
        if len(sys.argv)>2 and sys.argv[2]=='normalize':
            value=json.load(sys.stdin);result=normalize(provider,value['raw'],value['fetchedAt'],value.get('shapes'))
        else:
            instance=PublicHazardProvider(provider)
            if len(sys.argv)>2 and sys.argv[2]=='current':instance.restore_components(json.load(sys.stdin))
            result=instance.current()
        print(json.dumps(result,allow_nan=False,ensure_ascii=False,separators=(',', ':')))
    except HazardError as error:
        print(json.dumps(error.as_dict()),file=sys.stderr);sys.exit(1)
