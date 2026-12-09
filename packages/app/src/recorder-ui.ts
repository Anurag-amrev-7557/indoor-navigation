import { parseVenueMap } from '@indoor-nav/core';
import type { PlatformKind, VenueMap } from '@indoor-nav/core';
import { RecordingSession } from './recorder.js';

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
  if (el === null) throw new Error(`Missing element #${id}`);
  return el;
}

export function initRecorderUi(): void {
  const mapFile = byId('mapFile') as HTMLInputElement;
  const mapStatus = byId('mapStatus');
  const deviceModelInput = byId('deviceModel') as HTMLInputElement;
  const enableSensorsBtn = byId('enableSensorsBtn') as HTMLButtonElement;
  const sensorStatus = byId('sensorStatus');
  const startBtn = byId('startBtn') as HTMLButtonElement;
  const stopBtn = byId('stopBtn') as HTMLButtonElement;
  const recordStatus = byId('recordStatus');
  const liveStats = byId('liveStats');
  const poiSelect = byId('poiSelect') as HTMLSelectElement;
  const checkpointBtn = byId('checkpointBtn') as HTMLButtonElement;
  const anchorSelect = byId('anchorSelect') as HTMLSelectElement;
  const anchorBtn = byId('anchorBtn') as HTMLButtonElement;
  const downloadBtn = byId('downloadBtn') as HTMLButtonElement;
  const shareBtn = byId('shareBtn') as HTMLButtonElement;

  let loadedMap: VenueMap | null = null;
  let sensorsEnabled = false;
  let session: RecordingSession | null = null;
  let wakeLock: WakeLockSentinel | null = null;
  let lastExportedNdjson: string | null = null;

  function refreshButtons(): void {
    const ready = loadedMap !== null && sensorsEnabled;
    const state = session?.getState() ?? 'idle';
    startBtn.disabled = !ready || state === 'calibrating' || state === 'recording';
    stopBtn.disabled = state !== 'calibrating' && state !== 'recording';
    const recording = state === 'recording';
    poiSelect.disabled = !recording;
    checkpointBtn.disabled = !recording;
    anchorSelect.disabled = !recording;
    anchorBtn.disabled = !recording;
    const hasExport = lastExportedNdjson !== null;
    downloadBtn.disabled = !hasExport;
    shareBtn.disabled = !hasExport || typeof navigator.share !== 'function';
  }

  mapFile.addEventListener('change', () => {
    const file = mapFile.files?.[0];
    if (file === undefined) return;
    void file.text().then((text) => {
      const parsed = parseVenueMap(JSON.parse(text) as unknown);
      if (!parsed.success) {
        mapStatus.textContent = `Invalid map: ${parsed.error.issues[0]?.message ?? 'unknown error'}`;
        loadedMap = null;
        refreshButtons();
        return;
      }
      loadedMap = parsed.data;
      mapStatus.textContent = `Loaded "${loadedMap.name}" (${String(loadedMap.levels.length)} levels)`;

      poiSelect.innerHTML = '';
      for (const level of loadedMap.levels) {
        for (const poi of level.pois) {
          const opt = document.createElement('option');
          opt.value = poi.id;
          opt.textContent = `L${String(level.ordinal)}: ${poi.name}`;
          poiSelect.appendChild(opt);
        }
      }

      anchorSelect.innerHTML = '';
      for (const anchor of loadedMap.qrAnchors) {
        const opt = document.createElement('option');
        opt.value = anchor.id;
        opt.textContent = `L${String(anchor.levelOrdinal)}: ${anchor.id}`;
        anchorSelect.appendChild(opt);
      }

      refreshButtons();
    });
  });

  enableSensorsBtn.addEventListener('click', () => {
    void (async () => {
      const motionCtor = DeviceMotionEvent as unknown as DeviceEventWithPermission;
      const orientCtor = DeviceOrientationEvent as unknown as DeviceEventWithPermission;

      if (typeof motionCtor.requestPermission === 'function') {
        const res = await motionCtor.requestPermission();
        if (res !== 'granted') {
          sensorStatus.textContent = 'Motion permission denied.';
          return;
        }
      }
      if (typeof orientCtor.requestPermission === 'function') {
        const res = await orientCtor.requestPermission();
        if (res !== 'granted') {
          sensorStatus.textContent = 'Orientation permission denied.';
          return;
        }
      }

      window.addEventListener('devicemotion', (ev) => {
        if (session === null) return;
        const ag = ev.accelerationIncludingGravity;
        const rr = ev.rotationRate;
        session.onMotion(
          performance.now(),
          [ag?.x ?? 0, ag?.y ?? 0, ag?.z ?? 0],
          [rr?.alpha ?? null, rr?.beta ?? null, rr?.gamma ?? null],
          ev.interval,
        );

        const st = session.getState();
        const stats = session.getStats();
        recordStatus.textContent =
          st === 'calibrating' ? 'Calibrating... hold phone still (3 s)' : `State: ${st}`;
        liveStats.textContent = `Samples: ${String(stats.motionCount)} | Rate: ${stats.measuredRateHz.toFixed(1)} Hz | Steps: ${String(stats.liveStepCount)}`;
        refreshButtons();
      });

      const handleOrientation = (ev: Event, forceAbsolute: boolean): void => {
        if (session === null) return;
        const o = ev as SafariOrientationEvent;
        session.onOrientation(
          performance.now(),
          o.alpha,
          o.beta,
          o.gamma,
          forceAbsolute || o.absolute,
          o.webkitCompassHeading,
        );
      };

      window.addEventListener('deviceorientationabsolute', (ev) => {
        handleOrientation(ev, true);
      });
      window.addEventListener('deviceorientation', (ev) => {
        handleOrientation(ev, false);
      });

      sensorsEnabled = true;
      sensorStatus.textContent = 'Sensors active.';
      refreshButtons();
    })();
  });

  startBtn.addEventListener('click', () => {
    if (loadedMap === null) return;
    const ua = navigator.userAgent;
    session = new RecordingSession(
      loadedMap,
      deviceModelInput.value.trim(),
      ua,
      detectPlatform(ua),
    );
    session.startCalibration(performance.now());
    lastExportedNdjson = null;
    recordStatus.textContent = 'Calibrating... hold phone still (3 s)';

    if ('wakeLock' in navigator) {
      void navigator.wakeLock
        .request('screen')
        .then((sentinel) => {
          wakeLock = sentinel;
        })
        .catch(() => {
          // Optional
        });
    }
    refreshButtons();
  });

  stopBtn.addEventListener('click', () => {
    if (session === null) return;
    session.stop();
    lastExportedNdjson = session.exportNdjson();
    recordStatus.textContent = 'Stopped. Ready to export.';
    if (wakeLock !== null) {
      void wakeLock.release();
      wakeLock = null;
    }
    refreshButtons();
  });

  checkpointBtn.addEventListener('click', () => {
    if (session !== null && poiSelect.value.length > 0) {
      session.logCheckpoint(performance.now(), poiSelect.value);
    }
  });

  anchorBtn.addEventListener('click', () => {
    if (session !== null && anchorSelect.value.length > 0) {
      session.logAnchorScan(performance.now(), anchorSelect.value);
    }
  });

  downloadBtn.addEventListener('click', () => {
    if (lastExportedNdjson === null) return;
    const blob = new Blob([lastExportedNdjson], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `indoornav-walk-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`;
    a.click();
    URL.revokeObjectURL(url);
  });

  shareBtn.addEventListener('click', () => {
    if (lastExportedNdjson === null || typeof navigator.share !== 'function') return;
    const file = new File([lastExportedNdjson], 'indoornav-walk.ndjson', {
      type: 'application/x-ndjson',
    });
    void navigator.share({ title: 'IndoorNav Walk Log', files: [file] });
  });

  refreshButtons();
}
