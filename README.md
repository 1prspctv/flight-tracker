# flight-tracker

Overhead: a live flight tracker. Enter an address, pick a radius, and see every aircraft broadcasting ADS-B within it, with a summary list, a detail view per aircraft, and links to live ATC audio for the nearest airports on LiveATC.net.

## Links to a place

The page address can set where the map looks:

- `?lat=37.7126&lon=-122.2197` (or `?ll=37.7126,-122.2197`) for coordinates
- `?q=1 Airport Dr, Oakland, CA` for an address
- `?airport=SFO` for an airport by IATA or ICAO code
- Add `&r=2.5` for the radius, `&unit=nm` for nautical miles, and `&name=Home` to label the place

The address bar updates as you move the map or change the radius, so you can copy it to share or bookmark the view.

## How it's built

- `index.html` is the whole page (map, list, detail view, airport list for the ATC links).
- `api/aircraft.js` (Vercel) and `netlify/functions/aircraft.js` (Netlify) are a tiny relay. The free ADS-B feeds don't accept requests straight from a web page on another site (no CORS headers), so the page asks the relay on its own site, and the relay fetches adsb.lol, falling back to adsb.fi and airplanes.live. It only calls those fixed hosts with numeric coordinates.
- The same relay looks up every leg a callsign is known to fly, from the Virtual Radar Server standing data on GitHub (multi-leg routes such as KTPA-KBWI-KDTW, plus airport coordinates) and adsbdb.com (one route and the airline name). Many flight numbers fly several legs a day, so the page picks the leg that fits the plane right now, from its position, heading and climb or descent, and shows that leg's departure and arrival only. On the ground it has to be at one of the route's airports; if no leg fits, it shows none.
- On GitHub Pages there's no relay, so the map, address search and ATC links work but live aircraft can't load. Deploy the repo to Vercel or Netlify (free plans) to get live aircraft.

Data: adsb.lol, adsb.fi, airplanes.live (community ADS-B, about 1 request per second allowed; the page asks every 2 seconds). Routes from the Virtual Radar Server standing data and adsbdb.com. Address search by OpenStreetMap Nominatim, map by OpenStreetMap, airports from OurAirports, photos from Planespotters. Not for navigation.

## Flight alerts on Telegram (optional)

`/api/notify` sends a Telegram message when a plane comes within 0.1 to 5 miles of one address. It does nothing until it is set up.

- **How it checks:** an outside scheduler (for example cron-job.org, free) calls `/api/notify?key=<CRON_SECRET>` once a minute. Vercel's own cron runs only once a day on the free plan, so it can't do this. Each check also looks along each plane's path for the next 75 seconds, so a fast plane that crosses the circle between two checks still counts. Planes on the ground are left out.
- **Once per plane:** Upstash Redis (free tier) remembers which planes were already sent, for 30 minutes by default. It also caps alerts per hour.
- **Try it without sending:** add `&dry=1` to see what it would send.

Setup:

1. In Telegram, message @BotFather, send `/newbot`, and copy the token it gives you.
2. Open your new bot and press Start.
3. Add the variables below in Vercel (leave out `TELEGRAM_CHAT_ID` for now) and redeploy.
4. Open `/api/notify?key=<CRON_SECRET>&setup=chats` to see your chat ID, add it as `TELEGRAM_CHAT_ID`, and redeploy.
5. Open `/api/notify?key=<CRON_SECRET>&setup=test` for one test message, then `&dry=1` to see what a check would send.
6. Make a cron-job.org job that opens `/api/notify?key=<CRON_SECRET>` every minute.

| Name | What it is |
| --- | --- |
| `CRON_SECRET` | Any long random string. Calls without it are refused. |
| `NOTIFY_ADDRESS` | The address to watch (or set `NOTIFY_LAT` and `NOTIFY_LON` instead). |
| `NOTIFY_RADIUS_MI` | 0.1 to 5 miles in 0.1-mile steps (for example 1.5), default 3. |
| `TELEGRAM_BOT_TOKEN` | From @BotFather. |
| `TELEGRAM_CHAT_ID` | From step 4. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | From Upstash (Vercel's Upstash integration adds them as `KV_REST_API_URL` and `KV_REST_API_TOKEN`, which also work). |
| `NOTIFY_MAX_PER_HOUR` | Optional, default 10. |
| `NOTIFY_REPEAT_MIN` | Optional, minutes before the same plane can be sent again, default 30. |

Changing a variable takes effect on the next deployment (Vercel: Deployments, then Redeploy).
