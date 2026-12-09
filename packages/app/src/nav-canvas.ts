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
  const isDark = document.documentElement.dataset.theme === 'dark';

  const palette = isDark
    ? {
        bg: '#000000',
        corridor: '#141416',
        room: '#1c1c1e',
        wall: '#38383a',
        opening: '#a1a1a6',
        routeGlow: 'rgba(255, 255, 255, 0.22)',
        route: '#ffffff',
        poi: '#a1a1a6',
        poiDest: '#ffffff',
        poiStroke: '#000000',
        label: '#c7c7cc',
        labelDest: '#ffffff',
        userSpreadFill: 'rgba(255, 255, 255, 0.14)',
        userSpreadStroke: 'rgba(255, 255, 255, 0.45)',
        userDot: '#ffffff',
        userStroke: '#000000',
      }
    : {
        bg: '#f5f5f7',
        corridor: '#e8e8ed',
        room: '#ffffff',
        wall: '#d2d2d7',
        opening: '#6e6e73',
        routeGlow: 'rgba(29, 29, 31, 0.14)',
        route: '#1d1d1f',
        poi: '#6e6e73',
        poiDest: '#1d1d1f',
        poiStroke: '#ffffff',
        label: '#515154',
        labelDest: '#1d1d1f',
        userSpreadFill: 'rgba(29, 29, 31, 0.1)',
        userSpreadStroke: 'rgba(29, 29, 31, 0.35)',
        userDot: '#1d1d1f',
        userStroke: '#ffffff',
      };

  ctx.clearRect(0, 0, vp.canvasWidth, vp.canvasHeight);
  ctx.fillStyle = palette.bg;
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
    ctx.fillStyle = area.kind === 'corridor' ? palette.corridor : palette.room;
    ctx.fill('evenodd');
    ctx.strokeStyle = palette.wall;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Openings
  for (const op of level.openings) {
    const [sx1, sy1] = metersToScreen(op.line[0], vp);
    const [sx2, sy2] = metersToScreen(op.line[1], vp);
    ctx.strokeStyle = palette.opening;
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
      ctx.strokeStyle = palette.routeGlow;
      ctx.lineWidth = 9;
      ctx.beginPath();
      leg.points.forEach((pt, idx) => {
        const [sx, sy] = metersToScreen(pt, vp);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();

      ctx.strokeStyle = palette.route;
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.restore();
    }
  }

  // POIs
  for (const poi of level.pois) {
    const [sx, sy] = metersToScreen(poi.position, vp);
    const isDest = poi.id === snapshot.destinationPoiId;
    ctx.beginPath();
    ctx.arc(sx, sy, isDest ? 6.5 : 4.5, 0, Math.PI * 2);
    ctx.fillStyle = isDest ? palette.poiDest : palette.poi;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = palette.poiStroke;
    ctx.stroke();
    ctx.fillStyle = isDest ? palette.labelDest : palette.label;
    ctx.font = isDest
      ? '600 12px -apple-system, BlinkMacSystemFont, system-ui, sans-serif'
      : '500 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillText(poi.name, sx + 9, sy + 4);
  }

  // Debug particles
  if (showDebug) {
    ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.45)' : 'rgba(29, 29, 31, 0.45)';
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
    ctx.fillStyle = palette.userSpreadFill;
    ctx.fill();
    ctx.strokeStyle = palette.userSpreadStroke;
    ctx.lineWidth = 1;
    ctx.stroke();

    const [dx, dy] = headingVectorOnScreen(est.headingDeg);
    ctx.strokeStyle = palette.userDot;
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(ux, uy);
    ctx.lineTo(ux + dx * 20, uy + dy * 20);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(ux, uy, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = palette.userDot;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = palette.userStroke;
    ctx.stroke();
  }
}
