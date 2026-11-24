// One camera's live video for browsers, without re-encoding it.
//
// ffmpeg pulls the camera's RTSP stream and repackages the H.264 video as
// fragmented MP4 on stdout (no decoding, so a Pi can carry several cameras).
// This class cuts that output into its boxes and fans them out to every
// viewer over plain HTTP; the Watch page feeds them to a <video> through
// Media Source Extensions.
//
// A viewer needs the stream's header (ftyp + moov) first and can only start
// decoding at a keyframe, so the header and the fragments since the last
// keyframe are kept for late joiners.
//
// ffmpeg only runs while someone is watching.
const { spawn } = require("child_process");
const { FFMPEG, inputArgs, explain, scrub } = require("./ffmpeg");

const STOP_AFTER_IDLE_MS = 5000;
const FIRST_VIDEO_TIMEOUT_MS = 15_000;
// A viewer this far behind (weak Wi-Fi) is cut off; it reconnects and
// starts again from live.
const MAX_VIEWER_BACKLOG = 6 * 1024 * 1024;
const MAX_GOP_BYTES = 16 * 1024 * 1024;
const MAX_BOX_BYTES = 32 * 1024 * 1024;
// How long to remember that a camera doesn't send H.264 before looking
// again (someone may have changed the camera's settings).
const RECHECK_CODEC_MS = 5 * 60_000;

const boxType = (buffer, offset) => buffer.toString("latin1", offset + 4, offset + 8);

// Walks the child boxes of buffer[start, end).
function* boxes(buffer, start, end) {
  let offset = start;
  while (offset + 8 <= end) {
    const size = buffer.readUInt32BE(offset);
    if (size < 8 || offset + size > end) return;
    yield { type: boxType(buffer, offset), start: offset, end: offset + size };
    offset += size;
  }
}

// Whether a fragment (moof box) starts with a keyframe. true when it can't
// tell, which is harmless: browsers skip frames until a keyframe anyway.
function startsWithKeyframe(moof) {
  try {
    for (const traf of boxes(moof, 8, moof.length)) {
      if (traf.type !== "traf") continue;
      let flags = null;
      for (const box of boxes(moof, traf.start + 8, traf.end)) {
        const boxFlags = moof.readUInt32BE(box.start + 8) & 0xffffff;
        if (box.type === "tfhd") {
          let at = box.start + 16; // after version/flags and the track id
          if (boxFlags & 0x1) at += 8;
          if (boxFlags & 0x2) at += 4;
          if (boxFlags & 0x8) at += 4;
          if (boxFlags & 0x10) at += 4;
          if (boxFlags & 0x20) flags = moof.readUInt32BE(at);
        } else if (box.type === "trun") {
          let at = box.start + 16; // after version/flags and the sample count
          if (boxFlags & 0x1) at += 4;
          if (boxFlags & 0x4) {
            flags = moof.readUInt32BE(at);
          } else if (boxFlags & 0x400) {
            if (boxFlags & 0x100) at += 4;
            if (boxFlags & 0x200) at += 4;
            flags = moof.readUInt32BE(at);
          }
          // Bit 16 set = "not a sync sample".
          return flags === null ? true : !(flags & 0x10000);
        }
      }
    }
  } catch {
    // An odd fragment; let the browser sort it out.
  }
  return true;
}

// The codec string browsers want ("avc1.640028"), from the stream header.
function codecOf(init) {
  const avc = init.indexOf("avcC", 0, "latin1");
  if (avc >= 0 && avc + 8 <= init.length) {
    const hex = init.subarray(avc + 5, avc + 8).toString("hex");
    return `avc1.${hex}`;
  }
  if (init.indexOf("hvcC", 0, "latin1") >= 0) return "hevc";
  return null;
}

