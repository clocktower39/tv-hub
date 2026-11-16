// Calls to /api/clips (see server/clips/index.js): the videos kept on the Pi.
// They go through adminFetch, which asks for the admin PIN when one is set
// and the call needs it (only deleting does).
import { adminFetch } from "../admin/adminStore";
import { camerasApi } from "../cameras/api";

export async function clipsApi(apiBase, path = "", { method = "GET", body } = {}) {
  let response;
  try {
    response = await adminFetch(`${apiBase}/api/clips${path}`, {
      method,
      cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error("Can't reach the TV Hub server."), { code: "SERVER" });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || "That didn't work."), { code: data.code });
  }
  return data;
}

// The clip the server answered with. When older clips were deleted to make
// room for it, they are listed in `removed` ([] otherwise); `note` is a
// sentence to show (a camera clip that came out shorter than asked), or null.
const savedClip = (data) => ({ ...data.clip, removed: data.removed ?? [], note: data.note ?? null });

// Saves a recording (a Blob of WebM or MP4 video) on the Pi and resolves to
// the new clip: { id, name, source, createdAt, seconds, bytes, type,
// removed, note }.
//
//   name       what to call it
//   source     where it came from, short: "Channel 1" or a camera's name
//   seconds    its length, when known
//   onProgress called with 0…1 while it uploads
//   signal     an AbortSignal to cancel the upload
//
// Rejects with an Error whose message can be shown as is.
export function uploadClip(apiBase, blob, { name, source, seconds, onProgress, signal } = {}) {
  const query = new URLSearchParams();
  if (name) query.set("name", name);
  if (source) query.set("source", source);
  if (Number.isFinite(seconds) && seconds > 0) query.set("seconds", String(seconds));
  // The recorder's type can carry codecs ("video/webm;codecs=vp9,opus"),
  // which the server accepts. Some recorders give no type at all; theirs
  // is WebM. Anything else the server refuses.
  const type = blob.type || "video/webm";

  // XMLHttpRequest rather than fetch: it is the one that reports how much
  // has been sent, and the blob is streamed from disk, not read into memory.
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const failed = (message, code) => reject(Object.assign(new Error(message), { code }));
    request.open("POST", `${apiBase}/api/clips?${query}`);
    request.setRequestHeader("Content-Type", type);
    request.responseType = "json";
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    };
    request.onload = () => {
      const data = request.response || {};
      if (request.status >= 200 && request.status < 300 && data.clip) resolve(savedClip(data));
      else failed(data.error || "The clip couldn't be saved.", data.code);
    };
    request.onerror = () => failed("Can't reach the TV Hub server.", "SERVER");
    request.onabort = () => failed("Saving was cancelled.", "ABORTED");
    if (signal) {
      if (signal.aborted) {
        failed("Saving was cancelled.", "ABORTED");
        return;
      }
      signal.addEventListener("abort", () => request.abort(), { once: true });
    }
    request.send(blob);
  });
}

// The address of a clip's video, for a <video src> or a link. With
// { download: true } the browser saves it under the clip's name instead of
// playing it.
export const clipFileURL = (apiBase, id, { download = false } = {}) =>
  `${apiBase}/api/clips/${encodeURIComponent(id)}/file${download ? "?download=1" : ""}`;

// The link that opens the Clips page straight on one clip, playing; what the
// Share button and the QR code hand out.
export const clipPageURL = (id) =>
  `${window.location.origin}/clips?clip=${encodeURIComponent(id)}`;

// Saves the last `seconds` (5 to 300) of a camera that is kept recording on
// the Pi as a clip, and resolves to it (same shape as uploadClip's).
export async function saveCameraClip(apiBase, cameraId, seconds) {
  try {
    const data = await camerasApi(apiBase, `/${encodeURIComponent(cameraId)}/clip`, {
      method: "POST",
      body: { seconds },
    });
    return savedClip(data);
  } catch (problem) {
    // fetch itself failed (a TypeError): say so in plain words.
    if (!(problem instanceof TypeError)) throw problem;
    throw Object.assign(new Error("Can't reach the TV Hub server."), { code: "SERVER" });
  }
}
