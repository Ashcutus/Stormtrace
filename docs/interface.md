# Views, controls and source states

Stormtrace combines a continuously connected lightning viewer with optional on-demand hazard information. The layout has five parts:

- **Header**: place search, **Set location**, the lightning status with the satellites in use, and the pause, reconnect, appearance, about, fullscreen and exit buttons.
- **Toolbar**: the **Hazards** buttons and the **Lightning window** (Live, 1h, 6h, 24h). It stays on one row down to the smallest window; below 1,420 pixels *Weather warnings* and *Tsunami bulletins* shorten to *Warnings* and *Tsunamis*.
- **Map**: **Layers** (top left), the lightning-age legend, zoom controls, the latest-lightning strip and notifications.
- **Sidebar**: the radar panel (when radar is on), **Lightning activity** (counts and hotspots), **Alerts near you** (location, flashes in your radius, alert radius, desktop alerts and hazard alerts), and lightning source details.
- **Footer**: the visible region and centre coordinates, common shortcuts and the clock.

On narrow windows, **Map** and **Lightning & location** tabs switch between the map and the sidebar.

## Alerts near you

Desktop alerts cover nearby lightning plus any hazards ticked under **Also alert me about**: severe weather warnings whose area contains your location, England flood warnings (levels 1 and 2) whose published area contains your location, and earthquakes from the past day at or above a chosen magnitude within a chosen distance. Severe means amber and red from the Met Office, orange and red from Canada and MeteoAlarm countries, and US warnings (not watches or advisories) for events the National Weather Service rates severe or extreme. Near a border the services on both sides are asked. None of them needs a key. Ticked hazards are checked every five minutes while Stormtrace is running or watching in the background, from the same normalized sources as the views. A source is only asked about places it covers; elsewhere the panel says there is no source for your location. Each source revision notifies once, remembered across restarts; an earthquake that USGS gives another ID is the same earthquake. When your location is only known to within a kilometre or more, the panel says so, because areas are checked for one point. The sources are checked side by side and each shows its result as soon as it has one. When a check fails, the panel says so and the last records that did arrive are compared again with your current location, settings and the time, so an alert ends when its warning expires or you move away. If Desktop alerts are off, alerts appear in the window only. Opening a hazard view alone does not enable alerts.

Below the closest lightning, the panel says what may be on its way. **Storms** are followed from the lightning of the last hour within about 150 miles: whether one is heading for your alert radius, passing, moving away or close by, with a range of times when its course is clear enough and plain words when it is not. Tested on past storms it had not been tuned on, "Storm heading your way" was followed by lightning inside a 20 mile circle within 90 minutes in about four cases out of five. Most lightning still arrives without such a line, and about a third comes from storms that form on the spot, so an empty panel does not mean nothing is coming. **Rain timing** is a switch, off by default because it downloads radar pictures: every ten minutes it compares the newest ones and estimates when rain may start or stop at your location in the next hour or so. It uses the Met Office radar for the UK and Ireland (after the one-time radar setup), EUMETNET OPERA for the rest of Europe, NOAA for the United States and Environment and Climate Change Canada for Canada, and says so when there is no radar for a place. Both are Stormtrace's estimates from observations, not forecasts or warnings from those services. **Storms heading your way** adds a desktop alert, at most once an hour and only when the course is fairly clear.

