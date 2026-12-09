import { distance, pointInPolygon, validateVenueMap } from '@indoor-nav/core';
import type {
  ConnectorDirection,
  ConnectorKind,
  Point2D,
  Route,
  VenueMap,
  WalkablePolygon,
} from '@indoor-nav/core';
import { computeRoutePreview, findEntityLocation } from './inspector.js';
import { detectOpeningConnects } from './auto-connects.js';
import { renderAuthorCanvas } from './canvas-renderer.js';
import {
  AddConnectorCommand,
  AddHoleCommand,
  AddLevelCommand,
  AddOpeningCommand,
  AddPoiCommand,
  AddQrAnchorCommand,
  AddWalkablePolygonCommand,
  CommandHistory,
  DeleteEntityCommand,
  MoveVertexCommand,
  RenameLevelCommand,
  RenameQrAnchorCommand,
  SetFloorplanCalibrationCommand,
  SetQrHeadingCommand,
  SplitEdgeCommand,
} from './commands.js';
import {
  calibrateScaleFromImagePoints,
  headingVectorOnScreen,
  metersToScreen,
  screenToMeters,
} from './coords.js';
import type { Viewport } from './coords.js';
import { loadAllFloorplansFromIdb, saveFloorplanToIdb } from './image-store.js';
import { formatQrPayload, generateQrSheetHtml } from './qr-sheet.js';
import type { QrLabelSizeCm } from './qr-sheet.js';
import { snapPoint } from './snapping.js';
import type { SnapResult } from './snapping.js';
import {
  createStarterVenueMap,
  exportProjectJson,
  exportVenueMapJson,
  importProjectJson,
  importVenueMapJson,
  loadMapFromStorage,
  saveMapToStorage,
} from './state.js';
import type { ProjectFloorplanEntry } from './state.js';

type ToolMode =
  | 'select'
  | 'calibrate'
  | 'draw-polygon'
  | 'draw-hole'
  | 'draw-opening'
  | 'place-poi'
  | 'place-connector'
  | 'place-qr';

function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`Missing #${id}`);
  return el;
}

const canvas = byId('canvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d');
if (ctx === null) throw new Error('2D context unavailable');

const undoBtn = byId('undoBtn') as HTMLButtonElement;
const redoBtn = byId('redoBtn') as HTMLButtonElement;
const deleteBtn = byId('deleteBtn') as HTMLButtonElement;
const levelSelect = byId('levelSelect') as HTMLSelectElement;
const addLevelBtn = byId('addLevelBtn') as HTMLButtonElement;
const renameLevelBtn = byId('renameLevelBtn') as HTMLButtonElement;
const floorplanInput = byId('floorplanInput') as HTMLInputElement;
const toolBar = byId('toolBar');
const snapVertEdge = byId('snapVertEdge') as HTMLInputElement;
const snapGrid = byId('snapGrid') as HTMLInputElement;
const splitEdgeBtn = byId('splitEdgeBtn') as HTMLButtonElement;
const connKind = byId('connKind') as HTMLSelectElement;
const connDirection = byId('connDirection') as HTMLSelectElement;
const connAccessible = byId('connAccessible') as HTMLInputElement;
const activeConnSelect = byId('activeConnSelect') as HTMLSelectElement;
const exportMapBtn = byId('exportMapBtn') as HTMLButtonElement;
const exportProjBtn = byId('exportProjBtn') as HTMLButtonElement;
const renameQrBtn = byId('renameQrBtn') as HTMLButtonElement;
const qrSizeSelect = byId('qrSizeSelect') as HTMLSelectElement;
const qrSheetBtn = byId('qrSheetBtn') as HTMLButtonElement;
const importInput = byId('importInput') as HTMLInputElement;
const validationSummary = byId('validationSummary');
const validationList = byId('validationList');
const routeFromSelect = byId('routeFromSelect') as HTMLSelectElement;
const routeToSelect = byId('routeToSelect') as HTMLSelectElement;
const previewRouteBtn = byId('previewRouteBtn') as HTMLButtonElement;
const clearRouteBtn = byId('clearRouteBtn') as HTMLButtonElement;
const routeSteps = byId('routeSteps');
const statusMsg = byId('statusMsg');

