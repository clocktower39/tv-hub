// Records everything the camera films during a broadcast, on the phone
// itself, at full camera quality. The TV's copy comes over Wi-Fi and can drop
// frames or quality; this one never touches the network.
//
// A recording is one or more parts. A part is one MediaRecorder file, and a
// new one starts when the camera track changes (camera switch, restart after
// the tab was hidden) or the frame size changes (rotation), because players
// don't handle those mid-file everywhere. Usually there's just one.
//
// Finished recordings are kept in this module, not in the page, so leaving
// the Broadcast tab (which stops the camera) doesn't lose them: the page
// shows them again when it opens.

const MIME_TYPES = [
  "video/mp4;codecs=avc1",
  "video/mp4", // iPhone Safari
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];
const CHUNK_MS = 1000;
const MIN_PART_MS = 500;
// Enough for a clean picture of fast movement without filling the phone:
// about 12 Mbps at 1080p30, 5.5 Mbps at 720p30.
const BITS_PER_PIXEL_FRAME = 0.2;
const MIN_BITRATE = 4_000_000;
const MAX_BITRATE = 40_000_000;

export const supportsSessionRecording =
  typeof window !== "undefined" &&
  typeof window.MediaRecorder === "function" &&
  typeof window.MediaStream === "function";

function pickMimeType() {
  if (typeof MediaRecorder.isTypeSupported !== "function") return "";
  return MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

function frameSize(track) {
  const { width, height } = track.getSettings();
  return `${width}x${height}`;
}

function bitrateFor(track) {
  const { width = 1280, height = 720, frameRate = 30 } = track.getSettings();
  const bits = width * height * frameRate * BITS_PER_PIXEL_FRAME;
  return Math.round(Math.min(MAX_BITRATE, Math.max(MIN_BITRATE, bits)));
}

// --- Finished recordings waiting to be saved -----------------------------

let unsaved = []; // [{ id, parts: [clip], startedAt, endedAt }]
const listeners = new Set();
let activeRecorders = 0;

function notify() {
  for (const listener of listeners) listener(unsaved);
}

export function getUnsavedRecordings() {
  return unsaved;
}

export function subscribeUnsaved(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function discardRecording(id) {
  unsaved = unsaved.filter((recording) => recording.id !== id);
  notify();
}

// Leaving the page while a recording waits to be saved would lose it.
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (event) => {
    if (unsaved.length || activeRecorders > 0) event.preventDefault();
  });
}

// --- Recording ---------------------------------------------------------

export class SessionRecorder {
  constructor() {
    this.mimeType = pickMimeType();
    this.parts = [];
    this.current = null;
    this.pending = [];
    this.startedAt = Date.now();
    this.stopped = false;
    this.timer = setInterval(() => this.checkRollover(), 1000);
    activeRecorders += 1;
  }

  // Records `track`; a different track than the current one starts a part.
  follow(track) {
    if (this.stopped || !track) return;
    if (this.current?.track === track) return;
    this.endPart();
    this.startPart(track);
  }

  // Ends the recording and adds it to the unsaved list. Resolves to it, or to
  // null when nothing was recorded.
  async stop() {
    if (this.stopped) return null;
    this.stopped = true;
    activeRecorders -= 1;
    clearInterval(this.timer);
    this.endPart();
    const parts = (await Promise.all(this.pending)).filter(Boolean);
    if (!parts.length) return null;
    const recording = {
      id: `${this.startedAt}`,
      parts,
      startedAt: parts[0].startedAt,
      endedAt: parts[parts.length - 1].endedAt,
    };
    unsaved = [...unsaved, recording];
    notify();
    return recording;
  }

  elapsedMs() {
    return Date.now() - this.startedAt;
  }

  // --- internals ---------------------------------------------------------

  checkRollover() {
    const part = this.current;
    if (!part || part.track.readyState !== "live") return;
    if (frameSize(part.track) !== part.size) {
      this.endPart();
      this.startPart(part.track);
    }
  }

  startPart(track) {
    if (this.stopped || !track || track.readyState !== "live") return;
    let recorder;
    try {
      recorder = new MediaRecorder(new MediaStream([track]), {
        ...(this.mimeType ? { mimeType: this.mimeType } : {}),
        videoBitsPerSecond: bitrateFor(track),
      });
    } catch (error) {
      console.warn("Recording unavailable", error);
      return;
    }
    const part = {
      recorder,
      track,
      chunks: [],
      size: frameSize(track),
      startedAt: Date.now(),
    };
    recorder.ondataavailable = (event) => {
      if (event.data?.size) part.chunks.push(event.data);
    };
    const done = new Promise((resolve) => {
      recorder.onstop = () => {
        resolve(this.toClip(part));
        // Stopped by itself (track ended): carry on when the camera returns.
        if (this.current === part) this.current = null;
      };
    });
    recorder.onerror = (event) => {
      console.warn("Recording error", event.error ?? event);
      if (recorder.state !== "inactive") recorder.stop();
    };
    this.pending.push(done);
    recorder.start(CHUNK_MS);
    this.current = part;
  }

  endPart() {
    const part = this.current;
    this.current = null;
    if (part && part.recorder.state !== "inactive") part.recorder.stop();
  }

  toClip(part) {
    const endedAt = Date.now();
    if (!part.chunks.length || endedAt - part.startedAt < MIN_PART_MS) {
      return null;
    }
    const mimeType =
      part.recorder.mimeType || part.chunks[0].type || this.mimeType;
    return {
      blob: new Blob(part.chunks, { type: mimeType.split(";")[0] }),
      mimeType,
      startedAt: part.startedAt,
      endedAt,
    };
  }
}
