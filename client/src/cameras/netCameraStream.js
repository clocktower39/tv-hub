// Turns a network camera's stream from the server into a MediaStream, so
// the Watch page can treat it like a phone broadcast: show it live and
// record it for delay and replay.
//
// The server passes the camera's own H.264 on as fragmented MP4
// (/api/cameras/:id/stream.mp4). That is fed to a hidden <video> through
// Media Source Extensions, kept close to the newest frame, and
// video.captureStream() gives the MediaStream.
//
// Where that can't work (an H.265 camera, or a browser without Media Source
// Extensions or captureStream, like Safari) it falls back to the server's
// JPEG version of the stream, which costs the Pi more but plays anywhere.

import { startPiCameraStream } from "../picam/piCameraStream";

const RECONNECT_MS = 2000;
const STALL_MS = 3000;
// No bytes for this long and the connection is presumed dead: reconnect.
const DEAD_MS = 8000;
// The server waits up to 15 s for the camera's first video.
const FIRST_BYTE_MS = 20_000;
// How far behind the newest frame the hidden video may drift before it is
// nudged (played slightly fast) or jumped forward.
const NUDGE_BEHIND_S = 0.6;
const JUMP_BEHIND_S = 2;
const KEEP_BEHIND_S = 10;
const MAX_QUEUE_BYTES = 12 * 1024 * 1024;

const captureOf = (video) =>
  video.captureStream ? video.captureStream() : video.mozCaptureStream();

function canPlayDirect() {
  const proto = window.HTMLVideoElement?.prototype;
  return (
    typeof window.MediaSource === "function" &&
    Boolean(proto && (proto.captureStream || proto.mozCaptureStream))
  );
}

export const cameraStreamURL = (apiBase, id, kind, sub) =>
  `${apiBase}/api/cameras/${encodeURIComponent(id)}/stream.${kind}${sub ? "?sub=1" : ""}`;