let map: VenueMap = loadMapFromStorage(localStorage) ?? createStarterVenueMap();
let activeLevelOrdinal = map.levels[0]?.ordinal ?? 0;
let tool: ToolMode = 'select';
const history = new CommandHistory();

let floorplans: Record<number, ProjectFloorplanEntry> = {};
const loadedImages = new Map<
  number,
  { element: HTMLImageElement; widthPx: number; heightPx: number }
>();

const viewport: Viewport = {
  panX: 10,
  panY: 5,
  pixelsPerMeter: 30,
  canvasWidth: 800,
  canvasHeight: 600,
};

let draftPoints: Point2D[] = [];
let hoverPoint: Point2D | null = null;
let lastSnap: SnapResult | null = null;
let selectedEntityId: string | null = null;
let highlightedEntityId: string | null = null;
let previewRoute: Route | null = null;
let validationTimer: number | null = null;
let pendingEdgeSplit: SnapResult | null = null;

let isPanning = false;
let panLastX = 0;
let panLastY = 0;

let draggingVertex: {
  areaId: string;
  ringType: 'outer' | 'hole';
  holeIndex: number;
  vertexIndex: number;
} | null = null;
let draggingQrHeadingId: string | null = null;

function getActiveLevel() {
  return map.levels.find((l) => l.ordinal === activeLevelOrdinal) ?? map.levels[0];
}

function setStatus(msg: string): void {
  statusMsg.textContent = msg;
}

function runValidationPanel(): void {
  const result = validateVenueMap(map);
  validationList.innerHTML = '';
  if (result.valid) {
    validationSummary.textContent = 'Valid VenueMap (0 issues).';
    validationSummary.style.color = '#4ade80';
    return;
  }
  validationSummary.textContent = `${String(result.issues.length)} validation issue(s):`;
  validationSummary.style.color = '#f87171';
  for (const issue of result.issues) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary';
    btn.style.textAlign = 'left';
    btn.textContent = `[${issue.code}] ${issue.message}`;
    btn.addEventListener('click', () => {
      if (issue.entityId !== undefined) {
        highlightedEntityId = issue.entityId;
        const loc = findEntityLocation(map, issue.entityId, issue.levelOrdinal);
        if (loc !== null) {
          activeLevelOrdinal = loc.levelOrdinal;
          viewport.panX = loc.center[0];
          viewport.panY = loc.center[1];
        }
        refreshUi();
        draw();
      }
    });
    validationList.appendChild(btn);
  }
}

function scheduleValidation(): void {
  if (validationTimer !== null) {
    window.clearTimeout(validationTimer);
  }
  validationTimer = window.setTimeout(() => {
    validationTimer = null;
    runValidationPanel();
  }, 250);
}

function commitMap(nextMap: VenueMap): void {
  map = nextMap;
  saveMapToStorage(localStorage, map);
  refreshUi();
  draw();
  scheduleValidation();
}

function runCommand(cmd: Parameters<CommandHistory['execute']>[0]): void {
  commitMap(history.execute(cmd, map));
}

function refreshUi(): void {
  undoBtn.disabled = !history.canUndo();
  redoBtn.disabled = !history.canRedo();
  deleteBtn.disabled = selectedEntityId === null;
  renameQrBtn.disabled =
    selectedEntityId === null || !map.qrAnchors.some((q) => q.id === selectedEntityId);

  levelSelect.innerHTML = '';
  const sortedLevels = [...map.levels].sort((a, b) => a.ordinal - b.ordinal);
  for (const l of sortedLevels) {
    const opt = document.createElement('option');
    opt.value = String(l.ordinal);
    opt.textContent = `${l.shortName} (${l.name})`;
    if (l.ordinal === activeLevelOrdinal) opt.selected = true;
    levelSelect.appendChild(opt);
  }

  activeConnSelect.innerHTML = '<option value="">+ New Connector</option>';
  for (const c of map.connectors) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = `${c.id} (${c.kind}, ${String(c.nodes.length)} nodes)`;
    activeConnSelect.appendChild(opt);
  }

  const prevFrom = routeFromSelect.value;
  const prevTo = routeToSelect.value;
  routeFromSelect.innerHTML = '';
  routeToSelect.innerHTML = '';
  for (const l of sortedLevels) {
    for (const poi of l.pois) {
      const opt1 = document.createElement('option');
      opt1.value = poi.id;
      opt1.textContent = `L${String(l.ordinal)}: ${poi.name}`;
      routeFromSelect.appendChild(opt1);

      const opt2 = document.createElement('option');
      opt2.value = poi.id;
      opt2.textContent = `L${String(l.ordinal)}: ${poi.name}`;
      routeToSelect.appendChild(opt2);
    }
  }
  if (prevFrom.length > 0) routeFromSelect.value = prevFrom;
  if (prevTo.length > 0) routeToSelect.value = prevTo;
}

