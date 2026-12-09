# IndoorNav Map Author — Manual QA Checklist

Use this checklist to verify `packages/author` end-to-end by drawing a small two-floor building from scratch.

Start the dev server:

```bash
pnpm --filter @indoor-nav/author dev
```

Open the printed URL in your browser.

---

## 1. Levels & Floor Plan Calibration

1. **Verify initial level**: Confirm `G (Ground Floor)` is selected in the **Levels** dropdown.
2. **Load Ground Floor image**: Click the file picker under **Levels** and select a floor-plan image.
   - _Expected_: Image renders semi-transparently on the canvas; status bar prompts you to calibrate scale.
3. **Calibrate scale**: Select **Calibrate Scale**, click two points of known distance (e.g., a 10 m corridor), and enter `10`.
   - _Expected_: Status bar shows `Calibrated: <x> m/px`; image resizes to metric world scale.
4. **Add First Floor**: Click **+ Level**, then **Rename** if desired (`First Floor`, `1`). Load a floor-plan image and calibrate it.
   - _Expected_: Switching between `G` and `1` updates the canvas background and entities per level.

## 2. Walkable Polygons, Holes, Snapping & Edge Split

5. **Draw Lobby & Corridor on Ground Floor**:
   - Switch to `G`, enable **Snap V/E**, select **Polygon**.
   - Click 4 corners for a Lobby (`lobby`), click near the first vertex to close.
   - Draw an adjacent Corridor (`corridor`) sharing an edge ($\ge 0.8\text{ m}$ overlap) with the Lobby using vertex/edge snapping.
   - _Expected_: Both polygons appear; green/blue snap circles appear on vertices/edges.
6. **Draw Rooms & Split Edge**:
   - Draw 2 rooms (`room`) adjacent to the Corridor.
   - Use **Select/Drag**, hover over a shared wall edge where a vertex is needed, and click **Split Edge Here**.
   - _Expected_: A new vertex is inserted collinearly on the edge; Undo (`Undo` button) removes it and `Redo` restores it.
7. **Draw a Hole**:
   - Select **Hole**, click 4 corners inside the Lobby, and close on the first vertex.
   - _Expected_: Cutout renders inside the Lobby polygon.

## 3. Openings (Doors)

8. **Draw Doors**:
   - Select **Opening**, click two points along the shared wall between Corridor and Room 1.
   - _Expected_: Orange door line appears; status confirms `Added opening between <corridor> and <room>`.
   - Try drawing an opening on an outer wall touching only 1 polygon.
   - _Expected_: Rejected with warning that openings to the outside are not supported.

## 4. Stairs & Lift (Multi-Level Connectors)

9. **Create Stairs & Lift**:
   - Select **Connector**, choose `Stairs`, uncheck **Accessible**, click inside the Ground Floor Lobby.
   - _Expected_: Purple `S` marker appears; a landing is also created on Floor 1 at the same `(x, y)`.
   - Choose `Lift`, check **Accessible**, click inside the Ground Floor Lobby.
   - Switch to `First Floor`, verify both `S` and `L` markers appear at the corresponding coordinates (and ensure Floor 1 has a walkable polygon covering them).

## 5. POIs & QR Anchors

10. **Place POIs**:
    - Select **POI**, place one POI on Ground Floor (e.g. `Cafe`) and one on First Floor (e.g. `Conference A`).
    - _Expected_: Green POI circles with labels appear on each level.
11. **Place QR Anchors & Set Facing Direction**:
    - Select **QR Anchor**, try clicking outside all polygons.
    - _Expected_: Rejected with `QR anchor must be placed inside a walkable area.`
    - Click inside the Ground Floor Lobby, accept default ID `qr-l0-1`.
    - Switch to **Select/Drag**, drag the pink handle labeled `direction user faces when scanning (toward the wall)`.
    - _Expected_: Arrow rotates smoothly; payload is `indoornav:v1:<mapId>:qr-l0-1`.
    - Click **Rename QR** while the anchor is selected.
    - _Expected_: Confirmation warning appears noting that renaming changes the printed payload.

## 6. Live Validation & Route Preview

12. **Live Validation**:
    - Temporarily place a POI outside all walkable areas, wait ~250 ms.
    - _Expected_: **Validation** panel turns red and lists `POI_OUTSIDE_WALKABLE_AREA`. Clicking the issue jumps to and highlights the POI; click **Delete** to remove it.
    - _Expected_: Validation panel turns green: `Valid VenueMap (0 issues).`
13. **Route Preview**:
    - In **Route Preview**, select the Ground Floor POI as **From** and First Floor POI as **To**, then click **Preview Route**.
    - _Expected_: Total distance (`m`), estimated time (`s`), and turn-by-turn steps appear; dashed cyan route polyline renders on both levels.

## 7. QR Sheet, Export & Reimport

14. **Print QR Sheet**:
    - Select `8 × 8 cm` (or `10`/`12`) and click **Print QR Sheet**.
    - _Expected_: Printable A4 page opens with minimum-size header (`>= 8 × 8 cm`), SVG QR code, anchor ID, level name, facing arrow, payload text, and map ID/version.
15. **Autosave, Export & Reimport**:
    - Refresh the browser tab.
    - _Expected_: Map restores from `localStorage` and floor-plan images restore from IndexedDB.
    - Click **Export VenueMap** and **Export Project**, then import the exported file via **Import JSON / Project**.
    - _Expected_: Map reimports cleanly with `0` validation issues.
