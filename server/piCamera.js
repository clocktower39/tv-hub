// Streams the Raspberry Pi camera module to browsers as MJPEG.
//
// Browsers can't open a Pi camera module themselves: on Raspberry Pi OS it is
// a libcamera device, not a USB-style (UVC) webcam, so getUserMedia doesn't
// list it. Instead the server runs rpicam-vid (libcamera-vid on older
// systems), which writes one JPEG per frame to stdout, and fans the frames
// out to every viewer as multipart/x-mixed-replace. Any <img> can show that,
// and the Watch page draws it into a canvas so delay and replay work too.
//
// The camera only runs while someone is watching, and stops a few seconds
// after the last viewer leaves. Only one process can hold the camera, so
// every viewer shares the same one.
//
// Settings (environment variables):
//   PICAM_WIDTH, PICAM_HEIGHT, PICAM_FPS   default 1280 x 720 at 30
//   PICAM_QUALITY                           JPEG quality 1-100, default 80
//   PICAM_ARGS                              extra rpicam-vid arguments,
//                                           e.g. "--hflip --vflip"
//   PICAM_CMD                               full command instead of
//                                           rpicam-vid (it must write
//                                           concatenated JPEGs to stdout)

const { spawn, spawnSync } = require("child_process");
const path = require("path");

const BOUNDARY = "tvhubframe";
const STOP_AFTER_IDLE_MS = 5000;
const RESTART_DELAY_MS = 2000;
// A frame this big means the stream is out of step; start over.
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

const splitArgs = (text) => (text || "").split(/\s+/).filter(Boolean);

// Plain-language versions of the usual rpicam-vid failures.
function explain(reason) {
  if (/no cameras available/i.test(reason)) {
    return "No camera detected. Check the ribbon cable is in the right way round at both ends, then reboot the Pi.";
  }
  if (/busy|in use|failed to acquire/i.test(reason)) {
    return "The camera is in use by another program (close rpicam-hello or any other camera app).";
  }
  return reason;
}

function findTool() {
  for (const tool of ["rpicam-vid", "libcamera-vid"]) {
    const found = spawnSync("sh", ["-c", `command -v ${tool}`], {
      encoding: "utf8",
    });
    if (found.status === 0 && found.stdout.trim()) return tool;
  }
  return null;
}

function cameraCommand() {
  if (process.env.PICAM_CMD) {
    const [command, ...args] = splitArgs(process.env.PICAM_CMD);
    return { command, args };
  }
  const tool = findTool();
  if (!tool) return null;
  const width = Number(process.env.PICAM_WIDTH) || 1280;
  const height = Number(process.env.PICAM_HEIGHT) || 720;
  const fps = Number(process.env.PICAM_FPS) || 30;
  const quality = Number(process.env.PICAM_QUALITY) || 80;
  return {
    command: tool,
    args: [
      "--timeout", "0", // run until stopped
      "--nopreview",
      "--codec", "mjpeg",
      "--quality", String(quality),
      "--width", String(width),
      "--height", String(height),
      "--framerate", String(fps),
      "--flush",
      ...splitArgs(process.env.PICAM_ARGS),
      "--output", "-",
    ],
  };
}

// Also used for network cameras that have to be re-encoded to JPEG (see
// cameras/index.js): pass `command` (a function returning { command, args },
// asked each time the process starts), a `label` for the log and `explain`
// for its error messages.
class PiCamera {
  constructor({ command, label = "Pi camera", explain: explainError = explain } = {}) {
    this.getCommand = command || null;
    this.label = label;
    this.explain = explainError;
    this.cmd = command ? command() : cameraCommand();
    this.viewers = new Set(); // { res, busy }
    this.process = null;
    this.buffer = Buffer.alloc(0);
    this.error = null;
    this.frames = 0;
    this.lastFrameAt = 0;
    this.stopTimer = null;
    this.restartTimer = null;
    this.stderrTail = "";
    this.fpsEstimate = 0;
  }

  get name() {
    return this.cmd ? path.basename(this.cmd.command) : null;
  }

  get available() {
    return Boolean(this.cmd);
  }

  status() {
    return {
      available: this.available,
      tool: this.name,
      running: Boolean(this.process),
      viewers: this.viewers.size,
      error: this.error,
      fps: this.recentFps(),
    };
  }

  recentFps() {
    if (!this.process || Date.now() - this.lastFrameAt > 2000) return 0;
    return this.fpsEstimate || 0;
  }