function draw(): void {
  const level = getActiveLevel();
  if (level === undefined || ctx === null) return;
  const fpImg = loadedImages.get(level.ordinal);
  const overlay: Parameters<typeof renderAuthorCanvas>[1] = {
    level,
    connectors: map.connectors,
    qrAnchors: map.qrAnchors,
    viewport,
    showGrid: snapGrid.checked,
    gridSizeM: 0.5,
    draftPoints,
    hoverPoint,
    snapResult: lastSnap,
    selectedEntityId,
    highlightedEntityId,
    previewRoute,
  };
  if (fpImg !== undefined) {
    overlay.floorplanImage = fpImg;
  }
  renderAuthorCanvas(ctx, overlay);
}

function resizeCanvas(): void {
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width;
  canvas.height = rect.height;
  viewport.canvasWidth = rect.width;
  viewport.canvasHeight = rect.height;
  draw();
}

window.addEventListener('resize', resizeCanvas);
resizeCanvas();

void loadAllFloorplansFromIdb().then((entries) => {
  floorplans = entries;
  for (const [ordStr, entry] of Object.entries(entries)) {
    const img = new Image();
    img.onload = () => {
      loadedImages.set(Number(ordStr), {
        element: img,
        widthPx: entry.widthPx,
        heightPx: entry.heightPx,
      });
      draw();
    };
    img.src = entry.dataUrl;
  }
});

toolBar.addEventListener('click', (ev) => {
  const target = ev.target as HTMLElement;
  const nextTool = target.dataset.tool as ToolMode | undefined;
  if (nextTool === undefined) return;
  tool = nextTool;
  draftPoints = [];
  for (const btn of toolBar.querySelectorAll('button')) {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  }
  setStatus(`Tool: ${tool}`);
  draw();
});

levelSelect.addEventListener('change', () => {
  activeLevelOrdinal = Number(levelSelect.value);
  draftPoints = [];
  draw();
});

addLevelBtn.addEventListener('click', () => {
  const maxOrd = map.levels.reduce((m, l) => Math.max(m, l.ordinal), 0);
  const ord = maxOrd + 1;
  runCommand(
    new AddLevelCommand({
      id: `level-${String(ord)}`,
      ordinal: ord,
      name: `Floor ${String(ord)}`,
      shortName: String(ord),
      walkableAreas: [],
      openings: [],
      pois: [],
    }),
  );
  activeLevelOrdinal = ord;
  refreshUi();
  draw();
});

renameLevelBtn.addEventListener('click', () => {
  const lvl = getActiveLevel();
  if (lvl === undefined) return;
  const name = prompt('Level name:', lvl.name);
  if (name === null || name.trim().length === 0) return;
  const shortName = prompt('Short name:', lvl.shortName) ?? lvl.shortName;
  runCommand(new RenameLevelCommand(lvl.id, name.trim(), shortName.trim() || lvl.shortName));
});

floorplanInput.addEventListener('change', () => {
  const file = floorplanInput.files?.[0];
  if (file === undefined) return;
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = reader.result as string;
    const img = new Image();
    img.onload = () => {
      const entry: ProjectFloorplanEntry = {
        fileName: file.name,
        dataUrl,
        widthPx: img.naturalWidth,
        heightPx: img.naturalHeight,
      };
      floorplans[activeLevelOrdinal] = entry;
      loadedImages.set(activeLevelOrdinal, {
        element: img,
        widthPx: entry.widthPx,
        heightPx: entry.heightPx,
      });
      void saveFloorplanToIdb(activeLevelOrdinal, entry);
      const existingFp = getActiveLevel()?.floorplanImage;
      runCommand(
        new SetFloorplanCalibrationCommand(activeLevelOrdinal, {
          path: file.name,
          metersPerPixel: existingFp?.metersPerPixel ?? 0.05,
          origin: existingFp?.origin ?? [0, 0],
        }),
      );
      setStatus(`Loaded ${file.name}. Use Calibrate Scale to set real metres.`);
    };
    img.src = dataUrl;
  };
  reader.readAsDataURL(file);
});

