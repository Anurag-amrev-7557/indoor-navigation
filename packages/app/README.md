# IndoorNav PWA (`packages/app`)

Phone-first indoor navigation PWA (default view) plus the raw sensor recorder (`#recorder`).

## Privacy

**No data leaves your device.** All map parsing, graph building, routing, QR decoding, and particle-filter positioning run 100% locally on your phone. Recorded session logs contain motion sensor data and are stored only in local IndexedDB until you export or delete them.

## Why HTTPS Is Required

Browsers restrict `DeviceMotionEvent`, `DeviceOrientationEvent`, `getUserMedia` (camera QR scanning), and `Screen Wake Lock` to **secure contexts** (`https://` or `http://localhost`).

## Testing on a Real Phone

- **Local HTTPS**: `pnpm --filter @indoor-nav/app dev` (uses `@vitejs/plugin-basic-ssl` on port `5173`).
- **HTTPS Tunnel**: `cloudflared tunnel --url https://localhost:5173 --no-tls-verify`.
- **Static HTTPS (GitHub Pages / Netlify)**:
  ```bash
  pnpm --filter @indoor-nav/core build
  pnpm --filter @indoor-nav/app build
  ```
  Deploy `packages/app/dist/`. Asset paths and `sw.js` use relative `./` URLs so it works under a GitHub Pages subpath.

## Airplane-Mode Offline Test

1. Open the deployed HTTPS URL on your phone once while online.
2. Tap **Load Sample Building** (or import your own `.json` map) so the `VenueMap` and `RoutingGraph` are cached in IndexedDB.
3. Enable **Airplane Mode** on your phone and reload the page.
4. Verify the app shell loads from `sw.js`, the map renders offline, QR scanning (`jsQR`) localizes you, and turn-by-turn routing works with zero network requests.
