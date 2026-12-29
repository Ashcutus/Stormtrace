# Rain fixtures

`pictures.json` holds small squares (240 km across, 4 km cells) cut from past radar pictures, with what the pictures after them showed at the place in the middle. Rates are reduced to the eight bands of the map legend, 0 for dry and 9 for no radar, then deflated.

- `front-arrives`, `rain-ends`, `showers-nearby`: contains Met Office radar data, © Crown copyright, CC BY-SA 4.0. Reprojected, cropped and reduced to bands; these squares are shared under the same licence.
- `europe-rain-arrives`: EUMETNET OPERA, CC BY 4.0. Reprojected, cropped and reduced to bands.
- `us-storm-arrives`: NOAA MRMS, US public domain. Reprojected, cropped and turned from reflectivity into rain rate.
