<p align="center">
  <img src="icon.svg" width="112" alt="Stormtrace icon: a storm cloud and lightning bolt over radar rings">
</p>

<h1 align="center">Stormtrace</h1>

<p align="center">
  <strong>Live lightning, radar and world hazards in one calm window. Built for Omarchy.</strong>
</p>

<p align="center">
  <a href="manifest.json"><img alt="Version" src="https://img.shields.io/github/manifest-json/v/Ashcutus/Stormtrace?label=version&color=3d9cff"></a>
  <a href="LICENSE"><img alt="Licence: MIT" src="https://img.shields.io/github/license/Ashcutus/Stormtrace?color=68d8f2"></a>
  <img alt="Built for Omarchy" src="https://img.shields.io/badge/built%20for-Omarchy-ffe600">
</p>

![Stormtrace showing lightning seen by weather satellites across the world, with hotspots and activity in the sidebar](docs/screenshots/overview.png)

Watch thunderstorms light up the map as weather satellites see them, and get a quiet desktop alert if lightning comes close to you. When you want the bigger picture, one click brings up rain radar, official weather warnings, floods, earthquakes, tropical cyclones, volcanoes, tsunami bulletins and space weather, all straight from official and public sources.

Your location stays on your computer. There's no account, no cloud service, and nothing runs in the background once Stormtrace is closed, unless you ask it to keep watching.

> Stormtrace is for keeping an eye on the weather, not a safety warning system. Always follow official guidance.

## What you can do with it

### ⚡ Follow lightning as it happens

Lightning comes from NOAA and EUMETSAT weather satellites, which see it from above, inside clouds as well as to the ground. In the Americas, new flashes appear in under a minute with a bright burst and spreading rings. Each dot is a small storm area: the more flashes, the larger the dot. Dots are coloured by age in your theme's colours: its yellow for the last five minutes, its accent for the last hour, and a muted shade for older ones. Switch between the live view and the last hour, six hours or 24 hours, and jump straight to the busiest storm with **Show busiest**.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/regional-map.png" alt="Zoomed in on an active storm, with dots sized by flashes and coloured by age"></td>
    <td width="50%"><img src="docs/screenshots/strike-details.png" alt="Details for one storm area, including its flashes, time, coordinates and accuracy"></td>
  </tr>
  <tr>
    <td align="center"><sub>Zoom straight into the busiest storm</sub></td>
    <td align="center"><sub>Every storm area has its own details</sub></td>
  </tr>
</table>

### 🔔 Know when it's getting close

Set your location once, choose an alert radius between 5 and 50 miles, and turn on **Desktop alerts**. Stormtrace will let you know when lightning is seen inside that circle, at most once every two minutes. The sidebar keeps a running count and shows roughly how far away the closest lightning was. If a satellite stops sending data, the sidebar and the status line say so instead of showing a quiet sky. In Europe, Africa and the Middle East, lightning reaches Stormtrace 5 to 15 minutes after it happens.

**Is it coming your way?** Under **Alerts near you**, Stormtrace follows the storms around you from their lightning and says when one is heading for you, roughly when it could arrive, or that it is moving away. Switch on **Rain timing** and it also reads the radar every ten minutes to estimate when rain may start or stop. Both give a range of times, never an exact one, and both are Stormtrace's own estimates, not official forecasts. Many storms form on the spot, so hearing nothing doesn't mean nothing is coming. Tick **Storms heading your way** to get an alert as well. Your location never leaves your computer for any of this.

You can also ask to hear about **severe weather warnings** covering your location in the UK, the US, Canada and most of Europe, **England flood warnings** for your area, and **earthquakes** above a chosen size within a chosen distance. Each alert copies the official information once per update and links you back to the source.

While Stormtrace is running, on any workspace, the storm icon in your Omarchy bar keeps watch: it turns into a bolt while lightning is inside your radius and shows an alert symbol when a hazard affects you. It's dimmed when Stormtrace isn't running.

Click the icon for a small card with the closest lightning, a storm or rain on its way, any warnings that affect you and when they were last checked. **Open Stormtrace** in the card, or a right click on the icon, opens the window.

Closing the window normally stops Stormtrace and its alerts. Switch on **Keep watching when closed** and a small local service carries on checking for you, using far less memory than the window. What it sees is on the map when you open Stormtrace again. To stop it, choose **Stop watching** in the card, or **Exit** in the window (`Ctrl+Q`).

![The Alerts near you panel with an alert radius around a monitoring point, desktop alerts, rain timing, and alerts for storms, weather warnings, floods and earthquakes](docs/screenshots/activity-monitoring.png)

### 🌧️ See the rain

