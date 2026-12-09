import {
  NavSession,
  buildRoutingGraph,
  normalizeMotionSample,
  parseVenueMap,
  screenToMeters,
  validateVenueMap,
} from '@indoor-nav/core';
import type {
  NavUiSnapshot,
  PlatformKind,
  Point2D,
  RawMotionRecord,
  RawOrientationRecord,
  VenueMap,
  Viewport,
} from '@indoor-nav/core';
import { DemoWalkRunner } from './demo-runner.js';
import {
  buildMapCacheKey,
  deleteSessionLogFromIdb,
  flushSessionLogToIdb,
  loadCachedMap,
  loadSessionLogFromIdb,
  saveCachedMap,
} from './map-cache.js';
import { renderNavCanvas } from './nav-canvas.js';
import { QrCameraScanner } from './qr-scanner.js';

interface DeviceEventWithPermission {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

interface SafariOrientationEvent extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
}

function detectPlatform(ua: string): PlatformKind {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'unknown';
}

function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`Missing #${id}`);
  return el;
}

export function initNavigationUi(): void {
  const mapSelect = byId('navMapFile') as HTMLInputElement;
  const mapUrlInput = byId('navMapUrl') as HTMLInputElement;
  const loadUrlBtn = byId('navLoadUrlBtn') as HTMLButtonElement;
  const loadSampleBtn = byId('navLoadSampleBtn') as HTMLButtonElement;
  const mapInfo = byId('navMapInfo');
  const enableSensorsBtn = byId('navEnableSensorsBtn') as HTMLButtonElement;
  const sensorStatus = byId('navSensorStatus');
  const scanQrBtn = byId('navScanQrBtn') as HTMLButtonElement;
  const closeQrBtn = byId('navCloseQrBtn') as HTMLButtonElement;
  const qrModal = byId('navQrModal');
  const qrVideo = byId('navQrVideo') as HTMLVideoElement;
  const qrStatus = byId('navQrStatus');
  const poiSearch = byId('navPoiSearch') as HTMLInputElement;
  const poiList = byId('navPoiList');
  const accessibleToggle = byId('navAccessibleOnly') as HTMLInputElement;
  const levelSelect = byId('navLevelSelect') as HTMLSelectElement;
  const setLevelBtn = byId('navSetLevelBtn') as HTMLButtonElement;
  const lostBtn = byId('navLostBtn') as HTMLButtonElement;
  const recenterBtn = byId('navRecenterBtn') as HTMLButtonElement;
  const debugToggle = byId('navDebugToggle') as HTMLInputElement;
  const debugPanel = byId('navDebugPanel');
  const demoBtn = byId('navDemoBtn') as HTMLButtonElement;
  const guidanceCard = byId('navGuidanceCard');
  const hudArrow = byId('navHudArrow');
  const hudText = byId('navHudText');
  const hudMeta = byId('navHudMeta');
  const lowConfBanner = byId('navLowConfBanner');
  const levelChangeCard = byId('navLevelChangeCard');
  const exportLogBtn = byId('navExportLogBtn') as HTMLButtonElement;
  const deleteLogBtn = byId('navDeleteLogBtn') as HTMLButtonElement;
  const canvas = byId('navCanvas') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('Canvas 2D unavailable');

  let currentMap: VenueMap | null = null;
  let session: NavSession | null = null;
  let activeLevelOrdinal = 0;
  let latestOrientation: RawOrientationRecord | undefined;
  let sampleCount = 0;
  let startTimeMs = performance.now();
  let wakeLock: WakeLockSentinel | null = null;
  let canvasDpr = 1;
  const scanner = new QrCameraScanner();
  let demoRunner: DemoWalkRunner | null = null;
  let demoTimerId: number | null = null;
  let displayPosition: Point2D | null = null;
  let animRafId: number | null = null;

  const viewport: Viewport = {
    panX: 12,
    panY: 4,
    pixelsPerMeter: 18,
    canvasWidth: 360,
    canvasHeight: 360,
  };

  async function requestWakeLock(): Promise<void> {
    if ('wakeLock' in navigator) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
      } catch {
        // Optional
      }
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && session !== null && wakeLock === null) {
      void requestWakeLock();
    }
  });

  function resizeCanvas(): void {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const cssWidth = Math.round(rect.width);
    const cssHeight = Math.round(rect.height);
    canvasDpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(cssWidth * canvasDpr);
    canvas.height = Math.round(cssHeight * canvasDpr);
    viewport.canvasWidth = cssWidth;
    viewport.canvasHeight = cssHeight;
    render();
  }
  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('themechange', () => {
    render();
  });

  async function loadMap(raw: unknown): Promise<void> {
    const parsed = parseVenueMap(raw);
    if (!parsed.success) {
      mapInfo.textContent = `Invalid map: ${parsed.error.issues[0]?.message ?? 'schema error'}`;
      return;
    }
    const map = parsed.data;
    const validation = validateVenueMap(map);
    if (!validation.valid) {
      const firstIssue = validation.issues[0];
      mapInfo.textContent = `Map validation failed (${String(validation.issues.length)} issues): ${firstIssue?.message ?? 'invalid map'}`;
      return;
    }

    let graph = buildRoutingGraph(map);
    const cacheKey = buildMapCacheKey(map, graph);
    try {
      const cached = await loadCachedMap(cacheKey);
      if (cached !== null) {
        graph = cached.graph;
      } else {
        await saveCachedMap({ cacheKey, map, graph });
      }
    } catch {
      // Cache optional
    }

    stopDemo();
    displayPosition = null;
    currentMap = map;
    session = new NavSession(map, { graph });
    activeLevelOrdinal = map.levels[0]?.ordinal ?? 0;
    sampleCount = 0;
    startTimeMs = performance.now();
    mapInfo.textContent = `${map.name} (${String(map.levels.length)} levels)`;

    // Auto-center viewport on the active level's bounding box
    const firstLevel = map.levels.find((l) => l.ordinal === activeLevelOrdinal);
    if (firstLevel !== undefined && firstLevel.walkableAreas.length > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const a of firstLevel.walkableAreas) {
        for (const [x, y] of a.outer) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
      if (Number.isFinite(minX)) {
        viewport.panX = (minX + maxX) / 2;
        viewport.panY = (minY + maxY) / 2;
      }
    }

    levelSelect.innerHTML = '';
    for (const l of [...map.levels].sort((a, b) => a.ordinal - b.ordinal)) {
      const opt = document.createElement('option');
      opt.value = String(l.ordinal);
      opt.textContent = `${l.shortName}: ${l.name}`;
      levelSelect.appendChild(opt);
    }
    renderPoiList();
    render();
  }

  function renderPoiList(): void {
    poiList.innerHTML = '';
    if (currentMap === null) return;
    const q = poiSearch.value.trim().toLowerCase();
    const activeDestId = session?.getSnapshot().destinationPoiId ?? null;
    for (const l of currentMap.levels) {
      for (const poi of l.pois) {
        if (
          q.length > 0 &&
          !poi.name.toLowerCase().includes(q) &&
          !poi.category.toLowerCase().includes(q)
        ) {
          continue;
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = poi.id === activeDestId ? 'poi-item is-selected' : 'poi-item';
        const title = document.createElement('span');
        title.textContent = poi.name;
        const meta = document.createElement('span');
        meta.className = 'text-caption';
        meta.textContent = `L${String(l.ordinal)} · ${poi.category}`;
        btn.append(title, meta);
        btn.addEventListener('click', () => {
          if (session === null) return;
          stopDemo();
          const snap = session.setDestination(poi.id, {
            accessibleOnly: accessibleToggle.checked,
          });
          if (snap.estimate !== null) {
            displayPosition = [snap.estimate.x, snap.estimate.y];
            startAnimationLoop();
          }
          void requestWakeLock();
          renderPoiList();
          updateUi(snap);
          window.dispatchEvent(new CustomEvent('nav:tab', { detail: 'map' }));
        });
        poiList.appendChild(btn);
      }
    }
  }

  function render(snap?: NavUiSnapshot): void {
    if (currentMap === null || session === null || ctx === null) return;
    ctx.setTransform(canvasDpr, 0, 0, canvasDpr, 0, 0);
    const activeSnap = snap ?? demoRunner?.session.getSnapshot() ?? session.getSnapshot();
    const pulsePhase = (performance.now() % 1800) / 1800;
    renderNavCanvas(ctx, {
      map: currentMap,
      activeLevelOrdinal,
      viewport,
      snapshot: activeSnap,
      showDebug: debugToggle.checked,
      displayPosition,
      pulsePhase,
    });
  }

  function startAnimationLoop(): void {
    if (animRafId !== null) return;
    const tick = (): void => {
      const snap = demoRunner?.session.getSnapshot() ?? session?.getSnapshot() ?? null;
      const est = snap?.estimate ?? null;
      if (est !== null) {
        if (displayPosition === null) {
          displayPosition = [est.x, est.y];
        } else {
          displayPosition = [
            displayPosition[0] + (est.x - displayPosition[0]) * 0.22,
            displayPosition[1] + (est.y - displayPosition[1]) * 0.22,
          ];
        }
      }
      render(snap ?? undefined);
      animRafId = window.requestAnimationFrame(tick);
    };
    animRafId = window.requestAnimationFrame(tick);
  }

  function stopDemo(): void {
    if (demoTimerId !== null) {
      window.clearInterval(demoTimerId);
      demoTimerId = null;
    }
    demoRunner = null;
    demoBtn.textContent = '▶ Watch Demo';
  }

  function updateUi(snap: NavUiSnapshot): void {
    guidanceCard.classList.toggle('is-error', snap.lastError !== null);
    guidanceCard.classList.toggle(
      'is-arrived',
      snap.lastError === null && snap.state === 'arrived',
    );
    if (snap.lastError !== null) {
      hudText.textContent = snap.lastError;
      hudMeta.textContent = '';
    } else if (snap.state === 'arrived') {
      hudText.textContent = 'Arrived at destination!';
      hudMeta.textContent = `Level ${String(snap.estimate?.levelOrdinal ?? activeLevelOrdinal)} • Spread ${(snap.estimate?.spreadM ?? 0).toFixed(1)} m`;
      hudArrow.style.transform = 'rotate(0deg)';
    } else if (snap.currentInstruction !== null) {
      const rel = snap.relativeTurnDeg ?? 0;
      hudArrow.style.transform = `rotate(${String(Math.round(rel))}deg)`;
      hudText.textContent = snap.currentInstruction.text;
      const confPct = Math.round((snap.estimate?.confidence ?? 0) * 100);
      hudMeta.textContent =
        `Level ${String(snap.estimate?.levelOrdinal ?? activeLevelOrdinal)} • ` +
        `Spread ${(snap.estimate?.spreadM ?? 0).toFixed(1)} m • Conf ${String(confPct)}%` +
        (demoRunner !== null ? ' • DEMO' : '');
    } else if (snap.estimate !== null) {
      hudText.textContent = `Localized on Level ${String(snap.estimate.levelOrdinal)}. Pick a destination.`;
      hudMeta.textContent = `Spread ${snap.estimate.spreadM.toFixed(1)} m`;
    } else {
      hudText.textContent = 'Scan a QR code or tap ▶ Watch Demo.';
      hudMeta.textContent = '';
    }

    if (snap.lowConfidence) {
      const anchors = snap.nearestQrAnchors
        .map((n) => `${n.anchor.id} (${n.distanceM.toFixed(1)} m)`)
        .join(', ');
      lowConfBanner.hidden = false;
      lowConfBanner.textContent = `Scan a nearby QR code to re-locate. Nearest: ${anchors || 'none'}`;
    } else {
      lowConfBanner.hidden = true;
    }

    if (snap.pendingLevelChange !== null && snap.state === 'awaiting-level-change') {
      const p = snap.pendingLevelChange;
      levelChangeCard.hidden = false;
      levelChangeCard.innerHTML = '';
      const msg = document.createElement('span');
      msg.textContent = `Take ${p.connectorKind} to Level ${String(p.toLevelOrdinal)} `;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `I arrived on Level ${String(p.toLevelOrdinal)}`;
      btn.addEventListener('click', () => {
        if (session === null) return;
        const nextSnap = session.confirmLevelChange(
          p.connectorId,
          p.toLevelOrdinal,
          (performance.now() - startTimeMs) / 1000,
        );
        activeLevelOrdinal = p.toLevelOrdinal;
        levelSelect.value = String(p.toLevelOrdinal);
        updateUi(nextSnap);
      });
      levelChangeCard.append(msg, btn);
    } else {
      levelChangeCard.hidden = true;
    }

    if (debugToggle.checked) {
      const elapsedSec = Math.max(0.1, (performance.now() - startTimeMs) / 1000);
      const rate = sampleCount / elapsedSec;
      debugPanel.hidden = false;
      debugPanel.textContent =
        `Steps: ${String(snap.debug.stepCount)} | Step CPU: ${snap.debug.lastStepMs.toFixed(2)} ms | ` +
        `Raw heading: ${snap.debug.rawHeadingDeg.toFixed(1)}° | Rate: ${rate.toFixed(1)} Hz | ` +
        `Particles: ${String(snap.debug.particleCount)}`;
    } else {
      debugPanel.hidden = true;
    }

    render(snap);
  }

  // Periodic IndexedDB flush every 4 seconds
  window.setInterval(() => {
    if (session !== null && sampleCount > 0) {
      void flushSessionLogToIdb(session.exportSessionNdjson());
    }
  }, 4000);

  loadSampleBtn.addEventListener('click', () => {
    void fetch('./sample-map.json')
      .then((r) => r.json())
      .then((data: unknown) => loadMap(data))
      .catch((err: unknown) => {
        mapInfo.textContent = `Failed to load sample map: ${err instanceof Error ? err.message : String(err)}`;
      });
  });

  loadUrlBtn.addEventListener('click', () => {
    const url = mapUrlInput.value.trim();
    if (url.length === 0) return;
    void fetch(url)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${String(r.status)}`))))
      .then((data: unknown) => loadMap(data))
      .catch((err: unknown) => {
        mapInfo.textContent = `Failed to load URL: ${err instanceof Error ? err.message : String(err)}`;
      });
  });

  mapSelect.addEventListener('change', () => {
    const file = mapSelect.files?.[0];
    if (file === undefined) return;
    void file.text().then((t) => {
      try {
        void loadMap(JSON.parse(t) as unknown);
      } catch (err) {
        mapInfo.textContent = `Invalid JSON file: ${err instanceof Error ? err.message : String(err)}`;
      }
    });
  });

  poiSearch.addEventListener('input', renderPoiList);

  enableSensorsBtn.addEventListener('click', () => {
    void (async () => {
      const motionCtor = DeviceMotionEvent as unknown as DeviceEventWithPermission;
      const orientCtor = DeviceOrientationEvent as unknown as DeviceEventWithPermission;
      if (typeof motionCtor.requestPermission === 'function') {
        if ((await motionCtor.requestPermission()) !== 'granted') {
          sensorStatus.textContent = 'Motion permission denied.';
          sensorStatus.classList.remove('is-ok');
          sensorStatus.classList.add('is-error');
          return;
        }
      }
      if (typeof orientCtor.requestPermission === 'function') {
        if ((await orientCtor.requestPermission()) !== 'granted') {
          sensorStatus.textContent = 'Orientation permission denied.';
          sensorStatus.classList.remove('is-ok');
          sensorStatus.classList.add('is-error');
          return;
        }
      }

      window.addEventListener('devicemotion', (ev) => {
        if (session === null) return;
        sampleCount++;
        const t = (performance.now() - startTimeMs) / 1000;
        const ag = ev.accelerationIncludingGravity;
        const rr = ev.rotationRate;
        const motionRec: RawMotionRecord = {
          t,
          accelIncludingGravity: [ag?.x ?? 0, ag?.y ?? 0, ag?.z ?? 0],
          rotationRateDegPerSec: [rr?.alpha ?? null, rr?.beta ?? null, rr?.gamma ?? null],
        };
        const normalized = normalizeMotionSample(
          motionRec,
          latestOrientation,
          undefined,
          detectPlatform(navigator.userAgent),
        );
        const snap = session.onSensorSample(normalized);
        updateUi(snap);
      });

      const handleOrient = (ev: Event, forceAbsolute: boolean): void => {
        const o = ev as SafariOrientationEvent;
        const rec: RawOrientationRecord = {
          t: (performance.now() - startTimeMs) / 1000,
          alpha: o.alpha,
          beta: o.beta,
          gamma: o.gamma,
          absolute: forceAbsolute || o.absolute,
        };
        if (o.webkitCompassHeading !== undefined) {
          rec.webkitCompassHeading = o.webkitCompassHeading;
        }
        latestOrientation = rec;
      };

      window.addEventListener('deviceorientationabsolute', (e) => {
        handleOrient(e, true);
      });
      window.addEventListener('deviceorientation', (e) => {
        handleOrient(e, false);
      });

      sensorStatus.textContent = 'Sensors active.';
      sensorStatus.classList.remove('is-error');
      sensorStatus.classList.add('is-ok');
    })();
  });

  scanQrBtn.addEventListener('click', () => {
    qrModal.hidden = false;
    qrStatus.textContent = 'Point camera at QR anchor...';
    void scanner.start(
      qrVideo,
      (payload) => {
        qrModal.hidden = true;
        if (session !== null) {
          stopDemo();
          const snap = session.onQrScanned(payload, (performance.now() - startTimeMs) / 1000);
          if (snap.estimate !== null) {
            activeLevelOrdinal = snap.estimate.levelOrdinal;
            levelSelect.value = String(activeLevelOrdinal);
            viewport.panX = snap.estimate.x;
            viewport.panY = snap.estimate.y;
            displayPosition = [snap.estimate.x, snap.estimate.y];
            startAnimationLoop();
          }
          updateUi(snap);
        }
      },
      (err) => {
        qrStatus.textContent = err;
      },
    );
  });

  closeQrBtn.addEventListener('click', () => {
    scanner.stop();
    qrModal.hidden = true;
  });

  setLevelBtn.addEventListener('click', () => {
    if (session === null) return;
    const ord = Number(levelSelect.value);
    activeLevelOrdinal = ord;
    updateUi(session.setLevel(ord, (performance.now() - startTimeMs) / 1000));
  });

  lostBtn.addEventListener('click', () => {
    if (session !== null) updateUi(session.markLost());
  });

  recenterBtn.addEventListener('click', () => {
    const est = session?.getSnapshot().estimate;
    if (est !== null && est !== undefined) {
      activeLevelOrdinal = est.levelOrdinal;
      levelSelect.value = String(est.levelOrdinal);
      viewport.panX = est.x;
      viewport.panY = est.y;
      render();
    }
  });

  debugToggle.addEventListener('change', () => {
    if (session !== null) updateUi(demoRunner?.session.getSnapshot() ?? session.getSnapshot());
  });

  demoBtn.addEventListener('click', () => {
    if (demoRunner !== null && !demoRunner.isDone) {
      stopDemo();
      if (session !== null) updateUi(session.getSnapshot());
      return;
    }
    if (demoRunner?.isDone) {
      stopDemo();
    }
    if (currentMap === null) return;
    demoRunner = new DemoWalkRunner(currentMap);
    debugToggle.checked = true;
    demoBtn.textContent = '■ Stop Demo';
    startAnimationLoop();
    const firstSnap = demoRunner.session.getSnapshot();
    if (firstSnap.estimate !== null) {
      activeLevelOrdinal = firstSnap.estimate.levelOrdinal;
      levelSelect.value = String(activeLevelOrdinal);
      viewport.panX = firstSnap.estimate.x;
      viewport.panY = firstSnap.estimate.y;
      displayPosition = [firstSnap.estimate.x, firstSnap.estimate.y];
    }
    updateUi(firstSnap);

    demoTimerId = window.setInterval(() => {
      if (demoRunner === null) return;
      const { done, snapshot } = demoRunner.advance(3);
      if (snapshot.estimate !== null) {
        if (snapshot.estimate.levelOrdinal !== activeLevelOrdinal) {
          activeLevelOrdinal = snapshot.estimate.levelOrdinal;
          levelSelect.value = String(activeLevelOrdinal);
        }
        viewport.panX += (snapshot.estimate.x - viewport.panX) * 0.12;
        viewport.panY += (snapshot.estimate.y - viewport.panY) * 0.12;
      }
      updateUi(snapshot);
      if (done) {
        if (demoTimerId !== null) {
          window.clearInterval(demoTimerId);
          demoTimerId = null;
        }
        demoBtn.textContent = '▶ Replay Demo';
      }
    }, 30);
  });

  exportLogBtn.addEventListener('click', () => {
    void (async () => {
      const ndjson = session?.exportSessionNdjson() ?? (await loadSessionLogFromIdb());
      if (ndjson === null) return;
      const blob = new Blob([ndjson], { type: 'application/x-ndjson' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `indoornav-session-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`;
      a.click();
      URL.revokeObjectURL(url);
    })();
  });

  deleteLogBtn.addEventListener('click', () => {
    void deleteSessionLogFromIdb().then(() => {
      mapInfo.textContent = 'Deleted stored session log from IndexedDB.';
    });
  });

  // Touch/mouse pan & two-finger pinch-to-zoom on canvas
  const activePointers = new Map<number, { x: number; y: number }>();
  let lastPinchDist: number | null = null;

  function getPinchPair(): [{ x: number; y: number }, { x: number; y: number }] | null {
    const pts = Array.from(activePointers.values());
    const p0 = pts[0];
    const p1 = pts[1];
    return p0 !== undefined && p1 !== undefined ? [p0, p1] : null;
  }

  canvas.addEventListener('pointerdown', (ev) => {
    activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    canvas.setPointerCapture(ev.pointerId);
    if (activePointers.size === 2) {
      const pair = getPinchPair();
      if (pair !== null) {
        lastPinchDist = Math.hypot(pair[1].x - pair[0].x, pair[1].y - pair[0].y);
      }
    }
  });

  canvas.addEventListener('pointermove', (ev) => {
    const prev = activePointers.get(ev.pointerId);
    if (prev === undefined) return;
    const dx = ev.clientX - prev.x;
    const dy = ev.clientY - prev.y;
    activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

    if (activePointers.size === 1) {
      viewport.panX -= dx / viewport.pixelsPerMeter;
      viewport.panY += dy / viewport.pixelsPerMeter;
      render();
    } else if (activePointers.size === 2) {
      const pair = getPinchPair();
      if (pair === null) return;
      const dist = Math.hypot(pair[1].x - pair[0].x, pair[1].y - pair[0].y);
      if (lastPinchDist !== null && lastPinchDist > 0 && dist > 0) {
        const rect = canvas.getBoundingClientRect();
        const midX = (pair[0].x + pair[1].x) / 2 - rect.left;
        const midY = (pair[0].y + pair[1].y) / 2 - rect.top;
        const before = screenToMeters(midX, midY, viewport);
        viewport.pixelsPerMeter = Math.max(
          5,
          Math.min(100, viewport.pixelsPerMeter * (dist / lastPinchDist)),
        );
        const after = screenToMeters(midX, midY, viewport);
        viewport.panX += before[0] - after[0];
        viewport.panY += before[1] - after[1];
        render();
      }
      lastPinchDist = dist;
    }
  });

  const handlePointerEnd = (ev: PointerEvent): void => {
    activePointers.delete(ev.pointerId);
    if (activePointers.size < 2) {
      lastPinchDist = null;
    }
  };
  canvas.addEventListener('pointerup', handlePointerEnd);
  canvas.addEventListener('pointercancel', handlePointerEnd);
  canvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const before = screenToMeters(ev.clientX - rect.left, ev.clientY - rect.top, viewport);
    viewport.pixelsPerMeter = Math.max(
      5,
      Math.min(100, viewport.pixelsPerMeter * (ev.deltaY < 0 ? 1.1 : 0.9)),
    );
    const after = screenToMeters(ev.clientX - rect.left, ev.clientY - rect.top, viewport);
    viewport.panX += before[0] - after[0];
    viewport.panY += before[1] - after[1];
    render();
  });

  resizeCanvas();
  const initialMapUrl =
    new URLSearchParams(window.location.search).get('map') ?? './sample-map.json';
  void fetch(initialMapUrl)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP error'))))
    .then((data: unknown) => loadMap(data))
    .catch(() => {
      // Offline or no sample
    });
}
