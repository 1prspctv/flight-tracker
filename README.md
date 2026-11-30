# flight-tracker

Overhead: a live flight tracker. Enter an address, pick a radius, and see every aircraft broadcasting ADS-B within it, with a summary list, a detail view per aircraft, and links to live ATC audio for the nearest airports on LiveATC.net.

## How it's built

- `index.html` is the whole page (map, list, detail view, airport list for the ATC links).
- `api/aircraft.js` (Vercel) and `netlify/functions/aircraft.js` (Netlify) are a tiny relay. The free ADS-B feeds don't accept requests straight from a web page on another site (no CORS headers), so the page asks the relay on its own site, and the relay fetches adsb.lol, falling back to adsb.fi and airplanes.live. It only calls those fixed hosts with numeric coordinates.
- The same relay looks up every leg a callsign is known to fly, from the Virtual Radar Server standing data on GitHub (multi-leg routes such as KTPA-KBWI-KDTW, plus airport coordinates) and adsbdb.com (one route and the airline name). Many flight numbers fly several legs a day, so the page picks the leg that fits the plane right now, from its position, heading and climb or descent, and shows that leg's departure and arrival only. On the ground it has to be at one of the route's airports; if no leg fits, it shows none.
- On GitHub Pages there's no relay, so the map, address search and ATC links work but live aircraft can't load. Deploy the repo to Vercel or Netlify (free plans) to get live aircraft.

Data: adsb.lol, adsb.fi, airplanes.live (community ADS-B, about 1 request per second allowed; the page asks every 10 seconds). Routes from the Virtual Radar Server standing data and adsbdb.com. Address search by OpenStreetMap Nominatim, map by OpenStreetMap, airports from OurAirports, photos from Planespotters. Not for navigation.
