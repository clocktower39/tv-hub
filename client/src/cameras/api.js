// Calls to /api/cameras (see server/cameras/index.js). They go through
// adminFetch, which asks for the admin PIN when one is set and the call
// changes the setup.
import { adminFetch } from "../admin/adminStore";

export async function camerasApi(apiBase, path = "", { method = "GET", body } = {}) {
  const response = await adminFetch(`${apiBase}/api/cameras${path}`, {
    method,
    cache: "no-store",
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