Turn on **Radar** to see the last three hours of radar for the UK, Europe, the US and Canada. Press **Play** to watch the weather move, or scrub through the frames yourself.

- **UK and Europe:** rainfall rate from the Met Office and EUMETNET, every 15 minutes.
- **United States:** radar reflectivity from NOAA for the contiguous states, Alaska, Hawaii, the Caribbean and Guam, every couple of minutes. Switch to **precipitation type** to tell rain, snow and hail apart.
- **Canada:** rain and snowfall rates from Environment and Climate Change Canada, every 6 minutes. Its **precipitation type** goes further, picking out mixed rain and snow and freezing rain by intensity. Areas outside radar coverage are hatched, so a clear patch inside coverage means the radar sees nothing falling.

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/radar.png" alt="UK rain radar with the radar panel open"></td>
    <td width="33%"><img src="docs/screenshots/precipitation-type.png" alt="US precipitation type showing rain, snow and hail categories"></td>
    <td width="33%"><img src="docs/screenshots/precipitation-type-canada.png" alt="Canadian precipitation type showing snow, mixed rain and snow and rain bands over the Prairies, with areas outside radar coverage hatched"></td>
  </tr>
  <tr>
    <td align="center"><sub>UK rainfall from the Met Office</sub></td>
    <td align="center"><sub>US rain, snow and hail from NOAA</sub></td>
    <td align="center"><sub>Canadian snow, mixed and freezing rain from Environment Canada</sub></td>
  </tr>
</table>

### 🌍 Keep an eye on the wider world

The **Hazards** buttons along the top open each view. A small square on each button shows how its last check went: cyan for up to date, yellow while checking or showing saved data, red if the source couldn't be reached.

| View | What you'll see | Source |
| --- | --- | --- |
| **Weather warnings** | Official warnings in their own colours for the UK, the US, Canada and most of Europe, with a warning map for each | Met Office, US National Weather Service, Environment and Climate Change Canada, EUMETNET – MeteoAlarm |
| **Floods** | Live flood alerts and warnings for England, with links for Wales, Scotland and Northern Ireland | Environment Agency |
| **Earthquakes** | The past day of earthquakes worldwide, with estimated shaking where USGS publishes it | USGS |
| **Cyclones** | Active tropical storms in the Atlantic and eastern and central Pacific | NOAA NHC |
| **Volcanoes** | US volcano alerts, shown on the map in their official aviation colour, and weekly global activity reports | USGS, Smithsonian |
| **Tsunami bulletins** | The latest bulletins from the US tsunami warning centres | NOAA |
| **Space weather** | Current conditions, forecasts and recent alerts | NOAA SWPC |

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/weather-warnings.png" alt="Met Office weather warnings for snow and ice in Scotland, each with a Show on map button"></td>
    <td width="50%"><img src="docs/screenshots/warning-map.png" alt="The UK warning map with a yellow snow and ice warning open: when it starts, its period in UK local time, popup size buttons and a collapsible What to expect section, beside severity filters and the list of affected areas"></td>
  </tr>
  <tr>
    <td align="center"><sub>UK warnings in their official colours</sub></td>
    <td align="center"><sub>Open any warning on the map, or filter by severity</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/earthquakes.png" alt="Earthquakes of magnitude 4.5 and above from the past day"></td>
    <td width="50%"><img src="docs/screenshots/cyclones.png" alt="Tropical storms Josephine (Atlantic) and Vance (eastern Pacific) in the cyclones view"></td>
  </tr>
  <tr>
    <td align="center"><sub>Filter earthquakes by time and size</sub></td>
    <td align="center"><sub>Follow active tropical storms</sub></td>
  </tr>
</table>

Use **Layers** in the top-left corner of the map to add flood areas or earthquakes to the map itself, and **Show on map** in a list to jump to one event. Every view says where its information comes from, when it last checked, and whether anything is delayed or unavailable.

![A magnitude 5.3 earthquake in the South Sandwich Islands region shown on the map with its details open](docs/screenshots/earthquake-map.png)

### 🎨 Make it yours

Stormtrace follows your Omarchy theme automatically, or you can pick your own colours. Prefer light or dark regardless of your theme? Choose **Light** or **Dark** under **Light or dark**: Stormtrace builds a matching version of your Omarchy theme that keeps its accent colours. **Appearance** also has larger text sizes, a choice of UK or local time, and map brightness and shading. Strike-age colours come from your theme, but Stormtrace switches to a fixed yellow, orange and crimson set if a theme's colours are too close to tell apart. Official warning colours never change, so they always mean the same thing.

![The Appearance panel with Omarchy or custom colours, the Light or dark choice, the palette and map settings](docs/screenshots/appearance-controls.png)