undoBtn.addEventListener('click', () => {
  commitMap(history.undo(map));
});
redoBtn.addEventListener('click', () => {
  commitMap(history.redo(map));
});
deleteBtn.addEventListener('click', () => {
  if (selectedEntityId !== null) {
    runCommand(new DeleteEntityCommand(selectedEntityId));
    selectedEntityId = null;
    refreshUi();
    draw();
  }
});

splitEdgeBtn.addEventListener('click', () => {
  if (
    pendingEdgeSplit?.kind !== 'edge' ||
    pendingEdgeSplit.targetAreaId === undefined ||
    pendingEdgeSplit.edgeIndex === undefined ||
    pendingEdgeSplit.ringType === undefined
  ) {
    return;
  }
  runCommand(
    new SplitEdgeCommand(
      activeLevelOrdinal,
      pendingEdgeSplit.targetAreaId,
      pendingEdgeSplit.ringType,
      pendingEdgeSplit.holeIndex ?? 0,
      pendingEdgeSplit.edgeIndex,
      pendingEdgeSplit.point,
    ),
  );
  pendingEdgeSplit = null;
  splitEdgeBtn.disabled = true;
  setStatus('Split edge with new vertex.');
});

canvas.addEventListener('contextmenu', (ev) => {
  ev.preventDefault();
});

canvas.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  const factor = ev.deltaY < 0 ? 1.12 : 0.89;
  viewport.pixelsPerMeter = Math.max(4, Math.min(200, viewport.pixelsPerMeter * factor));
  draw();
});

