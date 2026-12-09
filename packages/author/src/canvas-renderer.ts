import type { Connector, Level, Point2D, QrAnchor, Route, WalkablePolygon } from '@indoor-nav/core';
import { headingVectorOnScreen, metersToScreen } from './coords.js';
import type { Viewport } from './coords.js';
import type { SnapResult } from './snapping.js';

/**
 * Snapshot of transient UI overlays passed to `renderAuthorCanvas`.
 */
export interface RenderOverlayState {
  level: Level;
  connectors: readonly Connector[];
  qrAnchors: readonly QrAnchor[];
  viewport: Viewport;
  floorplanImage?: { element: HTMLImageElement; widthPx: number; heightPx: number };
  showGrid: boolean;
  gridSizeM: number;
  draftPoints: readonly Point2D[];
  hoverPoint: Point2D | null;
  snapResult: SnapResult | null;
  selectedEntityId: string | null;
  highlightedEntityId: string | null;
  previewRoute?: Route | null;
}

const AREA_FILL: Record<WalkablePolygon['kind'], string> = {
  lobby: 'rgba(56, 189, 248, 0.20)',
  corridor: 'rgba(148, 163, 184, 0.22)',
  room: 'rgba(34, 197, 94, 0.18)',
  other: 'rgba(168, 85, 247, 0.18)',
};

/**
 * Thin Canvas 2D renderer for the y-up authoring workspace.
 */
