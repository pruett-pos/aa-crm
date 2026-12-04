// Map math for the "place pin on the roof" picker. Pure, so the server and the browser use the same code.
// Google Static Maps (scale 1, 640x640): the image center is the map center, and the world is 256 * 2^zoom pixels wide (Web Mercator).
export const MAP_PX = 640;
export const MIN_ZOOM = 17;
export const MAX_ZOOM = 21;
export const START_ZOOM = 19;
/** The Mercator formula stops being usable near the poles; nothing A&A does is anywhere near them. */
const MAX_LAT = 85;

export type LatLng = { lat: number; lng: number };

export const validLatLng = (p: { lat: unknown; lng: unknown }): p is LatLng =>
  typeof p.lat === "number" && typeof p.lng === "number" && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= MAX_LAT && Math.abs(p.lng) <= 180;

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(Number.isFinite(z) ? z : START_ZOOM)));

const worldPx = (zoom: number) => 256 * 2 ** zoom;
function toWorld(p: LatLng, zoom: number) {
  const w = worldPx(zoom);
  const s = Math.sin((p.lat * Math.PI) / 180);
  return { x: ((p.lng + 180) / 360) * w, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * w };
}
function fromWorld(x: number, y: number, zoom: number): LatLng {
  const w = worldPx(zoom);
  const lng = (x / w) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / w;
  return { lat: (180 / Math.PI) * Math.atan(Math.sinh(n)), lng };
}

/** The point under pixel (px, py) of a map image whose top-left is (0,0) and whose center is `center`. */
export function pixelToLatLng(center: LatLng, zoom: number, px: number, py: number): LatLng {
  const c = toWorld(center, zoom);
  return fromWorld(c.x + (px - MAP_PX / 2), c.y + (py - MAP_PX / 2), zoom);
}

/** Where a point lands in the image (pixels from the top-left). May be outside 0..MAP_PX when it is off the visible map. */
export function latLngToPixel(center: LatLng, zoom: number, p: LatLng): { x: number; y: number } {
  const c = toWorld(center, zoom), q = toWorld(p, zoom);
  return { x: q.x - c.x + MAP_PX / 2, y: q.y - c.y + MAP_PX / 2 };
}

/** Move the map center by (dx, dy) pixels (east and south are positive). */
export function panCenter(center: LatLng, zoom: number, dx: number, dy: number): LatLng {
  return pixelToLatLng(center, zoom, MAP_PX / 2 + dx, MAP_PX / 2 + dy);
}
