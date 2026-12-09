# IndoorNav Sensor Recorder (`packages/app`)

Minimal Vite + TypeScript PWA for recording real phone IMU/compass walks in NDJSON (`2.0.0`) format for offline evaluation with `@indoor-nav/tools`.

## Why HTTPS Is Required

Browsers restrict `DeviceMotionEvent`, `DeviceOrientationEvent`, and `Screen Wake Lock` to **secure contexts** (`https://` or `http://localhost`). When opening the app on a phone over your local network, plain `http://192.168.x.x` will silently withhold sensor events.

## Option A: Local HTTPS (Same Wi-Fi)

1. Start the Vite dev server (configured with `@vitejs/plugin-basic-ssl` and `--host`):
   ```bash
   pnpm --filter @indoor-nav/app dev
   ```
2. Open `https://<your-laptop-lan-ip>:5173` on your phone.
3. Accept the self-signed certificate warning once, then tap **Enable sensors**.

## Option B: HTTPS Tunnel (No Certificate Warning)

Use a tunnel such as Cloudflare Tunnel or ngrok pointing at the local dev server:

```bash
cloudflared tunnel --url https://localhost:5173 --no-tls-verify
```

Open the generated `https://*.trycloudflare.com` URL on your phone.

## Option C: Deploy to a Static HTTPS Host (GitHub Pages / Netlify)

Build the static bundle:

```bash
pnpm --filter @indoor-nav/core build
pnpm --filter @indoor-nav/app build
```

Deploy `packages/app/dist/` to any static HTTPS host:

- **Netlify**: drag-and-drop `packages/app/dist/` in the Netlify dashboard, or run `netlify deploy --prod --dir=packages/app/dist`.
- **GitHub Pages**: publish `packages/app/dist/` to `gh-pages` (setting `base` in `vite.config.ts` if hosted under a repo subpath).

## Recording Protocol

1. Load your venue map `.json` and enter your phone model.
2. Tap **Enable sensors** (grants iOS motion/orientation permission).
3. Hold the phone roughly flat in front of you and tap **Hold still 3s & Start** (keep still for the 3 s gravity & gyro-bias calibration).
4. Tap **Anchor scan** when scanning a starting QR marker.
5. Walk naturally; at each ground-truth **Checkpoint**, pause still for ~2 seconds on the marker before tapping **Checkpoint (POI)**.
6. Tap **Stop** and export/share the `.ndjson` file for offline evaluation via `eval-log`.