class CameraFeed {
  // getCamera returns the camera's current saved settings (or null once it
  // has been removed).
  constructor(getCamera, { sub = false } = {}) {
    this.getCamera = getCamera;
    this.sub = sub;
    this.viewers = new Set(); // { res }
    this.waiting = new Set(); // { res, timer }: joined before the header
    this.process = null;
    this.buffer = Buffer.alloc(0);
    this.init = null;
    this.initParts = [];
    this.codec = null;
    this.moof = null;
    this.gop = [];
    this.gopBytes = 0;
    this.error = null;
    this.stderrTail = "";
    this.stopTimer = null;
    this.lastFragmentAt = 0;
    this.fragments = 0;
    this.unplayable = null; // { codec, at }: not H.264, so not for this feed
  }

  status() {
    return {
      running: Boolean(this.process),
      viewers: this.viewers.size + this.waiting.size,
      codec: this.codec,
      error: this.error,
      live: Boolean(this.process) && Date.now() - this.lastFragmentAt < 3000,
    };
  }

  // Express handler for GET /api/cameras/:id/stream.mp4.
  serve(req, res) {
    if (this.unplayable && Date.now() - this.unplayable.at < RECHECK_CODEC_MS) {
      this.refuseCodec(res);
      return;
    }
    this.unplayable = null;
    clearTimeout(this.stopTimer);
    this.stopTimer = null;
    // (A stream that is being stopped has nothing more to give: the request
    // waits for the one started in its place.)
    if (this.init && !this.process?.stopRequested) {
      this.begin(req, res);
    } else {
      const waiter = { res };
      waiter.timer = setTimeout(() => {
        this.waiting.delete(waiter);
        this.refuse(res, this.error || "The camera didn't send any video.");
        this.idleCheck();
      }, FIRST_VIDEO_TIMEOUT_MS);
      this.waiting.add(waiter);
      req.on("close", () => {
        clearTimeout(waiter.timer);
        if (this.waiting.delete(waiter)) this.idleCheck();
      });
    }
    this.start();
  }

  // Browsers only play H.264 this way; the page asks for the JPEG stream
  // when it gets this answer.
  refuseCodec(res) {
    if (res.headersSent || res.writableEnded) return;
    res.status(415).json({
      error: "This camera doesn't send H.264.",
      code: "CODEC",
      codec: this.unplayable?.codec ?? null,
    });
  }

  refuse(res, message) {
    if (res.headersSent || res.writableEnded) return;
    res.status(502).json({ error: message });
  }