canvas.addEventListener('mousedown', (ev) => {
  if (ev.button === 1 || ev.button === 2) {
    isPanning = true;
    panLastX = ev.clientX;
    panLastY = ev.clientY;
    return;
  }

  const rect = canvas.getBoundingClientRect();
  const rawWorld = screenToMeters(ev.clientX - rect.left, ev.clientY - rect.top, viewport);
  const level = getActiveLevel();
  if (level === undefined) return;

  const snap = snapPoint(rawWorld, level.walkableAreas, {
    snapVerticesEdges: snapVertEdge.checked,
    snapGrid: snapGrid.checked,
    gridSizeM: 0.5,
    toleranceM: 12 / viewport.pixelsPerMeter,
  });
  const pt = snap.point;

  if (tool === 'select') {
    if (snap.kind === 'edge') {
      pendingEdgeSplit = snap;
      splitEdgeBtn.disabled = false;
      setStatus('Edge selected: click "Split Edge Here" to insert a vertex.');
    } else {
      pendingEdgeSplit = null;
      splitEdgeBtn.disabled = true;
    }

    // Check if dragging a QR heading handle
    for (const qr of map.qrAnchors) {
      if (qr.levelOrdinal !== level.ordinal) continue;
      const [sx, sy] = metersToScreen(qr.position, viewport);
      const [dx, dy] = headingVectorOnScreen(qr.headingDeg);
      const hx = sx + dx * 28;
      const hy = sy + dy * 28;
      if (Math.hypot(ev.clientX - rect.left - hx, ev.clientY - rect.top - hy) <= 10) {
        draggingQrHeadingId = qr.id;
        selectedEntityId = qr.id;
        refreshUi();
        return;
      }
      if (distance(rawWorld, qr.position) <= 10 / viewport.pixelsPerMeter) {
        selectedEntityId = qr.id;
        refreshUi();
        draw();
        return;
      }
    }

    // Check if clicking a vertex to drag
    for (const area of level.walkableAreas) {
      for (let i = 0; i < area.outer.length; i++) {
        const v = area.outer[i];
        if (v !== undefined && distance(rawWorld, v) <= 10 / viewport.pixelsPerMeter) {
          draggingVertex = { areaId: area.id, ringType: 'outer', holeIndex: 0, vertexIndex: i };
          selectedEntityId = area.id;
          refreshUi();
          return;
        }
      }
    }

    const hitArea = level.walkableAreas.find((a) => pointInPolygon(rawWorld, a.outer, a.holes));
    selectedEntityId = hitArea?.id ?? null;
    refreshUi();
    draw();
    return;
  }

  if (tool === 'calibrate') {
    draftPoints.push(rawWorld);
    if (draftPoints.length === 2) {
      const p1 = draftPoints[0];
      const p2 = draftPoints[1];
      draftPoints = [];
      const distStr = prompt('Real-world distance between the two points (metres):', '10');
      const realDist = Number(distStr);
      const fp = level.floorplanImage;
      if (p1 !== undefined && p2 !== undefined && realDist > 0 && fp !== undefined) {
        const cal = calibrateScaleFromImagePoints(
          [p1[0] / fp.metersPerPixel, p1[1] / fp.metersPerPixel],
          [p2[0] / fp.metersPerPixel, p2[1] / fp.metersPerPixel],
          realDist,
        );
        runCommand(
          new SetFloorplanCalibrationCommand(level.ordinal, {
            path: fp.path,
            metersPerPixel: cal.metersPerPixel,
            origin: cal.origin,
          }),
        );
        setStatus(`Calibrated: ${cal.metersPerPixel.toFixed(4)} m/px`);
      }
    }
    draw();
    return;
  }

  if (tool === 'draw-polygon' || tool === 'draw-hole') {
    const first = draftPoints[0];
    if (
      draftPoints.length >= 3 &&
      first !== undefined &&
      distance(pt, first) <= 12 / viewport.pixelsPerMeter
    ) {
      if (tool === 'draw-polygon') {
        const kind = (prompt('Kind (room | corridor | lobby | other):', 'room') ??
          'room') as WalkablePolygon['kind'];
        const id = `area-l${String(level.ordinal)}-${String(Date.now())}`;
        runCommand(
          new AddWalkablePolygonCommand(level.ordinal, { id, kind, outer: [...draftPoints] }),
        );
      } else {
        const host = level.walkableAreas.find((a) => pointInPolygon(first, a.outer, a.holes));
        if (host !== undefined) {
          runCommand(new AddHoleCommand(level.ordinal, host.id, [...draftPoints]));
        } else {
          setStatus('Hole must start inside an existing walkable polygon.');
        }
      }
      draftPoints = [];
      draw();
      return;
    }
    draftPoints.push(pt);
    draw();
    return;
  }

  if (tool === 'draw-opening') {
    draftPoints.push(pt);
    if (draftPoints.length === 2) {
      const p1 = draftPoints[0];
      const p2 = draftPoints[1];
      draftPoints = [];
      if (p1 !== undefined && p2 !== undefined) {
        const detected = detectOpeningConnects([p1, p2], level.walkableAreas);
        if (detected.connects === null) {
          setStatus(detected.warning ?? 'Opening must lie on 2 walkable boundaries.');
        } else {
          const id = `opening-l${String(level.ordinal)}-${String(Date.now())}`;
          runCommand(
            new AddOpeningCommand(level.ordinal, {
              id,
              kind: 'door',
              line: [p1, p2],
              connects: detected.connects,
            }),
          );
          setStatus(
            detected.connects[1] !== undefined
              ? `Added opening between ${detected.connects[0]} and ${detected.connects[1]}.`
              : `Added exterior opening on ${detected.connects[0]}.`,
          );
        }
      }
    }
    draw();
    return;
  }

  if (tool === 'place-poi') {
    const name = prompt('POI Name:', 'Room');
    if (name === null || name.trim().length === 0) return;
    const category = prompt('Category:', 'room') ?? 'room';
    const id = `poi-l${String(level.ordinal)}-${String(Date.now())}`;
    runCommand(
      new AddPoiCommand(level.ordinal, {
        id,
        name: name.trim(),
        category: category.trim() || 'room',
        position: pt,
      }),
    );
    return;
  }

  if (tool === 'place-qr') {
    const inside = level.walkableAreas.some((a) => pointInPolygon(pt, a.outer, a.holes));
    if (!inside) {
      setStatus('QR anchor must be placed inside a walkable area.');
      return;
    }
    const existingCount = map.qrAnchors.length + 1;
    const defaultId = `qr-l${String(level.ordinal)}-${String(existingCount)}`;
    const id = prompt('QR Anchor ID (stable):', defaultId)?.trim();
    if (id === undefined || id.length === 0) return;
    if (map.qrAnchors.some((q) => q.id === id)) {
      setStatus(`QR Anchor ID "${id}" already exists.`);
      return;
    }
    const payload = formatQrPayload(map.id, id);
    runCommand(
      new AddQrAnchorCommand({
        id,
        levelOrdinal: level.ordinal,
        position: pt,
        headingDeg: 0,
        payload,
      }),
    );
    selectedEntityId = id;
    refreshUi();
    setStatus(
      `Placed QR "${id}" (${payload}). Drag the handle to set facing direction (toward the wall).`,
    );
    return;
  }

  // Remaining tool: 'place-connector'
  const existingId = activeConnSelect.value;
  if (existingId.length > 0) {
    const existing = map.connectors.find((c) => c.id === existingId);
    if (existing !== undefined) {
      // Default x,y to first node's position if user hasn't picked a custom spot, or use clicked pt
      const pos = existing.nodes[0]?.position ?? pt;
      const filtered = existing.nodes.filter((n) => n.levelOrdinal !== level.ordinal);
      runCommand(
        new AddConnectorCommand({
          ...existing,
          nodes: [...filtered, { levelOrdinal: level.ordinal, position: pos }],
        }),
      );
      setStatus(
        `Added level ${String(level.ordinal)} landing to ${existing.id} (drag/edit as needed).`,
      );
    }
  } else {
    const id = `conn-${String(Date.now())}`;
    const kind = connKind.value as ConnectorKind;
    const direction = connDirection.value as ConnectorDirection;
    runCommand(
      new AddConnectorCommand({
        id,
        kind,
        accessible: connAccessible.checked,
        ...(direction !== 'bidirectional' ? { direction } : {}),
        nodes: [
          { levelOrdinal: level.ordinal, position: pt },
          { levelOrdinal: level.ordinal + 1, position: pt },
        ],
      }),
    );
    setStatus(`Created ${kind} "${id}". Switch levels to adjust its other landings.`);
  }
});

