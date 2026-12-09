import { headingVectorOnScreen, metersToScreen } from '@indoor-nav/core';
import type { NavUiSnapshot, Point2D, VenueMap, Viewport } from '@indoor-nav/core';

export interface NavRenderOptions {
  map: VenueMap;
  activeLevelOrdinal: number;
  viewport: Viewport;
  snapshot: NavUiSnapshot;
  showDebug: boolean;
  /** Optional smoothed `[x, y]` in metres for fluid 60 fps user-dot rendering. */
  displayPosition?: Point2D | null;
  /** Optional animation phase in `[0, 1)` for pulsing accuracy halo. */
  pulsePhase?: number;
}

export function renderNavCanvas(ctx: CanvasRenderingContext2D, opts: NavRenderOptions): void {
  const { map, activeLevelOrdinal, viewport: vp, snapshot, showDebug } = opts;
  ctx.clearRect(0, 0, vp.canvasWidth, vp.canvasHeight);
  ctx.fillStyle = '#0f172a';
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
    ctx.fillStyle = area.kind === 'corridor' ? '#1e293b' : '#243247';
    ctx.fill('evenodd');
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Openings
  for (const op of level.openings) {
    const [sx1, sy1] = metersToScreen(op.line[0], vp);
    const [sx2, sy2] = metersToScreen(op.line[1], vp);
    ctx.strokeStyle = '#f97316';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(sx1, sy1);
    ctx.lineTo(sx2, sy2);
    ctx.stroke();
  }

  // Connectors (stairs / lift / escalator / ramp) on active level
  for (const conn of map.connectors) {
    const node = conn.nodes.find((n) => n.levelOrdinal === level.ordinal);
    if (node === undefined) continue;
    const [cx, cy] = metersToScreen(node.position, vp);
    ctx.fillStyle = conn.accessible ? '#8b5cf6' : '#64748b';
    ctx.fillRect(cx - 7, cy - 7, 14, 14);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.fillText(conn.kind[0]?.toUpperCase() ?? 'C', cx - 3.5, cy + 3.5);
  }

  // Route polyline on active level
  if (snapshot.route !== null) {
    for (const leg of snapshot.route.legs) {
      if (leg.levelOrdinal !== level.ordinal || leg.points.length < 2) continue;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      leg.points.forEach((pt, idx) => {
        const [sx, sy] = metersToScreen(pt, vp);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      leg.points.forEach((pt, idx) => {
        const [sx, sy] = metersToScreen(pt, vp);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
    }
  }

  // POIs
  for (const poi of level.pois) {
    const [sx, sy] = metersToScreen(poi.position, vp);
    const isDest = poi.id === snapshot.destinationPoiId;
    if (isDest) {
      ctx.beginPath();
      ctx.arc(sx, sy, 12, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.7)';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(sx, sy, isDest ? 7 : 5, 0, Math.PI * 2);
    ctx.fillStyle = isDest ? '#facc15' : '#22c55e';
    ctx.fill();
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(poi.name, sx + 9, sy + 4);
  }

  // QR Anchors on active level
  for (const qr of map.qrAnchors) {
    if (qr.levelOrdinal !== level.ordinal) continue;
    const [qx, qy] = metersToScreen(qr.position, vp);
    ctx.fillStyle = '#ec4899';
    ctx.fillRect(qx - 4, qy - 4, 8, 8);
    ctx.fillStyle = '#f9a8d4';
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillText(qr.id, qx + 7, qy + 3);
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

  // "You are here" dot + animated spreadM accuracy circle + heading indicator
  const est = snapshot.estimate;
  if (est !== null && est.levelOrdinal === level.ordinal) {
    const pos: Point2D = opts.displayPosition ?? [est.x, est.y];
    const [ux, uy] = metersToScreen(pos, vp);
    const spreadPx = Math.max(10, est.spreadM * vp.pixelsPerMeter);
    const pulse = opts.pulsePhase ?? 0;

    // Animated pulse ring
    ctx.beginPath();
    ctx.arc(ux, uy, spreadPx * (0.7 + 0.35 * pulse), 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(56, 189, 248, ${(0.45 * (1 - pulse)).toFixed(2)})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(ux, uy, spreadPx, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const [dx, dy] = headingVectorOnScreen(est.headingDeg);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(ux, uy);
    ctx.lineTo(ux + dx * 20, uy + dy * 20);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(ux, uy, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}
