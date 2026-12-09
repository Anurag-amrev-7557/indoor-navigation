# Indoor Navigation

Building-agnostic indoor navigation system (malls, airports, campuses) using floor-plan maps, printed QR-code anchors, and phone IMU/compass sensors—zero installed hardware required.

## Architecture

```mermaid
flowchart LR
  Author["packages/author<br/>(Map Authoring Tool)"] -->|VenueMap JSON| Schema["packages/core<br/>Schema & Validator"]
  Schema --> Router["packages/core<br/>Visibility Graph & A*"]
  Schema --> PF["packages/core<br/>Map-Constrained Particle Filter"]
  Router --> Nav["packages/app<br/>Navigation PWA"]
  PF --> Nav
  Nav -->|NDJSON Logs| Eval["packages/tools<br/>eval-log / field-report / tune"]
  Rec["packages/app (#recorder)<br/>Sensor Recorder"] -->|NDJSON Logs| Eval
```

## Monorepo Packages

| Package                                                                                 | Purpose                                                                                                                                                                                                                                                                              |
| :-------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/core`](file:///Users/anurag/Downloads/Indoor%20Navigation/packages/core)     | Pure TypeScript map schema (`zod`), structural/spatial validator, visibility-graph A* router, turn-by-turn instructions, `StepDetector`, `HeadingEstimator`, `PositioningEngine` (particle filter), `NavSession`, simulator, and NDJSON replayer. Zero browser/Node APIs.            |
| [`packages/author`](file:///Users/anurag/Downloads/Indoor%20Navigation/packages/author) | Canvas-based web map authoring tool: floor-plan scale calibration, walkable polygons & holes, vertex/edge snapping & edge splitting, auto-connected doors, multi-level connectors, POIs, QR anchors with facing handles, printable A4 QR sheets, live validation, and route preview. |
| [`packages/app`](file:///Users/anurag/Downloads/Indoor%20Navigation/packages/app)       | Offline-first Vite PWA (`jsQR` camera scanner, `NavSession`, y-up map canvas, IndexedDB map/graph cache, Service Worker) plus `#recorder` mode for raw IMU logging.                                                                                                                  |
| [`packages/tools`](file:///Users/anurag/Downloads/Indoor%20Navigation/packages/tools)   | Node CLI suite: `summarize-log` (map-free sensor diagnostics), `eval-log` (single-run ablation + CSV/SVG), `field-report` (multi-run Markdown report + `--anonymize`), and `tune` (LOO / 5-fold CV parameter search).                                                                |

## Simulated Ablation Benchmark (201-Room, 3-Floor Venue)

400 particles, median position error across low / medium / high sensor noise (including gyro bias drift and $\pm 20\text{–}40^\circ$ magnetic-disturbance stretches):

| Noise Profile | PDR Only | PDR + Map | PDR + Map + QR (40 m) |
| :------------ | :------: | :-------: | :-------------------: |
| `low`         |  4.00 m  |  2.35 m   |      **0.95 m**       |
| `medium`      |  6.28 m  |  3.06 m   |      **1.34 m**       |
| `high`        | 10.92 m  |  5.10 m   |      **1.38 m**       |

- **Per-step filter update**: ~`0.34 ms/step` (target: `< 5 ms`)
- **Graph build (1,995 nodes)**: ~`0.35–0.50 s`, median route time ~`3–4 ms`
- **Map-constrained wall crossings**: `0`

_(Real-world field results and mapping-time metrics will be added here after the 15-route pilot evaluation.)_

## Known Limitations (v1)

- **Carry mode**: Assumes the phone is held roughly steady in front of the user; pocket and swinging-arm carry modes are out of scope.
- **Escalators**: Modeled as bidirectional vertical connectors in the routing graph.
- **Openings**: Every `Opening` requires two interior `WalkablePolygon` IDs (`connects: [idA, idB]`); openings to the exterior are not represented.
- **Floor transitions**: Level changes require manual user confirmation (`"I arrived on Level X"`); barometer-based floor detection is not included.

## Privacy

**No data leaves the user's device.** Map parsing, graph construction, routing, QR decoding, and particle-filter positioning execute 100% locally in the browser. Session logs contain motion sensor data and are stored only in local IndexedDB until explicitly exported or deleted by the user.

## Quick Start

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm format:check
```

- **Run Map Author**: `pnpm --filter @indoor-nav/author dev`
- **Run Navigation PWA**: `pnpm --filter @indoor-nav/app dev` (HTTPS for phone sensors; append `#recorder` for raw sensor recording)
- **Evaluate Field Logs**:
  ```bash
  node packages/tools/dist/summarize-log-cli.js <walk.ndjson>
  node packages/tools/dist/field-report-cli.js <dir-of-logs> <map.json> --out reports/report.md --anonymize
  ```