window.addEventListener('mousemove', (ev) => {
  if (isPanning) {
    const dx = ev.clientX - panLastX;
    const dy = ev.clientY - panLastY;
    panLastX = ev.clientX;
    panLastY = ev.clientY;
    viewport.panX -= dx / viewport.pixelsPerMeter;
    viewport.panY += dy / viewport.pixelsPerMeter;
    draw();
    return;
  }

  const rect = canvas.getBoundingClientRect();
  const rawWorld = screenToMeters(ev.clientX - rect.left, ev.clientY - rect.top, viewport);
  const level = getActiveLevel();
  if (level === undefined) return;

  const snap = snapPoint(rawWorld, level.walkableAreas, {
    snapVerticesEdges: snapVertEdge.checked,
    snapGrid: snapGrid.checked,
    gridSizeM: 0.5,
    toleranceM: 12 / viewport.pixelsPerMeter,
  });
  lastSnap = snap;
  hoverPoint = snap.point;
  draw();
});

window.addEventListener('mouseup', (ev) => {
  isPanning = false;
  if (draggingQrHeadingId !== null) {
    const rect = canvas.getBoundingClientRect();
    const rawWorld = screenToMeters(ev.clientX - rect.left, ev.clientY - rect.top, viewport);
    const qr = map.qrAnchors.find((q) => q.id === draggingQrHeadingId);
    if (qr !== undefined) {
      const deg =
        ((Math.atan2(rawWorld[0] - qr.position[0], rawWorld[1] - qr.position[1]) * 180) / Math.PI +
          360) %
        360;
      runCommand(new SetQrHeadingCommand(qr.id, Math.round(deg)));
    }
    draggingQrHeadingId = null;
  }
  if (draggingVertex !== null) {
    const rect = canvas.getBoundingClientRect();
    const rawWorld = screenToMeters(ev.clientX - rect.left, ev.clientY - rect.top, viewport);
    const level = getActiveLevel();
    if (level !== undefined) {
      const snap = snapPoint(rawWorld, level.walkableAreas, {
        snapVerticesEdges: snapVertEdge.checked,
        snapGrid: snapGrid.checked,
        gridSizeM: 0.5,
        toleranceM: 12 / viewport.pixelsPerMeter,
      });
      runCommand(
        new MoveVertexCommand(
          level.ordinal,
          draggingVertex.areaId,
          draggingVertex.ringType,
          draggingVertex.holeIndex,
          draggingVertex.vertexIndex,
          snap.point,
        ),
      );
    }
    draggingVertex = null;
  }
});

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