export function renderAuthorCanvas(ctx: CanvasRenderingContext2D, state: RenderOverlayState): void {
  const { viewport: vp, level } = state;
  ctx.clearRect(0, 0, vp.canvasWidth, vp.canvasHeight);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, vp.canvasWidth, vp.canvasHeight);

  // 1. Floorplan image (placed in world metres using floorplanImage.origin & metersPerPixel)
  if (state.floorplanImage !== undefined) {
    const fp = level.floorplanImage;
    const mpp = fp?.metersPerPixel ?? 0.05;
    const origin = fp?.origin ?? [0, 0];
    const widthM = state.floorplanImage.widthPx * mpp;
    const heightM = state.floorplanImage.heightPx * mpp;
    const [topLeftX, topLeftY] = metersToScreen([origin[0], origin[1] + heightM], vp);
    const [botRightX, botRightY] = metersToScreen([origin[0] + widthM, origin[1]], vp);
    ctx.save();
    ctx.globalAlpha = 0.65;
    ctx.drawImage(
      state.floorplanImage.element,
      topLeftX,
      topLeftY,
      botRightX - topLeftX,
      botRightY - topLeftY,
    );
    ctx.restore();
  }

  // 2. Optional metric grid
  if (state.showGrid && state.gridSizeM > 0) {
    const stepPx = state.gridSizeM * vp.pixelsPerMeter;
    if (stepPx >= 8) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 1;
      const minX = vp.panX - vp.canvasWidth / (2 * vp.pixelsPerMeter);
      const maxX = vp.panX + vp.canvasWidth / (2 * vp.pixelsPerMeter);
      const minY = vp.panY - vp.canvasHeight / (2 * vp.pixelsPerMeter);
      const maxY = vp.panY + vp.canvasHeight / (2 * vp.pixelsPerMeter);

      const startX = Math.floor(minX / state.gridSizeM) * state.gridSizeM;
      for (let x = startX; x <= maxX; x += state.gridSizeM) {
        const [sx] = metersToScreen([x, 0], vp);
        ctx.beginPath();
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, vp.canvasHeight);
        ctx.stroke();
      }
      const startY = Math.floor(minY / state.gridSizeM) * state.gridSizeM;
      for (let y = startY; y <= maxY; y += state.gridSizeM) {
        const [, sy] = metersToScreen([0, y], vp);
        ctx.beginPath();
        ctx.moveTo(0, sy);
        ctx.lineTo(vp.canvasWidth, sy);
        ctx.stroke();
      }
    }
  }

  // 3. Walkable polygons & holes
  for (const area of level.walkableAreas) {
    const isSelected = area.id === state.selectedEntityId || area.id === state.highlightedEntityId;
    ctx.beginPath();
    area.outer.forEach((pt, idx) => {
      const [sx, sy] = metersToScreen(pt, vp);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();

    if (area.holes !== undefined) {
      for (const hole of area.holes) {
        hole.forEach((pt, idx) => {
          const [sx, sy] = metersToScreen(pt, vp);
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.closePath();
      }
    }

    ctx.fillStyle = AREA_FILL[area.kind];
    ctx.fill('evenodd');
    ctx.strokeStyle = isSelected ? '#facc15' : '#94a3b8';
    ctx.lineWidth = isSelected ? 2.5 : 1.5;
    ctx.stroke();

    // Vertices
    for (const pt of area.outer) {
      const [sx, sy] = metersToScreen(pt, vp);
      ctx.fillStyle = isSelected ? '#facc15' : '#e2e8f0';
      ctx.fillRect(sx - 3, sy - 3, 6, 6);
    }
  }

  // 4. Openings
  for (const opening of level.openings) {
    const [sx1, sy1] = metersToScreen(opening.line[0], vp);
    const [sx2, sy2] = metersToScreen(opening.line[1], vp);
    const isSel = opening.id === state.selectedEntityId || opening.id === state.highlightedEntityId;
    ctx.strokeStyle = isSel ? '#facc15' : '#f97316';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(sx1, sy1);
    ctx.lineTo(sx2, sy2);
    ctx.stroke();
  }

  // 5. Connectors on this level
  for (const conn of state.connectors) {
    const node = conn.nodes.find((n) => n.levelOrdinal === level.ordinal);
    if (node === undefined) continue;
    const [sx, sy] = metersToScreen(node.position, vp);
    const isSel = conn.id === state.selectedEntityId || conn.id === state.highlightedEntityId;
    ctx.fillStyle = isSel ? '#facc15' : '#a855f7';
    ctx.fillRect(sx - 7, sy - 7, 14, 14);
    ctx.fillStyle = '#ffffff';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(conn.kind[0]?.toUpperCase() ?? 'C', sx - 4, sy + 4);
  }

  // 6. POIs
  for (const poi of level.pois) {
    const [sx, sy] = metersToScreen(poi.position, vp);
    const isSel = poi.id === state.selectedEntityId || poi.id === state.highlightedEntityId;
    ctx.beginPath();
    ctx.arc(sx, sy, 6, 0, Math.PI * 2);
    ctx.fillStyle = isSel ? '#facc15' : '#22c55e';
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText(poi.name, sx + 9, sy + 4);
  }

  // 6b. QR Anchors + heading handle on this level
  for (const qr of state.qrAnchors) {
    if (qr.levelOrdinal !== level.ordinal) continue;
    const [sx, sy] = metersToScreen(qr.position, vp);
    const [dx, dy] = headingVectorOnScreen(qr.headingDeg);
    const handleLenPx = 28;
    const hx = sx + dx * handleLenPx;
    const hy = sy + dy * handleLenPx;
    const isSel = qr.id === state.selectedEntityId || qr.id === state.highlightedEntityId;

    ctx.strokeStyle = isSel ? '#facc15' : '#ec4899';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(hx, hy);
    ctx.stroke();

    ctx.fillStyle = isSel ? '#facc15' : '#ec4899';
    ctx.fillRect(sx - 5, sy - 5, 10, 10);
    ctx.beginPath();
    ctx.arc(hx, hy, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f9a8d4';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(qr.id, sx + 8, sy - 6);
    if (isSel) {
      ctx.fillText('direction user faces when scanning (toward wall)', hx + 8, hy + 4);
    }
  }

  // 7. Route preview polyline on active level
  if (state.previewRoute !== undefined && state.previewRoute !== null) {
    for (const leg of state.previewRoute.legs) {
      if (leg.levelOrdinal !== level.ordinal || leg.points.length < 2) continue;
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 3.5;
      ctx.setLineDash([8, 4]);
      ctx.beginPath();
      leg.points.forEach((pt, idx) => {
        const [sx, sy] = metersToScreen(pt, vp);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // 8. Draft polyline & snap indicator
  if (state.draftPoints.length > 0) {
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    state.draftPoints.forEach((pt, idx) => {
      const [sx, sy] = metersToScreen(pt, vp);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    if (state.hoverPoint !== null) {
      const [hx, hy] = metersToScreen(state.hoverPoint, vp);
      ctx.lineTo(hx, hy);
    }
    ctx.stroke();
  }

  if (state.snapResult !== null && state.snapResult.kind !== 'none') {
    const [sx, sy] = metersToScreen(state.snapResult.point, vp);
    ctx.strokeStyle = state.snapResult.kind === 'vertex' ? '#22c55e' : '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(sx, sy, 6, 0, Math.PI * 2);
    ctx.stroke();
  }
}