<sub>Screenshots show live data captured between 26 and 29 December 2026; the tropical storms are from October 2026.</sub>

## Install

Stormtrace runs as an Omarchy plugin. First install the native runtime:

```bash
omarchy pkg add python-gobject gtk3 webkit2gtk-4.1 geoclue
```

Then add and enable Stormtrace:

```bash
omarchy plugin add https://github.com/Ashcutus/Stormtrace.git --enable
```

A storm icon appears on the right of your bar. Click it to open Stormtrace; click it again to bring the window back to the front.

Want it in the app launcher (`SUPER + SPACE`) too? Run:

```bash
~/.config/omarchy/plugins/stormtrace.lightning/install-omarchy.sh
```

No `sudo` is needed, and nothing runs at boot. The small local service starts when you open Stormtrace and stops when you exit.

## Getting started

1. **Set your location.** On a new install a short welcome walks you through this. Otherwise click **Set location** at the top (or press `G`). On a wired connection, or if you'd rather not share your position, use **Pick on map** or **Enter coordinates** in the sidebar instead. If only a rough position is available, Stormtrace shows how rough it is and lets you decide.
2. **Choose your alerts.** Pick a radius, turn on **Desktop alerts**, and tick any hazards you'd like to hear about.
3. **Explore.** Try the **Hazards** buttons, turn on **Radar**, or press `?` to see every keyboard shortcut.

![The first-run welcome, with Locate me, Pick on map and Explore first](docs/screenshots/welcome.png)

The welcome appears once on a new install. If you already have saved settings, you won't see it.

### UK weather warnings: full details

UK weather warnings work straight away using the Met Office's public summaries. For the full warning text, affected areas, validity times, saved history and a highlight when your location is inside a warning, add a free Met Office Weather DataHub key to the app's `.env`:

```dotenv
METOFFICE_WARNINGS_API_KEY=your_subscription_key
```