exportMapBtn.addEventListener('click', () => {
  downloadText(`${map.id}.json`, exportVenueMapJson(map));
});

exportProjBtn.addEventListener('click', () => {
  downloadText(`${map.id}.indoornav.json`, exportProjectJson(map, floorplans));
});

importInput.addEventListener('change', () => {
  const file = importInput.files?.[0];
  if (file === undefined) return;
  void file.text().then((text) => {
    const projRes = importProjectJson(text);
    if (projRes.ok) {
      floorplans = projRes.project.floorplans;
      for (const [ordStr, entry] of Object.entries(floorplans)) {
        void saveFloorplanToIdb(Number(ordStr), entry);
      }
      history.clear();
      commitMap(projRes.project.map);
      activeLevelOrdinal = map.levels[0]?.ordinal ?? 0;
      refreshUi();
      draw();
      setStatus(`Imported project "${map.name}".`);
      return;
    }

    const mapRes = importVenueMapJson(text);
    if (mapRes.ok) {
      history.clear();
      commitMap(mapRes.map);
      activeLevelOrdinal = map.levels[0]?.ordinal ?? 0;
      refreshUi();
      draw();
      setStatus(`Imported VenueMap "${map.name}".`);
      return;
    }

    setStatus(`Import failed: ${mapRes.error}`);
  });
});

previewRouteBtn.addEventListener('click', () => {
  const fromId = routeFromSelect.value;
  const toId = routeToSelect.value;
  if (fromId.length === 0 || toId.length === 0) {
    routeSteps.textContent = 'Select both From and To POIs.';
    return;
  }
  const res = computeRoutePreview(map, fromId, toId);
  if (!res.ok) {
    previewRoute = null;
    routeSteps.textContent = `Route error [${res.error.code}]: ${res.error.message}`;
    draw();
    return;
  }
  previewRoute = res.route;
  const header = `${res.route.totalDistanceM.toFixed(1)} m (~${String(Math.round(res.route.estimatedSeconds))} s)`;
  const lines = res.route.steps.map((s, idx) => `${String(idx + 1)}. ${s.text}`);
  routeSteps.textContent = `${header}\n${lines.join(' | ')}`;
  draw();
});

clearRouteBtn.addEventListener('click', () => {
  previewRoute = null;
  routeSteps.textContent = '';
  draw();
});

renameQrBtn.addEventListener('click', () => {
  if (selectedEntityId === null) return;
  const qr = map.qrAnchors.find((q) => q.id === selectedEntityId);
  if (qr === undefined) return;
  const confirmed = confirm(
    `Warning: renaming "${qr.id}" changes its printed QR payload (${qr.payload}). Existing printed labels will no longer match. Continue?`,
  );
  if (!confirmed) return;
  const nextId = prompt('New QR Anchor ID:', qr.id)?.trim();
  if (nextId === undefined || nextId.length === 0 || nextId === qr.id) return;
  if (map.qrAnchors.some((q) => q.id === nextId)) {
    setStatus(`QR Anchor ID "${nextId}" already exists.`);
    return;
  }
  runCommand(new RenameQrAnchorCommand(qr.id, nextId, formatQrPayload(map.id, nextId)));
  selectedEntityId = nextId;
  refreshUi();
});

qrSheetBtn.addEventListener('click', () => {
  const sizeCm = Number(qrSizeSelect.value) as QrLabelSizeCm;
  void generateQrSheetHtml(map, sizeCm).then((html) => {
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank');
    if (win === null) {
      downloadText(`${map.id}-qr-sheet.html`, html);
    }
  });
});

refreshUi();
runValidationPanel();
draw();