  // Express handler for GET /api/picam/stream.mjpeg.
  serve(req, res) {
    if (!this.available) {
      res.status(404).json({ error: `${this.label}: nothing to run it with` });
      return;
    }
    res.writeHead(200, {
      "Content-Type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      "Cache-Control": "no-cache, no-store, must-revalidate",
      Pragma: "no-cache",
      Connection: "close",
      // Stops nginx-style proxies from holding frames back.
      "X-Accel-Buffering": "no",
    });
    res.socket?.setNoDelay?.(true);
    const viewer = { res, busy: false };
    this.viewers.add(viewer);
    res.on("drain", () => {
      viewer.busy = false;
    });
    req.on("close", () => {
      this.viewers.delete(viewer);
      if (this.viewers.size === 0) this.scheduleStop();
    });
    clearTimeout(this.stopTimer);
    this.stopTimer = null;
    this.start();
  }

  start() {
    if (this.process || this.restartTimer) return;
    if (this.getCommand) this.cmd = this.getCommand();
    if (!this.cmd) return;
    this.error = null;
    this.buffer = Buffer.alloc(0);
    this.stderrTail = "";
    const child = spawn(this.cmd.command, this.cmd.args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stopRequested = false;
    this.process = child;
    console.log(`${this.label}: started ${this.name}`);

    child.stdout.on("data", (chunk) => this.onData(chunk));
    child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000);
    });
    child.on("error", (error) => {
      this.error = `Could not run ${this.name}: ${error.message}`;
    });
    child.on("close", (code, signal) => {
      if (this.process !== child) return;
      this.process = null;
      // Some tools exit with an error code when asked to stop; that's fine.
      if (child.stopRequested) {
        // Someone started watching while it was being stopped for having
        // nobody watching: start again for them.
        if (child.idleStop && this.viewers.size > 0) this.start();
        return;
      }
      if (!this.error) {
        const lines = this.stderrTail.trim().split("\n");
        const reason = lines[lines.length - 1] || `exit code ${code}`;
        this.error = this.explain(reason);
        // (Any login in a quoted address stays out of the log.)
        console.warn(
          `${this.label}: ${this.name} stopped: ${reason.replace(/(\w+:\/\/)[^\s/@]*@/g, "$1")}`
        );
      }
      // Still being watched: the camera hiccuped (or is busy). Try again.
      if (this.viewers.size > 0) {
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (this.viewers.size > 0) this.start();
        }, RESTART_DELAY_MS);
      }
    });
  }

  scheduleStop() {
    clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      if (this.viewers.size > 0) return;
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
      const child = this.process;
      if (child) {
        console.log(`${this.label}: stopped (nobody watching)`);
        child.stopRequested = true;
        child.idleStop = true;
        child.kill("SIGTERM");
      }
    }, STOP_AFTER_IDLE_MS);
  }

  stopNow() {
    if (!this.process) return;
    this.process.idleStop = false; // for good, whoever is watching
    this.process.stopRequested = true;
    this.process.kill("SIGTERM");
  }

  // Splits stdout into JPEGs. Each starts with FF D8 and ends with FF D9;
  // inside the compressed data an FF byte is always followed by 00 or a
  // restart marker, so FF D9 only appears at the end of a frame.
  onData(chunk) {
    this.buffer = this.buffer.length
      ? Buffer.concat([this.buffer, chunk])
      : chunk;
    for (;;) {
      const start = this.buffer.indexOf(SOI);
      if (start < 0) {
        this.buffer = Buffer.alloc(0);
        return;
      }
      const end = this.buffer.indexOf(EOI, start + 2);
      if (end < 0) {
        if (start > 0) this.buffer = this.buffer.subarray(start);
        if (this.buffer.length > MAX_FRAME_BYTES) this.buffer = Buffer.alloc(0);
        return;
      }
      const frame = this.buffer.subarray(start, end + 2);
      this.buffer = this.buffer.subarray(end + 2);
      this.broadcast(frame);
    }
  }

  broadcast(frame) {
    const now = Date.now();
    if (this.lastFrameAt) {
      const instant = 1000 / Math.max(1, now - this.lastFrameAt);
      this.fpsEstimate = this.fpsEstimate
        ? this.fpsEstimate * 0.9 + instant * 0.1
        : instant;
    }
    this.lastFrameAt = now;
    this.frames += 1;
    this.error = null;
    const part = Buffer.concat([
      Buffer.from(
        `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`
      ),
      frame,
      Buffer.from("\r\n"),
    ]);
    for (const viewer of this.viewers) {
      // A viewer that can't keep up (weak Wi-Fi) skips frames instead of
      // piling them up in memory.
      if (viewer.busy) continue;
      if (!viewer.res.write(part)) viewer.busy = true;
    }
  }
}

module.exports = { PiCamera };