Restart Stormtrace afterwards. The [warnings guide](docs/warnings.md#setup) walks you through getting a key.

### Radar

US and Canadian radar work out of the box. UK and European rainfall need a small decoder on your computer: when you first choose them, press **Set up UK and Europe radar** in the radar panel and Stormtrace installs it for you (about 40 MB, a few minutes). No radar account or key is needed. The [radar guide](docs/radar.md#setup) has the manual steps if you prefer.

UK and European frames arrive every 15 minutes (the Met Office can be up to 20 minutes behind), Canadian frames every 6 minutes, and US frames about every two minutes. US radar shows reflectivity (dBZ) while the UK, Europe and Canada show rainfall rate (mm/h), and Canadian snowfall is in cm/h, so their colours mean different things. Elsewhere a clear patch can mean dry weather or simply no radar coverage; Canadian radar hatches areas outside coverage so you can tell them apart.

US precipitation type is a NOAA classification that uses weather models as well as radar. It has no category for sleet or freezing rain, and it can miss some snow. Canadian precipitation type from Environment and Climate Change Canada combines radar with model surface temperature and does include mixed rain and snow and freezing rain. The UK and Europe don't publish precipitation type yet.

## Keyboard shortcuts

| Key | What it does |
| --- | --- |
| `/` | Search for a place or coordinates |
| `L` | Switch to the live lightning view |
| `G` | Find my location |
| `N` | Turn desktop alerts on or off |
| `P` | Pause or resume lightning |
| `R` | Reconnect the lightning feed |
| `+` / `−` | Zoom the map |
| `Esc` | Close a dialog, or stop picking a point on the map |
| `?` | Show all shortcuts |
| `F11` | Toggle fullscreen |
| `Ctrl+Q` | Quit Stormtrace |

Shortcuts pause while a dialog is open or you're typing. On narrow windows, the **Map** and **Lightning & location** tabs switch between the map and the sidebar.

## Your privacy

- Your location, alert settings, appearance and lightning history stay on your computer.
- Distances and alerts are worked out locally. Your location is never sent to any hazard source.
- The map downloads tiles from OpenFreeMap or OpenStreetMap, place searches go to OpenStreetMap Nominatim, and automatic location uses your system's location service.
- Lightning is downloaded straight from NOAA's public archive and EUMETSAT's public map service. They see which satellite files you ask for, never your location.
- Now and then the local service compares your computer's clock with the time in an answer from the same NOAA archive, so that a wrong clock does not cost you an alert. Nothing is sent along.
- The lightning archive keeps up to 24 hours: five-minute detail for the last hour or so, then hourly summaries.
- The local service only listens on `127.0.0.1` and stops when you quit.

## Where the data comes from

Lightning comes from three weather satellites. Stormtrace downloads only the ones that watch your map or your location.

| Where | Satellite | Delay | Detail |
| --- | --- | --- | --- |
| The Americas and nearby oceans | NOAA GOES-19 and GOES-18 | Under a minute | Every flash |
| Europe, Africa, the Middle East and the eastern Atlantic | EUMETSAT Meteosat | 5 to 15 minutes | Flashes counted over five minutes; the count is the least that was seen |
| Most of Asia, Australia, the western Pacific and the far north and south | None that is free to use | | No lightning or lightning alerts |

Positions are accurate to about 10 km. Watching the Americas downloads up to about 100 MB an hour; Europe and Africa take about 2 MB an hour. Pausing lightning, or moving the map elsewhere, stops the downloads that aren't needed.

Contains NOAA GOES-R data, and modified EUMETSAT Meteosat data ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Neither organisation endorses Stormtrace.

Versions before 2.0 used a volunteer lightning network whose terms do not allow this use. Stormtrace no longer contacts it, and deletes what it had saved from it.

A new install builds up its lightning history as it runs. To load earlier history, add a `LIGHTNING_API_KEY` to `.env` (copy `.env.example` to start) and restart. The key stays on your local server, and your plan needs to cover the history you ask for.

Every other source has its own coverage and limits, explained in its guide. Everything arrives over the internet on a best-effort basis, so for decisions about your safety, check the official source and your local authorities.

- [NOAA GOES open data](https://registry.opendata.aws/noaa-goes/)
- [EUMETSAT data policy](https://www-cdn.eumetsat.int/files/2026-01/45173%20-%20Data_Policy.pdf)
- [Optional Lightning API documentation](https://lightningapi.dev/docs)
- [OpenStreetMap copyright](https://www.openstreetmap.org/copyright)

## Updating and removing

To see whether there's a new version, open **About** and select **Check for updates**. Stormtrace only checks; it never downloads or installs anything by itself.

To update:

```bash
omarchy plugin update stormtrace.lightning --yes
```

Then close and reopen Stormtrace.

To remove it:

```bash
~/.config/omarchy/plugins/stormtrace.lightning/uninstall-omarchy.sh
omarchy plugin remove stormtrace.lightning
```

## Troubleshooting

**Stormtrace won't open.** Check the local service and native runtime:

```bash
curl http://127.0.0.1:4177/api/health
systemctl --user status stormtrace-receiver.service
journalctl --user -u stormtrace-receiver.service
python3 -c 'import gi; gi.require_version("Gtk", "3.0"); gi.require_version("WebKit2", "4.1"); from gi.repository import Gtk, WebKit2'
```

If the last line reports that `WebKit2` is not available, an Omarchy update has removed the web view as unused. Put it back with `omarchy pkg add webkit2gtk-4.1`; installed that way, it stays.

If a crash left the service running, stop it with:

```bash
~/.config/omarchy/plugins/stormtrace.lightning/start-app.sh --stop
```

**The map is blank or there is no lightning.** The map and lightning need a network connection, and some parts of the world have no free lightning satellite (see [Where the data comes from](#where-the-data-comes-from)). Press `R` to reconnect. The demo (see below) is a quick way to check the app itself is working.

**The longer time windows are empty.** The 24-hour archive starts filling the first time you run Stormtrace. Earlier history needs the optional Lightning API key described above.

**Theme colours don't update.** Choose **Omarchy** in Appearance. Stormtrace checks for theme changes every five seconds and whenever the window regains focus.

**Radar says it needs setting up.** See [radar troubleshooting](docs/radar.md#troubleshooting).

## Contributing

Stormtrace has no npm runtime dependencies. Node.js 20+ runs the local server when it's available, with Python 3 as a fallback.

```bash
./start.sh        # start the local server
./start-app.sh    # open the native window
```

To try it without live data, open `http://127.0.0.1:4177/?demo=1`. The demo uses simulated lightning and turns off radar and other live sources.

Before committing, run:

```bash
npm ci
npm run check
npm test
bash -n start.sh start-app.sh install-omarchy.sh uninstall-omarchy.sh
git diff --check
omarchy plugin validate .
```

The tests are deterministic and need neither a desktop session nor live feeds, so they don't replace trying it in the real desktop.

Start with the [documentation index](docs/README.md), then the [architecture guide](docs/architecture.md) and [provider guide](docs/providers.md). There are optional [soak diagnostics](docs/diagnostics.md) for long-running tests, and releases follow the [publishing checklist](PUBLISHING.md).

## Licence

Stormtrace is released under the [MIT Licence](LICENSE). The data keeps the terms of its sources, which are listed in the [provider guide](docs/providers.md) and the [hazard guide](docs/hazards.md). Smithsonian volcano reports, for example, are for non-commercial use only.
