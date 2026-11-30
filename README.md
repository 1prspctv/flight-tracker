# flight-tracker

Overhead: a live flight tracker. Enter an address, pick a radius, and see every aircraft broadcasting ADS-B within it, with a summary list, a detail view per aircraft, and links to live ATC audio for the nearest airports on LiveATC.net.

## How it's built

- `index.html` is the whole page (map, list, detail view, airport list for the ATC links).
- `api/aircraft.js` (Vercel) and `netlify/functions/aircraft.js` (Netlify) are a tiny relay. The free ADS-B feeds don't accept requests straight from a web page on another site (no CORS headers), so the page asks the relay on its own site, and the relay fetches adsb.lol, falling back to adsb.fi and airplanes.live. It only calls those fixed hosts with numeric coordinates.
- The same relay looks up every leg a callsign is known to fly, from the Virtual Radar Server standing data on GitHub (multi-leg routes such as KTPA-KBWI-KDTW, plus airport coordinates) and adsbdb.com (one route and the airline name). Many flight numbers fly several legs a day, so the page picks the leg that fits the plane right now, from its position, heading and climb or descent, and shows that leg's departure and arrival only. On the ground it has to be at one of the route's airports; if no leg fits, it shows none.
- On GitHub Pages there's no relay, so the map, address search and ATC links work but live aircraft can't load. Deploy the repo to Vercel or Netlify (free plans) to get live aircraft.

Data: adsb.lol, adsb.fi, airplanes.live (community ADS-B, about 1 request per second allowed; the page asks every 2 seconds). Routes from the Virtual Radar Server standing data and adsbdb.com. Address search by OpenStreetMap Nominatim, map by OpenStreetMap, airports from OurAirports, photos from Planespotters. Not for navigation.

## Text alerts (optional)

`/api/notify` sends a text when a plane comes within 1 to 5 miles of one address. It does nothing until it is set up.

- **How it checks:** an outside scheduler (for example cron-job.org, free) calls `/api/notify?key=<CRON_SECRET>` once a minute. Vercel's own cron runs only once a day on the free plan, so it can't do this. Each check also looks along each plane's path for the next 75 seconds, so a fast plane that crosses the circle between two checks still counts. Planes on the ground are left out.
- **Once per plane:** Upstash Redis (free tier) remembers which planes were texted, for 30 minutes by default. It also caps texts per hour.
- **Texting:** Textbelt (prepaid credits, no phone-number registration) or Twilio.
- **Try it without texting:** add `&dry=1` to see what it would send.

Vercel environment variables:

| Name | What it is |
| --- | --- |
| `CRON_SECRET` | Any long random string. The scheduler sends it as `?key=`; without it the endpoint refuses. |
| `NOTIFY_ADDRESS` | The address to watch (or set `NOTIFY_LAT` and `NOTIFY_LON` instead). |
| `NOTIFY_RADIUS_MI` | 1 to 5, default 3. |
| `NOTIFY_TO` | The phone number to text. |
| `TEXTBELT_KEY` | Textbelt key. Or `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM` for Twilio. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | From Upstash (Vercel's Upstash integration adds them as `KV_REST_API_URL` and `KV_REST_API_TOKEN`, which also work). |
| `NOTIFY_MAX_PER_HOUR` | Optional, default 10. |
| `NOTIFY_REPEAT_MIN` | Optional, minutes before the same plane can be texted again, default 30. |

Changing a variable takes effect on the next deployment (Vercel: Deployments, then Redeploy).
