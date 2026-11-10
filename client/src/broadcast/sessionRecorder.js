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
// An encoder that fails sooner than this after starting isn't retried.
const RETRY_AFTER_MS = 2000;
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
  // onFailed(message) is called when recording stops working partway (the
  // encoder gave up, or a new part couldn't start). What was recorded until
  // then is still saved by stop().
  constructor({ onFailed } = {}) {
    this.mimeType = pickMimeType();
    this.onFailed = onFailed;
    this.current = null;
    this.pending = [];
    this.startedAt = Date.now();
    this.stopped = false;
    this.timer = setInterval(() => this.checkRollover(), 1000);
    activeRecorders += 1;
  }

  // Records `track`; a different track than the current one starts a part.
  // Returns false when recording couldn't start.
  follow(track) {
    if (this.stopped || !track) return false;
    if (this.current?.track === track) return true;
    this.endPart();
    return this.startPart(track);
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

  // --- internals ---------------------------------------------------------

  fail(message) {
    if (!this.stopped) this.onFailed?.(message);
  }

  checkRollover() {
    const part = this.current;
    if (!part || part.track.readyState !== "live") return;
    if (frameSize(part.track) !== part.size) {
      this.endPart();
      if (!this.startPart(part.track)) {
        this.fail("Recording stopped when the picture size changed.");
      }
    }
  }

  // Starts a part on `track`. Returns false (and records nothing) when the
  // browser refuses.
  startPart(track) {
    if (this.stopped || !track || track.readyState !== "live") return false;
    const part = {
      recorder: null,
      track,
      chunks: [],
      size: frameSize(track),
      startedAt: Date.now(),
    };
    try {
      const recorder = new MediaRecorder(new MediaStream([track]), {
        ...(this.mimeType ? { mimeType: this.mimeType } : {}),
        videoBitsPerSecond: bitrateFor(track),
      });
      part.recorder = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data?.size) part.chunks.push(event.data);
      };
      part.done = new Promise((resolve) => {
        recorder.onstop = () => {
          resolve(this.toClip(part));
          if (this.current !== part) return;
          // Stopped by itself. A camera that ended (tab hidden) comes back as
          // a new track and follow() starts the next part; a live track means
          // the encoder gave up, so try again unless it gave up straight away.
          this.current = null;
          if (track.readyState !== "live") return;
          const ranLongEnough = Date.now() - part.startedAt > RETRY_AFTER_MS;
          if (!ranLongEnough || !this.startPart(track)) {
            this.fail("The phone stopped recording.");
          }
        };
      });
      recorder.onerror = (event) => {
        console.warn("Recording error", event.error ?? event);
        if (recorder.state !== "inactive") recorder.stop();
      };
      recorder.start(CHUNK_MS);
    } catch (error) {
      console.warn("Recording unavailable", error);
      return false;
    }
    this.pending.push(part.done);
    this.current = part;
    return true;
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