  begin(req, res) {
    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Cache-Control": "no-cache, no-store, must-revalidate",
      Connection: "close",
      "X-Accel-Buffering": "no",
      "X-Camera-Codec": this.codec || "unknown",
      "Access-Control-Expose-Headers": "X-Camera-Codec",
    });
    res.socket?.setNoDelay?.(true);
    const viewer = { res };
    this.viewers.add(viewer);
    req.on("close", () => {
      if (this.viewers.delete(viewer)) this.idleCheck();
    });
    res.write(this.init);
    for (const fragment of this.gop) res.write(fragment);
  }

  idleCheck() {
    if (this.viewers.size + this.waiting.size > 0) return;
    clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      if (this.viewers.size + this.waiting.size > 0) return;
      this.stop({ idle: true });
    }, STOP_AFTER_IDLE_MS);
  }

  start() {
    if (this.process) return;
    const camera = this.getCamera();
    if (!camera) return;
    this.resetStream();
    this.error = null;
    this.stderrTail = "";
    const child = spawn(
      FFMPEG,
      [
        ...inputArgs(camera, { sub: this.sub }),
        "-c:v", "copy",
        "-f", "mp4",
        // A fragment per frame, so nothing waits for a full group of
        // pictures before it is sent on.
        "-movflags", "frag_keyframe+empty_moov+default_base_moof+frag_every_frame",
        "pipe:1",
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    child.stopRequested = false;
    this.process = child;
    console.log(`Camera "${camera.name}": started`);

    child.stdout.on("data", (chunk) => this.onData(chunk));
    child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000);
    });
    child.on("error", (error) => {
      this.error =
        error.code === "ENOENT"
          ? "ffmpeg isn't installed on the Pi (sudo apt install -y ffmpeg)."
          : `Could not run ffmpeg: ${error.message}`;
    });
    child.on("close", (code) => {
      if (this.process !== child) return;
      this.process = null;
      if (!child.stopRequested && !this.error) {
        const lines = this.stderrTail.trim().split("\n");
        const reason = lines[lines.length - 1] || `ffmpeg exit code ${code}`;
        this.error = explain(reason);
        console.warn(`Camera "${camera.name}" stopped: ${scrub(reason)}`);
      }
      // A restarted stream has a new header and new timestamps, so nobody
      // can carry on with this one. Viewers reconnect by themselves.
      for (const viewer of this.viewers) viewer.res.end();
      this.viewers.clear();
      // Someone asked for the stream while it was being stopped for having
      // nobody watching: start again for them.
      if (child.idleStop && this.waiting.size > 0) {
        this.start();
        return;
      }
      for (const waiter of this.waiting) {
        clearTimeout(waiter.timer);
        this.refuse(waiter.res, this.error || "The camera stopped.");
      }
      this.waiting.clear();
      this.resetStream();
    });
  }

  resetStream() {
    this.buffer = Buffer.alloc(0);
    this.init = null;
    this.initParts = [];
    this.codec = null;
    this.moof = null;
    this.gop = [];
    this.gopBytes = 0;
  }

  // `idle`: stopped only for having nobody watching, so it starts again
  // for anyone who asks meanwhile. Any other stop is for good.
  stop({ idle = false } = {}) {
    clearTimeout(this.stopTimer);
    this.stopTimer = null;
    const child = this.process;
    if (!child) return;
    child.idleStop = idle;
    child.stopRequested = true;
    child.kill("SIGTERM");
  }

  // Cuts stdout into MP4 boxes (4-byte size, 4-byte type, contents).
  onData(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    for (;;) {
      if (this.buffer.length < 8) return;
      const size = this.buffer.readUInt32BE(0);
      if (size < 8 || size > MAX_BOX_BYTES) {
        // Out of step; only a restart recovers.
        this.error = "The camera's video couldn't be read.";
        this.process?.kill("SIGTERM");
        this.buffer = Buffer.alloc(0);
        return;
      }
      if (this.buffer.length < size) return;
      const box = this.buffer.subarray(0, size);
      this.buffer = this.buffer.subarray(size);
      this.onBox(boxType(box, 0), box);
    }
  }

  onBox(type, box) {
    if (!this.init) {
      if (type !== "ftyp" && type !== "moov") return;
      this.initParts.push(box);
      if (type !== "moov") return;
      this.init = Buffer.concat(this.initParts);
      this.initParts = [];
      this.codec = codecOf(this.init);
      if (!this.codec?.startsWith("avc1.")) {
        // Not worth running: stop, and say so straight away from now on.
        this.unplayable = { codec: this.codec, at: Date.now() };
        for (const waiter of this.waiting) {
          clearTimeout(waiter.timer);
          this.refuseCodec(waiter.res);
        }
        this.waiting.clear();
        this.stop();
        return;
      }
      for (const waiter of this.waiting) {
        clearTimeout(waiter.timer);
        this.begin(waiter.res.req, waiter.res);
      }
      this.waiting.clear();
      return;
    }
    if (type === "moof") {
      this.moof = box;
      return;
    }
    if (type !== "mdat" || !this.moof) return;
    const fragment = Buffer.concat([this.moof, box]);
    if (startsWithKeyframe(this.moof) || this.gopBytes > MAX_GOP_BYTES) {
      this.gop = [];
      this.gopBytes = 0;
    }
    this.moof = null;
    this.gop.push(fragment);
    this.gopBytes += fragment.length;
    this.lastFragmentAt = Date.now();
    this.fragments += 1;
    this.error = null;
    for (const viewer of this.viewers) {
      if (viewer.res.writableLength > MAX_VIEWER_BACKLOG) {
        this.viewers.delete(viewer);
        viewer.res.destroy();
        // (Its "close" finds it already gone, so the idle check is here.)
        this.idleCheck();
        continue;
      }
      viewer.res.write(fragment);
    }
  }
}

module.exports = { CameraFeed, startsWithKeyframe, codecOf };
