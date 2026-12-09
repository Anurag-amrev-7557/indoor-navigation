import { formatQrPayload, parseQrPayload } from '@indoor-nav/core';
import type { QrAnchor, VenueMap } from '@indoor-nav/core';
import QRCode from 'qrcode';

export { formatQrPayload, parseQrPayload };

/**
 * Supported printed QR label side lengths in centimetres.
 */
export type QrLabelSizeCm = 8 | 10 | 12;

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * Generates a printable A4 HTML sheet containing one scannable QR label per `QrAnchor`
 * (error correction level `M`), facing-direction arrow, anchor/level names, payload text,
 * and `mapId` / `schemaVersion`.
 *
 * @param map - `VenueMap` containing `qrAnchors` and `levels`.
 * @param sizeCm - Printed QR code side length in cm (`8`, `10`, or `12`). Default `8`.
 * @returns Complete HTML document string ready for `window.print()`.
 */
export async function generateQrSheetHtml(
  map: VenueMap,
  sizeCm: QrLabelSizeCm = 8,
): Promise<string> {
  const levelNameByOrd = new Map(map.levels.map((l) => [l.ordinal, l.name]));
  const cards: string[] = [];

  for (const anchor of map.qrAnchors) {
    const svg = await QRCode.toString(anchor.payload, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 1,
    });
    const levelName =
      levelNameByOrd.get(anchor.levelOrdinal) ?? `Level ${String(anchor.levelOrdinal)}`;
    cards.push(renderQrCard(anchor, levelName, map.id, map.schemaVersion, svg, sizeCm));
  }

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>QR Sheet — ${escapeHtml(map.name)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 0; padding: 12px; }
    header { border-bottom: 1px solid #cbd5e1; padding-bottom: 8px; margin-bottom: 12px; font-size: 0.9rem; }
    .grid { display: flex; flex-wrap: wrap; gap: 10mm; }
    .card { border: 1px solid #334155; padding: 4mm; border-radius: 3mm; break-inside: avoid; width: ${String(sizeCm + 1.5)}cm; }
    .qr svg { width: ${String(sizeCm)}cm; height: ${String(sizeCm)}cm; display: block; }
    .meta { font-size: 10pt; margin-top: 3mm; }
    .payload { font-family: monospace; font-size: 8pt; word-break: break-all; color: #334155; margin-top: 2mm; }
    .arrow-row { display: flex; align-items: center; gap: 6px; margin-top: 2mm; font-size: 9pt; }
  </style>
</head>
<body>
  <header>
    <strong>${escapeHtml(map.name)}</strong> (${escapeHtml(map.id)} v${escapeHtml(map.schemaVersion)}) —
    Recommended minimum printed QR size: <strong>8 &times; 8 cm</strong> for arm's-length scanning (selected: ${String(sizeCm)} &times; ${String(sizeCm)} cm).
  </header>
  <div class="grid">
    ${cards.join('\n    ')}
  </div>
</body>
</html>
`;
}

function renderQrCard(
  anchor: QrAnchor,
  levelName: string,
  mapId: string,
  mapVersion: string,
  qrSvg: string,
  _sizeCm: QrLabelSizeCm,
): string {
  return `<div class="card">
      <div class="qr">${qrSvg}</div>
      <div class="meta"><strong>${escapeHtml(anchor.id)}</strong> &bull; ${escapeHtml(levelName)}</div>
      <div class="arrow-row">
        <svg width="20" height="20" viewBox="0 0 24 24" style="transform: rotate(${String(anchor.headingDeg)}deg)">
          <path d="M12 2 L19 14 L14 14 L14 22 L10 22 L10 14 L5 14 Z" fill="#0f172a"/>
        </svg>
        <span>Facing ${String(Math.round(anchor.headingDeg))}&deg; (toward wall)</span>
      </div>
      <div class="payload">${escapeHtml(anchor.payload)}</div>
      <div class="payload">${escapeHtml(mapId)} / v${escapeHtml(mapVersion)}</div>
    </div>`;
}
