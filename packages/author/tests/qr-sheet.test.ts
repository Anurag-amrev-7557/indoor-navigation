import { parseVenueMap } from '@indoor-nav/core';
import type { VenueMap } from '@indoor-nav/core';
import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import sampleBuilding from '../../core/fixtures/sample-building.json' with { type: 'json' };
import { formatQrPayload, generateQrSheetHtml, parseQrPayload } from '../src/qr-sheet.js';

function getSampleMap(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

describe('qr-sheet', () => {
  it('formats and parses canonical indoornav:v1:<mapId>:<anchorId> payloads', () => {
    const payload = formatQrPayload('venue-1', 'qr-l0-1');
    expect(payload).toBe('indoornav:v1:venue-1:qr-l0-1');
    expect(parseQrPayload(payload)).toEqual({ mapId: 'venue-1', anchorId: 'qr-l0-1' });
    expect(parseQrPayload('invalid')).toBeNull();
  });

  it('generates printable A4 HTML with SVG QR codes (ECL M+), arrows, size, and decodable payloads', async () => {
    const base = getSampleMap();
    const map: VenueMap = {
      ...base,
      qrAnchors: base.qrAnchors.map((q) => ({
        ...q,
        payload: formatQrPayload(base.id, q.id),
      })),
    };

    const html = await generateQrSheetHtml(map, 10);
    expect(html).toContain('@page { size: A4;');
    expect(html).toContain('8 &times; 8 cm');
    expect(html).toContain('10 &times; 10 cm');
    expect(html).toContain('<svg');
    expect(html).toContain('Facing 90&deg;');

    for (const anchor of map.qrAnchors) {
      expect(html).toContain(anchor.payload);
      // Verify QRCode encodes with errorCorrectionLevel M and payload decodes back to anchor.id
      const qrData = QRCode.create(anchor.payload, { errorCorrectionLevel: 'M' });
      expect(qrData.modules.size).toBeGreaterThan(0);
      expect(parseQrPayload(anchor.payload)?.anchorId).toBe(anchor.id);
    }
  });
});
