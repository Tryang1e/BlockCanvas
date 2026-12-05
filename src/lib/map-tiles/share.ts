/**
 * Map share links (a personal world's map for anyone with the link, to look around only): the link's
 * token format and the header the shared map's requests carry it in. Shared by the share page, the
 * dashboard, the tile API (src/lib/map-tiles/server.ts) and the map catalog (src/lib/native-map/catalog.ts).
 */

/** The request header the tile API reads a share link's token from. */
export const MAP_SHARE_HEADER = "X-Map-Share";

/** A share link's token: 24 random bytes in base64url (src/app/actions/worldMapShare.ts). */
const TOKEN = /^[A-Za-z0-9_-]{32}$/;

export function isMapShareToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN.test(value);
}

/** Where a share link opens (on the site's own origin). */
export function mapSharePath(token: string): string {
  return `/map/s/${token}`;
}

/**
 * The link to hand out, from the origin the dashboard runs on. The dashboard runs on the owner's creator
 * subdomain ({handle}.craftopia.work), but the link goes on the main site: it does not carry the owner's
 * handle, and the share page's way home is the main site's. Locally the same with localhost (keeping the
 * port); on any other host, that host. (The page itself opens on every host: proxy.ts lets /map/* through.)
 */
export function mapShareUrl(token: string, origin: string): string {
  const path = mapSharePath(token);
  let url: URL;
  try { url = new URL(origin); } catch { return path; }
  const host = url.hostname.toLowerCase();
  const port = url.port ? `:${url.port}` : "";
  if (host === "craftopia.work" || host.endsWith(".craftopia.work")) return `https://craftopia.work${port}${path}`;
  if (host.endsWith(".localhost")) return `${url.protocol}//localhost${port}${path}`;
  return `${url.origin}${path}`;
}
