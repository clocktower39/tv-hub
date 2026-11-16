// Calls to /api/cameras (see server/cameras/index.js). They go through
// adminFetch, which asks for the admin PIN when one is set and the call
// changes the setup.
import { adminFetch } from "../admin/adminStore";

export async function camerasApi(apiBase, path = "", { method = "GET", body, keepalive } = {}) {
  const response = await adminFetch(`${apiBase}/api/cameras${path}`, {
    method,
    cache: "no-store",
    keepalive,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || "That didn't work."), { code: data.code });
  }
  return data;
}

// `version` changes the address so the browser fetches a fresh picture.
export const snapshotURL = (apiBase, id, version = 0) =>
  `${apiBase}/api/cameras/${encodeURIComponent(id)}/snapshot.jpg?v=${version}`;

// Watch page sources for network cameras are saved as "net:<camera id>".
export const NET_PREFIX = "net:";
export const netSource = (id) => `${NET_PREFIX}${id}`;
export const netCameraId = (source) =>
  typeof source === "string" && source.startsWith(NET_PREFIX)
    ? source.slice(NET_PREFIX.length)
    : null;

// --- Moving a camera (pan / tilt / zoom; see server/cameras/ptz.js) -------

const ptzPath = (id, rest = "") => `/${encodeURIComponent(id)}/ptz${rest}`;

// What the camera can do: { ptz: true | false, panTilt, zoom, home,
// message }. The server asks the camera only the first time.
export const ptzStatus = (apiBase, id) => camerasApi(apiBase, ptzPath(id));

// The same, asking the camera again now.
export const ptzCheck = (apiBase, id) =>
  camerasApi(apiBase, ptzPath(id, "/check"), { method: "POST" });

// Keep moving at these speeds (each -1..1; right, up and zoom in are
// positive). The server stops the camera by itself shortly after the last
// call, so repeat it while a button is held.
export const ptzMove = (apiBase, id, { pan = 0, tilt = 0, zoom = 0 } = {}) =>
  camerasApi(apiBase, ptzPath(id), { method: "POST", body: { pan, tilt, zoom } });

// `keepalive` lets the request finish while the page is going away.
export const ptzStop = (apiBase, id, { keepalive = false } = {}) =>
  camerasApi(apiBase, ptzPath(id, "/stop"), { method: "POST", keepalive });

// Back to the camera's home position.
export const ptzHome = (apiBase, id) =>
  camerasApi(apiBase, ptzPath(id, "/home"), { method: "POST" });