// onStatus(status, detail): "connecting" | "live" | "stalled" |
// "reconnecting" | "unavailable" (the camera was removed) | "error" (detail
// is the server's reason; it keeps retrying).
// Returns { stream, stop }. `stream` is a getter: read it again on every
// "live", since a reconnect makes a new one.
export function startNetCameraStream(apiBase, id, { onStatus, sub = false } = {}) {
  let stopped = false;
  let status = null;
  let fallback = null; // the JPEG pipeline, once we've had to switch to it
  let controller = null;
  let pipeline = null; // { video, source, buffer, queue, queued, stream }
  let lastByteAt = 0;
  let retryTimer = null;

  const setStatus = (next, detail) => {
    if (stopped || (next === status && !detail)) return;
    status = next;
    onStatus?.(next, detail);
  };

  const switchToJpeg = () => {
    closePipeline();
    fallback = startPiCameraStream(cameraStreamURL(apiBase, id, "mjpeg", sub), {
      onStatus: (next, detail) => {
        status = next;
        if (!stopped) onStatus?.(next, detail);
      },
    });
  };

  function closePipeline() {
    const old = pipeline;
    pipeline = null;
    if (!old) return;
    clearInterval(old.timer);
    old.video.pause();
    old.video.removeAttribute("src");
    old.video.load();
    URL.revokeObjectURL(old.url);
  }

  // A fresh <video> + MediaSource for each connection: a restarted stream
  // has a new header and timestamps that start over.
  function openPipeline(codec) {
    const type = `video/mp4; codecs="${codec}"`;
    if (!window.MediaSource.isTypeSupported(type)) return null;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    const source = new MediaSource();
    const url = URL.createObjectURL(source);
    const made = { video, source, url, buffer: null, queue: [], queued: 0, stream: null, live: false };
    video.src = url;

    const pump = () => {
      const { buffer } = made;
      if (!buffer || buffer.updating || made.queue.length === 0) return;
      const chunk = made.queue.shift();
      made.queued -= chunk.length;
      try {
        buffer.appendBuffer(chunk);
      } catch {
        // The buffer is full or broken; start over.
        controller?.abort();
      }
    };
    made.pump = pump;

    source.addEventListener("sourceopen", () => {
      if (made.buffer || pipeline !== made) return;
      try {
        made.buffer = source.addSourceBuffer(type);
      } catch {
        controller?.abort();
        return;
      }
      made.buffer.addEventListener("updateend", pump);
      pump();
    });

    // Stay near the newest frame, and don't keep old video in memory.
    made.timer = setInterval(() => {
      const ranges = video.buffered;
      if (!ranges.length) return;
      const start = ranges.start(ranges.length - 1);
      const end = ranges.end(ranges.length - 1);
      const behind = end - video.currentTime;
      if (video.currentTime < start || behind > JUMP_BEHIND_S) {
        video.currentTime = Math.max(start, end - 0.1);
      }
      video.playbackRate = behind > NUDGE_BEHIND_S ? 1.1 : 1;
      if (video.paused) video.play().catch(() => {});
      const { buffer } = made;
      if (buffer && !buffer.updating && ranges.start(0) < video.currentTime - KEEP_BEHIND_S * 2) {
        try {
          buffer.remove(0, video.currentTime - KEEP_BEHIND_S);
        } catch {
          // Next time.
        }
      }
    }, 500);

    video.addEventListener("playing", () => {
      if (pipeline !== made || made.live) return;
      made.stream = captureOf(video);
      const announce = () => {
        if (pipeline !== made || made.live) return;
        if (made.stream.getVideoTracks().length === 0) return;
        made.live = true;
        setStatus("live");
      };
      made.stream.addEventListener("addtrack", announce);
      announce();
    });
    video.addEventListener("error", () => controller?.abort());
    video.play().catch(() => {});
    return made;
  }

  // One connection. Resolves to "ended" | "error" | "unavailable" | "jpeg".
  const read = async () => {
    controller = new AbortController();
    lastByteAt = performance.now() + (FIRST_BYTE_MS - DEAD_MS);
    let response;
    try {
      response = await fetch(cameraStreamURL(apiBase, id, "mp4", sub), {
        cache: "no-store",
        signal: controller.signal,
      });
    } catch {
      return "error";
    }
    if (response.status === 404) return "unavailable";
    if (response.status === 415) return "jpeg"; // not H.264
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => ({}));
      setStatus("error", body.error || "The camera isn't sending video.");
      return "error";
    }
    const codec = response.headers.get("X-Camera-Codec") || "";
    const made = codec.startsWith("avc1.") ? openPipeline(codec) : null;
    if (!made) {
      controller.abort();
      return "jpeg";
    }
    pipeline = made;
    const reader = response.body.getReader();
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch {
        return "error";
      }
      if (chunk.done || stopped) return "ended";
      lastByteAt = performance.now();
      if (status === "stalled" && made.live) setStatus("live");
      made.queue.push(chunk.value);
      made.queued += chunk.value.length;
      if (made.queued > MAX_QUEUE_BYTES) {
        // The video isn't taking it in (a sleeping tab); start over later.
        controller.abort();
        return "error";
      }
      made.pump();
    }
  };

  const run = async () => {
    setStatus("connecting");
    while (!stopped) {
      const result = await read();
      lastByteAt = 0;
      if (stopped) return;
      if (result === "unavailable") {
        closePipeline();
        setStatus("unavailable");
        return;
      }
      if (result === "jpeg") {
        switchToJpeg();
        return;
      }
      closePipeline();
      if (status !== "error") setStatus("reconnecting");
      await new Promise((resolve) => {
        retryTimer = setTimeout(resolve, RECONNECT_MS);
      });
    }
  };

  const watchdog = setInterval(() => {
    if (!lastByteAt) return;
    const quiet = performance.now() - lastByteAt;
    if (status === "live" && quiet > STALL_MS) setStatus("stalled");
    if (quiet > DEAD_MS) {
      lastByteAt = 0;
      controller?.abort(); // read() fails and run() reconnects
    }
  }, 1000);

  if (canPlayDirect()) queueMicrotask(run);
  else switchToJpeg();

  return {
    get stream() {
      return fallback ? fallback.stream : pipeline?.stream ?? null;
    },
    stop() {
      stopped = true;
      clearInterval(watchdog);
      clearTimeout(retryTimer);
      controller?.abort();
      closePipeline();
      fallback?.stop();
    },
  };
}
