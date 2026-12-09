/**
 * Formats a canonical QR anchor payload string: `indoornav:v1:<mapId>:<anchorId>`.
 *
 * @param mapId - Venue map identifier.
 * @param anchorId - QR anchor identifier.
 * @returns Canonical payload string.
 */
export function formatQrPayload(mapId: string, anchorId: string): string {
  return `indoornav:v1:${mapId}:${anchorId}`;
}

/**
 * Parses a canonical `indoornav:v1:<mapId>:<anchorId>` QR payload string.
 *
 * @param payload - Raw decoded QR payload string.
 * @returns `{ mapId, anchorId }` or `null` if invalid.
 */
export function parseQrPayload(payload: string): { mapId: string; anchorId: string } | null {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'indoornav' || parts[1] !== 'v1') {
    return null;
  }
  const mapId = parts[2];
  const anchorId = parts[3];
  if (
    mapId === undefined ||
    anchorId === undefined ||
    mapId.length === 0 ||
    anchorId.length === 0
  ) {
    return null;
  }
  return { mapId, anchorId };
}
