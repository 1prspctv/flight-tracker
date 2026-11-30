# flight-tracker

Overhead: a live flight tracker. Enter an address, pick a radius, and see every aircraft broadcasting ADS-B within it, with a summary list, a detail view per aircraft, and links to live ATC audio for the nearest airports on LiveATC.net.

Single-file page (`index.html`), served by GitHub Pages. Data from free community ADS-B feeds: airplanes.live, with adsb.lol and adsb.fi as fallbacks (about 1 request per second allowed; the page asks every 10 seconds). Address search by OpenStreetMap Nominatim, airports from OurAirports, map tiles from CARTO and OpenStreetMap. Not for navigation.
