import { headingVectorOnScreen, metersToScreen } from '@indoor-nav/core';
import type { NavUiSnapshot, VenueMap, Viewport } from '@indoor-nav/core';

export interface NavRenderOptions {
  map: VenueMap;
  activeLevelOrdinal: number;
  viewport: Viewport;
  snapshot: NavUiSnapshot;
  showDebug: boolean;
}

export function renderNavCanvas(ctx: CanvasRenderingContext2D, opts: NavRenderOptions): void {
  const { map, activeLevelOrdinal, viewport: vp, snapshot, showDebug } = opts;
  ctx.clearRect(0, 0, vp.canvasWidth, vp.canvasHeight);
  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, vp.canvasWidth, vp.canvasHeight);

  const level = map.levels.find((l) => l.ordinal === activeLevelOrdinal);
  if (level === undefined) return;

  // Walkable polygons + holes
  for (const area of level.walkableAreas) {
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
    ctx.fillStyle = area.kind === 'corridor' ? '#131c2e' : '#192338';
    ctx.fill('evenodd');
    ctx.strokeStyle = '#2d3d5a';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Openings
  for (const op of level.openings) {
    const [sx1, sy1] = metersToScreen(op.line[0], vp);
    const [sx2, sy2] = metersToScreen(op.line[1], vp);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineCap = 'round';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(sx1, sy1);
    ctx.lineTo(sx2, sy2);
    ctx.stroke();
  }

  // Route polyline on active level
  if (snapshot.route !== null) {
    for (const leg of snapshot.route.legs) {
      if (leg.levelOrdinal !== level.ordinal || leg.points.length < 2) continue;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.lineWidth = 9;
      ctx.beginPath();
      leg.points.forEach((pt, idx) => {
        const [sx, sy] = metersToScreen(pt, vp);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.restore();
    }
  }

  // POIs
  for (const poi of level.pois) {
    const [sx, sy] = metersToScreen(poi.position, vp);
    const isDest = poi.id === snapshot.destinationPoiId;
    ctx.beginPath();
    ctx.arc(sx, sy, isDest ? 7 : 4.5, 0, Math.PI * 2);
    ctx.fillStyle = isDest ? '#facc15' : '#22c55e';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#090d16';
    ctx.stroke();
    ctx.fillStyle = isDest ? '#fef08a' : '#cbd5e1';
    ctx.font = isDest
      ? '600 12px -apple-system, BlinkMacSystemFont, system-ui, sans-serif'
      : '500 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillText(poi.name, sx + 9, sy + 4);
  }

  // Debug particles
  if (showDebug) {
    ctx.fillStyle = 'rgba(244, 114, 182, 0.55)';
    for (const p of snapshot.debug.particles) {
      if (p.levelOrdinal !== level.ordinal) continue;
      const [px, py] = metersToScreen([p.x, p.y], vp);
      ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
    }
  }

  // "You are here" dot + spreadM accuracy circle + heading indicator
  const est = snapshot.estimate;
  if (est !== null && est.levelOrdinal === level.ordinal) {
    const [ux, uy] = metersToScreen([est.x, est.y], vp);
    const spreadPx = Math.max(8, est.spreadM * vp.pixelsPerMeter);
    ctx.beginPath();
    ctx.arc(ux, uy, spreadPx, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const [dx, dy] = headingVectorOnScreen(est.headingDeg);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(ux, uy);
    ctx.lineTo(ux + dx * 20, uy + dy * 20);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(ux, uy, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
}
