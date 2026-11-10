// Turns the server's Pi camera MJPEG stream (/api/picam/stream.mjpeg) into a
// MediaStream, so the Watch page can treat it like a phone broadcast: show
// it live and record it for delay and replay.
//
// Frames are read with fetch() rather than an <img>, so the page knows when
// each one arrives (to report stalls) and can reconnect by itself. Each JPEG
// is decoded and drawn into a canvas; canvas.captureStream() gives the
// MediaStream, with one video frame per drawn camera frame.

const RECONNECT_MS = 1500;
const STALL_MS = 3000;
// No bytes at all for this long and the connection is presumed dead (a
// half-open socket after a Wi-Fi drop never errors by itself): reconnect.
const DEAD_MS = 8000;
const HEADER_END = [13, 10, 13, 10]; // \r\n\r\n
const MAX_HEADER_BYTES = 1024;

function indexOfBytes(data, pattern, from = 0) {
  outer: for (let i = from; i <= data.length - pattern.length; i += 1) {
    for (let j = 0; j < pattern.length; j += 1) {
      if (data[i + j] !== pattern[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function concat(a, b) {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export function piCameraURL(apiBase) {
  return `${apiBase}/api/picam/stream.mjpeg`;
}

export async function fetchPiCameraStatus(apiBase) {
  try {
    const response = await fetch(`${apiBase}/api/picam/status`, {
      cache: "no-store",
    });
    if (!response.ok) return { available: false };
    return await response.json();
  } catch {
    return { available: false };
  }
}

// onStatus(status, detail): "connecting" | "live" | "stalled" |
// "reconnecting" | "unavailable". Returns { stream, stop }.
export function startPiCameraStream(url, { onStatus } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext("2d");
  const stream = canvas.captureStream();
  let stopped = false;
  let controller = null;
  let status = null;
  let lastFrameAt = 0;
  let decoding = false;
  let queued = null; // newest frame waiting while one decodes
  let reconnectTimer = null;
  let lastByteAt = 0; // while a read is running; 0 between reads

  const setStatus = (next, detail) => {
    if (stopped || next === status) return;
    status = next;
    onStatus?.(next, detail);
  };

  const draw = async (jpeg) => {
    if (decoding) {
      queued = jpeg; // only the newest matters
      return;
    }
    decoding = true;
    try {
      const bitmap = await createImageBitmap(
        new Blob([jpeg], { type: "image/jpeg" })
      );
      if (!stopped) {
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        context.drawImage(bitmap, 0, 0);
        lastFrameAt = performance.now();
        setStatus("live");
      }
      bitmap.close?.();
    } catch {
      // A damaged frame; the next one replaces it.
    } finally {
      decoding = false;
    }
    if (queued && !stopped) {
      const next = queued;
      queued = null;
      draw(next);
    }
  };

  const read = async () => {
    controller = new AbortController();
    lastByteAt = performance.now();
    let response;
    try {
      response = await fetch(url, { cache: "no-store", signal: controller.signal });
    } catch {
      return "error";
    }
    if (response.status === 404) return "unavailable";
    if (!response.ok || !response.body) return "error";

    const reader = response.body.getReader();
    let buffer = new Uint8Array(0);
    let need = null; // bytes of the current frame still to read
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch {
        return "error";
      }
      if (chunk.done || stopped) return "ended";
      lastByteAt = performance.now();
      buffer = concat(buffer, chunk.value);

      for (;;) {
        if (need === null) {
          const end = indexOfBytes(buffer, HEADER_END);
          if (end < 0) {
            // Shouldn't happen; drop junk rather than grow forever.
            if (buffer.length > MAX_HEADER_BYTES) buffer = new Uint8Array(0);
            break;
          }
          const header = new TextDecoder().decode(buffer.subarray(0, end));
          const match = /content-length:\s*(\d+)/i.exec(header);
          buffer = buffer.subarray(end + HEADER_END.length);
          if (!match) continue;
          need = Number(match[1]);
        }
        if (buffer.length < need) break;
        draw(buffer.slice(0, need));
        buffer = buffer.subarray(need);
        need = null;
      }
    }
  };

  const run = async () => {
    setStatus("connecting");
    while (!stopped) {
      const result = await read();
      lastByteAt = 0;
      if (stopped) return;
      if (result === "unavailable") {
        setStatus("unavailable");
        return;
      }
      setStatus("reconnecting");
      await new Promise((resolve) => {
        reconnectTimer = setTimeout(resolve, RECONNECT_MS);
      });
    }
  };

  const stallTimer = setInterval(() => {
    if (status === "live" && performance.now() - lastFrameAt > STALL_MS) {
      setStatus("stalled");
    }
    if (lastByteAt && performance.now() - lastByteAt > DEAD_MS) {
      lastByteAt = 0;
      controller?.abort(); // read() then fails and run() reconnects
    }
  }, 1000);

  // Started a tick later, so the caller has the returned handle before the
  // first status arrives.
  queueMicrotask(run);

  return {
    stream,
    stop() {
      stopped = true;
      clearInterval(stallTimer);
      clearTimeout(reconnectTimer);
      controller?.abort();
      stream.getTracks().forEach((track) => track.stop());
    },
  };
}
