# R-Map

A map of Oslo public transport built with Mapbox GL JS. Stops and live vehicles come from Entur open data (NLOD).

## Run locally

1. Create `env.js` in the repo root. It is git-ignored.

   ```js
   window.APP_CONFIG = {
     MAPBOX_TOKEN: 'pk.your_token_here'
   };
   ```

2. Bundle the JS:

   ```bash
   esbuild app.js --bundle --outfile=app.bundle.js --format=iife
   ```

3. Serve the folder with any static server, for example `npx serve .`, and open it in a browser.

## Deploy

`.github/workflows/deploy.yml` builds and publishes the app to GitHub Pages on every push to `main`. It reads the Mapbox token from the `MAPBOX_TOKEN` repository secret.
