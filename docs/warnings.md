# Weather warnings

Open **Weather warnings** from **Hazards**. Choose **Country or region** to see warnings for the United Kingdom, the United States, Canada or a participating MeteoAlarm country. Stormtrace remembers your choice. The first time, it uses your saved monitoring point when it falls in a supported region and starts with the United Kingdom otherwise.

## United States, Canada and Europe

The list puts the most serious warnings first, then the newest at each level. Filter by event or place. Use **Show 100 more** to see the next set. Open **Warning text and instructions** for the full text supplied by the source. Issue and validity times use the time zone selected in **Appearance**. Stormtrace does not save history for these regions.

The **Warning map** uses the same country selection. Select a level to show or hide its areas. Select an area or a button beside the map to read its warning. Stormtrace sets the map colours for US warning levels. Canadian and MeteoAlarm warnings use the colour that was published.

The US National Weather Service publishes alert text and areas through separate feeds. A warning without a matching area still appears in the list. The area feed can fail or be empty for a moment: the warnings stay, areas that are already known are kept, and the view says **Partial coverage** until the next check, a minute later. An alert for your location needs the area of the warning. Data Source: Environment and Climate Change Canada. Canadian alerts are shown in English for each warning region. An incomplete Canadian response is shown as a retrieval failure.

EUMETNET – MeteoAlarm provides warnings for participating countries. Some map areas need a boundary file that Stormtrace downloads and stores on this device. Warnings remain in the list while the file is unavailable. The feed leaves out some yellow warnings that start more than about a day ahead.

Time delays between this website and the www.meteoalarm.org website are possible. For the most up-to-date awareness information as published by the participating National Meteorological and Hydrological Services, please refer to www.meteoalarm.org.

Use the official source for current advice. [US National Weather Service](https://www.weather.gov/) · [Environment and Climate Change Canada](https://weather.gc.ca/warnings/index_e.html) · [MeteoAlarm](https://meteoalarm.org)

## United Kingdom

Stormtrace shows public Met Office summaries without setup. Add a free Weather DataHub key for full warning details.

Warnings are optional. You don't need a key to use the lightning viewer or any other view. Demo mode does not retrieve live warnings.

### Without a key: public summaries

Open **Weather warnings** from the **Hazards** buttons. Without a key, Stormtrace retrieves the official Met Office UK warnings RSS feed and refreshes it every five minutes while the view is open.

Each summary shows the warning title, the summary text, its official colour (yellow, amber or red) and a link to the full warning on the Met Office website. Select a summary, or its **Show on map** button, to open the warning map focused on the matching area. The two Met Office services share no warning ID, so Stormtrace matches them by colour, weather type and the places each lists. If the map service has no matching area yet, the map opens and says so.

The RSS feed is a summary only. It does not include:

- warning areas (polygons), so Stormtrace cannot tell you whether your saved monitoring point is affected
- per-warning issue and expiry times
- full advice and update reasons

![Met Office weather warnings for snow and ice in Scotland, each with a Show on map button](screenshots/weather-warnings.png)

Summaries are not kept in local history. A warning disappearing from the feed does not mean it was cancelled. Always open the official warning for timing and advice.

### With a key: full DataHub warnings

<a id="setup"></a>

#### Setup

1. Create a [Weather DataHub](https://datahub.metoffice.gov.uk/docs/g/category/warnings/overview) account, subscribe to the warnings product and generate its API key. Review the product terms first. Stormtrace does not create accounts or accept terms for you.
2. Open the installed Stormtrace folder (normally `~/.config/omarchy/plugins/stormtrace.lightning`) and add this line to its `.env` file. Keep any existing lines, such as a lightning key. Don't put quotes around the value:

   ```dotenv
   METOFFICE_WARNINGS_API_KEY=your_subscription_key
   ```

   Keep the key private. `.env` is ignored by Git, and Stormtrace's local server never sends the key to the browser or serves the file. An environment variable with the same name takes precedence.
3. Exit Stormtrace and open it again so the local server reads the key.

#### What you get

With a valid key, the view refreshes once a minute while it is open and visible. Each warning shows:

- its official colour, weather types, headline and full "what to expect" text
- affected regions and sub-regions
- further details, advice and update reasons when the Met Office supplies them
- the validity period first and most prominently: whether the warning is in force now, starts soon or has ended, then its start and end in UK local time
- issue, update and validity times in UK local time (always, whatever the **Appearance** time setting)
- a highlight when your saved monitoring point is inside the warning area

Warning colours always follow the official Met Office colours, whatever theme you use. Cancelled and expired warnings are not shown as current.

If retrieval fails, Stormtrace keeps the last warnings it received and labels them as cached. A successful empty feed is shown differently from a failed check. An empty feed is not an all-clear. Use **Met Office warnings** for current information.

#### Saved history

**Saved history** lists the warning versions Stormtrace has seen, including updates, cancellations and expiries. History is kept on this device for up to 90 days, with a limit of 5,000 warnings.

This is not a complete archive. The Met Office keeps change records for about 24 hours, so changes that happen while Stormtrace is closed or offline can be missed. Clearing browser storage removes the history.

### UK warning map

Choose **Warning map** inside Weather warnings to see current warning areas on a dedicated UK map. It needs no key.

![The UK warning map with a yellow snow and ice warning open: when it starts, its period in UK local time, popup size buttons and a collapsible What to expect section, beside severity filters and the list of affected areas](screenshots/warning-map.png)

The map uses a public, Met Office-linked Esri beta service under the NSWWS Open Licence. The Met Office does not support that service's API, and it can lag behind the official website. Expired areas are left out, and future warnings stay visible. Select an area or its label to open the full warning; its popup leads with the same validity period. **Auto** sizes the popup to its text; **S**, **M** and **L** keep it at one width instead. The choice is remembered. **What to expect** starts open and **Further details** stays folded away until you need it; a popup too long for the map scrolls as one. Each entry in the side list carries its official warning colour; hover over or focus an entry to highlight its area on the map, and hover over an area to highlight its entry. Select the Yellow, Amber or Red key to hide or show that level on the map and in the list; each shows how many areas it has.

Warning areas are kept separate from lightning, radar and other weather layers, as the Met Office style guide requires, so they never appear on the main map.

## Limitations

- This view sends no notifications itself. To hear about severe warnings for your location, tick them under **Also alert me about** in **Alerts near you**; that needs no key. See [Alerts near you](interface.md#alerts-near-you).
- Relevance only describes your saved monitoring point, not your actual position or its uncertainty.
- Internet delivery is best effort. For decisions about your safety, use the official warning service for your region.