The Omarchy bar icon shows the most urgent current alert: a bolt while lightning is inside your radius (any seen in the last ten minutes, or twenty for Meteosat's later pictures), an alert symbol while a ticked hazard affects you, the storm cloud otherwise, and a dimmed icon when Stormtrace is not running. While the window is open it reports this to the local server, which shares it through `/api/health` and lets it expire after five minutes without an update.

A left click on the icon opens a card; any other button opens the window, and so does a left click while the local service is not running. The card lists hazards that affect you (the three most urgent, and how many more there are), a storm or rain on its way, the closest lightning in the past hour within 100 miles, and what was checked and when. "No lightning nearby" names the time that was watched without a break, which starts at about 15 minutes and starts again after the computer has slept or been offline for longer than that. When a satellite still answers but sends nothing new, the card says "No new lightning data" instead. It names the checks exactly, so "No hazard alerts for you" never covers a source that failed, is still loading or has nothing to say about your location. **Stop watching** appears while the background watch is running.

**Keep watching when closed** is off by default, so closing the window stops Stormtrace. Switched on, closing the window ends it and the local service takes over the lightning and hazard checks, desktop alerts, the bar icon and the card. The first time this happens a notification says so. Opening Stormtrace again hands everything back: lightning seen in between joins the map and history, and alerts already given are not repeated. The service needs a saved location. It holds the location and what it has seen in memory only, so lightning gathered while the window was closed is lost if the computer restarts before the window is opened again. **Exit**, `Ctrl+Q` and **Stop watching** always stop everything. The switch appears only in the desktop window, not when the page is opened in a browser.

Without Node.js the local server cannot watch by itself. Closing then hides the window, which carries on as before, and **Rain timing** says that it is not available.

A new install shows a short welcome with Locate me, Pick on map and Explore first. Existing settings mean it never appears.

## Layers and selected events

**Layers** is the single control for everything drawn on the main map: lightning, radar, England flood warning areas and past-day earthquakes. Its closed summary names the layers that are on. The toolbar **Radar** button is a shortcut to the same radar layer; turning radar on from it moves keyboard focus to the radar panel. Turning radar on opens its source, timeline and legend in the sidebar; **Turn off radar** there, or the Layers checkbox, removes it. Hiding lightning keeps collection, statistics and alerts running.

**Show on map** in the Floods, Earthquakes and Cyclones lists closes the list and highlights one event on the main map. If the Earthquakes layer already shows that earthquake, its existing point opens instead of a second marker. The highlighted event appears as **Selected** in Layers, with **Clear** to remove it. Selecting another event replaces it. Weather warning areas stay on their own **Weather warning map**, which has **Back to warnings list**.

## Hazard views

Each **Hazards** button shows a small status square: hollow until checked, yellow while checking or when showing cached data, cyan after a successful check, red after a failed retrieval, and an outline when setup is required. Hovering or focusing the button gives the full status.

Every hazard dialog uses the same header layout: title and **Close**, labelled scope selectors (country, time, magnitude, product or source) with **Refresh** and other actions, retrieval status, attribution and official links, then **Current** and **Saved history** tabs with a text filter. The header stays in place above a keyboard-scrollable content region. Coverage notes open the content region in plain language.

**Current** and **Saved history** select separate lists. Use the filter for title, place, source, area or status; filtering does not imply saved-location matching. Lists initially display up to 100 matches, with **Show 100 more** for additional records. Saved history is what this device saw while the view was open; it can be incomplete, and the storage note describing it appears only in the Saved history tab.

Unchanged refreshes preserve record elements, expanded source text and keyboard focus. When a source record changes, its disclosure state and corresponding focused control are restored. Loading/status changes do not rebuild the list. Source text uses a readable body font, while authoritative severity colours remain fixed across themes.

Space weather has separate **Current and previous conditions**, **Dated forecasts** and **Recent issued messages** views. Forecast probabilities retain their source meaning; R/S/G scales have an official explanation link. Tsunami bulletin lifecycle (expiry, cancellation, test/exercise) is shown prominently before the original source classification. Neither a latest bulletin nor a quiet condition summary establishes an all-clear statement.

## Retrieval, caching and missing coverage

The lightning status in the header reads **Live** when every satellite in use is up to date. **Degraded** means that one of several satellites cannot be reached, has sent nothing new, or that some of its data is missing; the line beside it says which. **Reconnecting** means that none can be reached, **No live data** that none has anything new, and **No coverage here** that no free satellite watches the area on the map. A satellite counts as stopped when its newest data is more than five minutes old, or 25 for Meteosat, whose pictures come every five minutes and some minutes late. **In radius** then reads **No data** instead of 0.

When the map cannot be loaded, for example without a connection, the map says so and Stormtrace keeps trying. A single entry of the UK weather warnings, floods or earthquakes that cannot be read is left out and counted in the status line; the others stay.

Views show the last successful check, source age where available, cache/failure feedback and when another check is eligible. Refresh rechecks the local receiver; successful cached results remain refreshable, while failed-source backoff displays the next eligible attempt. Closing a dialog stops its source polling. Reopening uses the same local server cache; manual refresh does not bypass fair-access limits.

NTWC and PTWC tsunami products have independent results and health. SWPC conditions and issued messages are also retrieved independently. Failure of one product does not hide a successful result from another. Previously retrieved data remains explicitly cached; a failed request is not a successful empty feed. Provider-native classifications, issue/update/expiry metadata and cancellation references are retained without fabricating missing source fields.

Map popups take the size of their text. In a small window a popup first grows as tall as the clear part of the map, then gets wider, closes up its spacing and, if it still needs the room, takes the place of the Layers, legend and latest-lightning bars until it closes. Only text too long for all of that scrolls, and it can be scrolled with the keyboard. About, Appearance and Layers also widen in smaller windows and at larger reading sizes.

Map popups include retrieval/cache feedback alongside source times, uncertainty and official links. A selected cyclone marker is a reported centre, not a forecast position; refreshed summaries update its centre. A centre absent from a later summary is identified without inferring cancellation.

## Times

Displayed instants use labelled UK local time by default. **Appearance → Show times in** can switch to this device's time zone; Met Office weather warnings and the warning map always use UK local time. Source timestamps lacking a timezone stay raw and are labelled as such. UTC epoch values and upstream source timestamps remain unchanged in stored provenance. A lightning count describes records in the selected window and current map view; the UI separately discloses a hidden layer and how many points are drawn when there are too many to show.

## Look and controls

The interface is drawn like a terminal program: square edges, panel titles set into their borders, and a monospaced font for names, buttons and numbers, with a plain font for sentences. Lines have three strengths: fields and focus are brightest, buttons and panels quieter, separators faintest. All buttons share one height, edge and hover colour. A filled button marks the main action of its group, and an underlined one the current choice. Text meets a contrast of at least 4.5 to 1 in light and dark.

## Colours

Interface colours follow the active Omarchy palette or a custom palette. **Light or dark** chooses Follow Omarchy (the default), Light or Dark. When the choice differs from the Omarchy theme's mode, Stormtrace derives a counterpart palette from that theme: surfaces and text are rebuilt from its own background and foreground, and accents keep their hue but are adjusted to readable contrast on the new background. The Appearance colour grid shows the colours in use, and starting custom colours from Omarchy starts from them. Custom colours set their own light or dark look, so the choice is disabled while Custom is selected. Native controls follow the active mode. Dialogs and popups use opaque surfaces derived from that palette, with a minimum text contrast. Strike-age colours follow the palette: its yellow under 5 minutes, its accent to the end of the first hour, and a muted accent for older strikes. If a theme's colours are too close to tell apart, Stormtrace uses a fixed yellow, orange and crimson ramp instead. Official warning colours are fixed in every theme. New live strikes in view flash briefly with expanding rings in the newest strike-age colour; with reduced motion they show a static highlight instead. The strike-age legend lists only the ages the selected window can contain.

## Keyboard, location and saved settings

Press `?` for the full shortcut list. Main-view shortcuts are suspended while a dialog is open or an editable field/source selector is active. Place search supports arrow selection, Enter and Escape with combobox state. Late results from an older query cannot replace a newer result; coordinates are read on this device in any usual form (`50.4, -4.1`, `33.9S 18.4E`, `50.40° N / 4.10° W`) and never sent to the place search.

All location controls are in **Your location** in the sidebar: **Locate me** (`G`), **Pick on map** and **Enter coordinates**. The **Set location** button in the header requests your position in one click, like **Locate me**. Location source/uncertainty feedback is separate from notification permission and delivery state. A manual monitoring point is identified as chosen manually; **Locate me** can replace it. **Desktop alerts** shows whether alerts are off, on (with the radius), waiting for permission or blocked by the system.

Settings that apply in the current session but fail to save show a persistent warning row with **Retry saving**. **Reading size** offers Default, Larger and Large settings. Reading size, time display, colour source and map controls apply immediately; custom colour edits require **Apply custom colours** and are forgotten otherwise. **Start custom from Omarchy colours** explicitly switches to custom mode. Reduced-motion preferences suppress UI transitions and animated map travel.

Nearby-lightning notifications require a source-observed time no more than three minutes old, or twenty for Meteosat, whose pictures arrive later. After a restart the last minutes are downloaded again; what was already looked at for this location and radius does not alert a second time. Notifications reject inferred or missing source times and times more than 30 seconds in the future, going by the real time: when this computer's clock is wrong, Stormtrace allows for the difference and says how far out it is. Archive ingestion still accepts older records. Notification text reports the event's actual age; rejected old events do not consume the alert cooldown.

Monitoring coordinates are stored locally and distances/alerts are calculated locally. External map services receive tile requests, place searches go to OpenStreetMap Nominatim, and automatic location uses the system location service. Stormtrace does not send its saved monitoring coordinates to a hazard provider for these local distance calculations.

## Weather warning map

Weather warnings include a **Warning map** action opening a dedicated UK map of official warning areas, separate from other weather layers. It uses the public Met Office map service (beta) without a key; summaries remain available in the list. Severity/type labels and the area buttons open full source-backed popups. The source link and retrieval/delay caveats remain visible. See [UK weather warnings](warnings.md).

Existing plugin IDs, profile paths, saved settings and storage keys are unchanged. The time display preference (`timeZone`), the light or dark choice (`themeMode`: `auto`, `light` or `dark`; missing or unknown values mean `auto`), hazard alert choices (`hazardAlerts`) and `welcomeSeen` are additive settings with safe defaults, and notified hazard revisions are kept under the new `stormtrace:hazard-alerts-notified` key and the lightning files already looked at for alerts under `stormtrace:lightning-alerted`; no data migration is required.
