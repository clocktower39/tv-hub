// Keeps the last few minutes of a camera on the Pi's disk, so "save the last
// 30 seconds" works even when no TV was showing that camera.
//
// One ffmpeg per recorded camera copies the camera's video as it is (no
// decoding, so it costs the Pi very little) into short files:
//
//   DATA_DIR/recordings/<camera id>/<unix time the file starts>.ts
//
// Each file is a couple of seconds of MPEG-TS starting on a keyframe. Files
// older than the kept window are deleted. A clip is those files joined into
// one MP4, again without re-encoding.
//
// MPEG-TS carries H.264 and H.265, so both are recorded as they come. H.265
// clips are tagged so iPhones play them; browsers without H.265 (Firefox,
// some Android phones) can download such a clip but not play it. Anything
// else (MJPEG cameras) can't be recorded and the recorder says so.
//
// The ffmpeg processes are children of the server and are stopped with it.
// Should the server be killed outright, an ffmpeg could be left writing with
// nobody deleting old files; its process id is kept in the folder
// (ffmpeg.pid) so the next start can end it first.
const crypto = require("crypto");
const { execFile, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { FFMPEG, FFPROBE, inputArgs, explain, scrub } = require("./ffmpeg");

const MB = 1024 * 1024;
const number = (value, fallback, min, max) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(max, Math.max(min, parsed)) : fallback;
};

const SEGMENT_SECONDS = 2;
const KEEP_SECONDS = Math.round(number(process.env.CAMERA_RECORD_MINUTES, 10, 1, 120) * 60);
// Recording pauses rather than fill the Pi's disk.
const MIN_FREE_BYTES = number(process.env.CAMERA_RECORD_MIN_FREE_MB, 300, 1, 1e6) * MB;
const MIN_CLIP_SECONDS = 5;
const MAX_CLIP_SECONDS = 300;
const TICK_MS = 5000;
// No new video for this long means the camera went quiet; start again.
const STALL_MS = 45_000;
const RETRY_SECONDS = [1, 2, 5, 10, 20, 30];
const SEGMENT_FILE = /^(\d{9,11})\.ts$/;
const PID_FILE = "ffmpeg.pid";

const fail = (code, message) => Object.assign(new Error(message), { code });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const run = (command, args, timeout) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout, maxBuffer: MB }, (error, stdout, stderr) => {
      if (!error) return resolve(String(stdout).trim());
      const lines = String(stderr || error.message).trim().split("\n");
      return reject(new Error(scrub(lines[lines.length - 1] || "ffmpeg failed")));
    });
  });

// The finished and unfinished files in a recording folder, oldest first:
// { file, start, end, bytes } with times in ms.
async function listSegments(dir) {
  let names = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return [];
  }
  const segments = [];
  for (const name of names) {
    const match = SEGMENT_FILE.exec(name);
    if (!match) continue;
    const file = path.join(dir, name);
    try {
      const stats = await fs.promises.stat(file);
      const start = Number(match[1]) * 1000;
      // The last write is when the file ended (or how far it has got).
      segments.push({ file, start, end: Math.max(start, stats.mtimeMs), bytes: stats.size });
    } catch {
      // Deleted between the listing and the look.
    }
  }
  return segments.sort((a, b) => a.start - b.start);
}

// How much video a list of files holds, in seconds. A file ends where the
// next one starts (its last write can be a moment later).
const covered = (segments) =>
  segments.reduce((sum, segment, index) => {
    const next = segments[index + 1];
    const end = Math.min(segment.end, next ? next.start : Infinity);
    return sum + Math.max(0, end - segment.start) / 1000;
  }, 0);

// Ends an ffmpeg left over from a server that was killed. Only a process
// that really is writing into this folder: the saved id may since have gone
// to something else.
function endLeftover(dir) {
  const file = path.join(dir, PID_FILE);
  try {
    const pid = Number(fs.readFileSync(file, "utf8"));
    const command = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
    if (pid > 1 && command.includes(dir)) process.kill(pid, "SIGKILL");
  } catch {
    // No leftover (or not Linux, where there is no /proc to check).
  }
  fs.rmSync(file, { force: true });
}

class CameraRecorder {
  // getCamera returns the camera's current saved settings (or null once it
  // has been removed).
  constructor(getCamera, dir) {
    this.getCamera = getCamera;
    this.dir = dir;
    this.process = null;
    this.stopped = true;
    this.error = null;
    this.stderrTail = "";
    this.retryTimer = null;
    this.tickTimer = null;
    this.failures = 0;
    this.startedAt = 0;
    this.seconds = 0;
    this.bytes = 0;
    this.lastVideoAt = 0;
    this.clipping = false;
  }

  status() {
    return {
      running: Boolean(this.process),
      // Video is arriving right now.
      live: Boolean(this.process) && Date.now() - this.lastVideoAt < 15_000,
      seconds: Math.round(this.seconds),
      bytes: this.bytes,
      keepSeconds: KEEP_SECONDS,
      error: this.error,
    };
  }

  start() {
    this.stopped = false;
    clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => this.tick().catch(() => {}), TICK_MS);
    this.tickTimer.unref();
    this.run();
  }

  run() {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.stopped || this.process) return;
    const camera = this.getCamera();
    if (!camera) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch (error) {
      this.error = `Couldn't make the recording folder: ${error.message}`;
      this.retryLater();
      return;
    }
    this.stderrTail = "";
    endLeftover(this.dir);
    const child = spawn(
      FFMPEG,
      [
        ...inputArgs(camera),
        "-map", "0:v:0",
        "-c:v", "copy",
        "-an",
        "-f", "segment",
        // The muxer only cuts on keyframes, so every file can be played
        // (and joined) by itself.
        "-segment_time", String(SEGMENT_SECONDS),
        "-segment_format", "mpegts",
        "-reset_timestamps", "1",
        // Files are named by the time they start (%s = seconds since 1970).
        "-strftime", "1",
        path.join(this.dir, "%s.ts"),
      ],
      { stdio: ["ignore", "ignore", "pipe"] }
    );
    child.stopRequested = false;
    this.process = child;
    this.startedAt = Date.now();
    this.lastVideoAt = 0;
    child.cameraName = camera.name;
    if (child.pid) fs.writeFile(path.join(this.dir, PID_FILE), String(child.pid), () => {});

    child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000);
    });
    child.on("error", (error) => {
      child.reason = true;
      this.problem(
        camera.name,
        error.code === "ENOENT"
          ? "ffmpeg isn't installed on the Pi (sudo apt install -y ffmpeg)."
          : `Could not run ffmpeg: ${error.message}`
      );
    });
    child.on("close", (code) => {
      if (this.process !== child) return;
      this.process = null;
      if (child.stopRequested) return;
      if (!child.reason) {
        const lines = this.stderrTail.trim().split("\n");
        const reason = lines[lines.length - 1] || `ffmpeg exit code ${code}`;
        this.problem(
          camera.name,
          !child.gotVideo && /muxer|codec|header|not supported|not currently supported/i.test(reason)
            ? "This camera's video can't be recorded as it is. Set the camera to H.264 or H.265 in its own settings."
            : explain(reason),
          reason
        );
      }
      // A run that lasted a while was a working camera that dropped; try
      // again soon. One that keeps failing straight away is asked less often.
      if (Date.now() - this.startedAt > 30_000) this.failures = 0;
      this.retryLater(child.retrySeconds);
    });
  }

  retryLater(seconds) {
    if (this.stopped) return;
    const wait = seconds ?? RETRY_SECONDS[Math.min(this.failures, RETRY_SECONDS.length - 1)];
    this.failures += 1;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.run(), wait * 1000);
    this.retryTimer.unref();
  }

  // Notes what went wrong. Logged once, not on every retry, so a camera
  // that is off overnight doesn't fill the log.
  problem(name, message, detail = message) {
    if (this.error !== message) console.warn(`Camera "${name}" recording stopped: ${scrub(detail)}`);
    this.error = message;
  }

  // Ends the current ffmpeg for `reason`; the close handler restarts it.
  interrupt(reason) {
    const child = this.process;
    if (!child) return;
    child.reason = reason;
    this.problem(child.cameraName, reason);
    child.kill("SIGTERM");
  }

  // Every few seconds: delete what's older than the kept window, add up
  // what's there, and check the camera and the disk are still fine.
  async tick() {
    if (this.stopped) return;
    const now = Date.now();
    const segments = await listSegments(this.dir);
    const kept = [];
    for (const segment of segments) {
      // (A file from the future means the Pi's clock was set back.)
      if (segment.end < now - KEEP_SECONDS * 1000 || segment.start > now + 60_000) {
        await fs.promises.rm(segment.file, { force: true });
      } else {
        kept.push(segment);
      }
    }
    this.seconds = covered(kept);
    this.bytes = kept.reduce((sum, segment) => sum + segment.bytes, 0);
    // ffmpeg writes in blocks, so at a low bitrate the file in progress can
    // still be empty; the last one with something in it tells.
    const newest = kept.findLast((segment) => segment.bytes > 0);
    if (newest && newest.end > this.lastVideoAt) {
      this.lastVideoAt = newest.end;
      const child = this.process;
      // The first video of this run: it works (again).
      if (child && !child.gotVideo && newest.end >= this.startedAt) {
        child.gotVideo = true;
        this.error = null;
        console.log(`Camera "${child.cameraName}": recording`);
      }
    }
    if (!this.process) return;
    if (now - Math.max(this.lastVideoAt, this.startedAt) > STALL_MS) {
      this.interrupt("The camera stopped sending video.");
      return;
    }
    try {
      const stats = await fs.promises.statfs(this.dir);
      if (stats.bavail * stats.bsize < MIN_FREE_BYTES) {
        // Look again in half a minute, however long this run lasted.
        if (this.process) this.process.retrySeconds = RETRY_SECONDS[RETRY_SECONDS.length - 1];
        this.interrupt("The Pi's disk is almost full, so recording is paused. Delete some clips.");
      }
    } catch {
      // Can't tell on this system.
    }
  }

  // Stops ffmpeg and resolves once it has gone.
  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.tickTimer);
    this.retryTimer = null;
    this.tickTimer = null;
    const child = this.process;
    if (!child) return Promise.resolve();
    child.stopRequested = true;
    return new Promise((resolve) => {
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      child.once("close", () => {
        clearTimeout(force);
        if (this.process === child) this.process = null;
        resolve();
      });
      child.kill("SIGTERM");
    });
  }

  // For shutdown: no waiting.
  stopNow() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.tickTimer);
    if (this.process) {
      this.process.stopRequested = true;
      this.process.kill("SIGTERM");
    }
  }

  // Joins the files covering the last `seconds` into one MP4 in the
  // recording folder. Resolves to { file, seconds, wanted }.
  async clip(seconds) {
    if (this.clipping) throw fail("BUSY", "Already saving a clip from this camera. Give it a moment.");
    this.clipping = true;
    const id = crypto.randomUUID();
    const list = path.join(this.dir, `.clip-${id}.txt`);
    const output = path.join(this.dir, `.clip-${id}.mp4`);
    try {
      const pressedAt = Date.now();
      let segments = await listSegments(this.dir);
      // The newest file is still being written while ffmpeg runs, and a
      // half-written file can end in a broken picture. So wait the moment it
      // takes ffmpeg to finish it and move on; then the clip really does
      // run up to when the button was pressed.
      if (this.process && segments.length) {
        const current = segments[segments.length - 1].start;
        const giveUpAt = pressedAt + (SEGMENT_SECONDS + 6) * 1000;
        let finished = false;
        while (!finished && this.process && Date.now() < giveUpAt) {
          await sleep(200);
          segments = await listSegments(this.dir);
          finished = segments.length > 0 && segments[segments.length - 1].start > current;
        }
        // Not past the one that was being written when the button was pressed.
        segments = segments.filter((segment) => segment.start <= current);
        // The camera went quiet: leave out what never got finished.
        if (!finished && this.process) segments.pop();
      }
      const from = pressedAt - seconds * 1000;
      const wanted = segments.filter((segment) => segment.end > from && segment.bytes > 0);
      const available = covered(wanted);
      if (!wanted.length || available < MIN_CLIP_SECONDS - 1.5) {
        throw fail(
          "NOT_ENOUGH",
          this.error
            ? `Nothing recorded to save: ${this.error}`
            : "Not enough recorded yet. Try again in a few seconds."
        );
      }
      const quoted = (file) => `file '${file.replace(/'/g, "'\\''")}'`;
      await fs.promises.writeFile(list, `${wanted.map((segment) => quoted(segment.file)).join("\n")}\n`);
      const codec = await run(
        FFPROBE,
        ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", wanted[0].file],
        10_000
      ).catch(() => "");
      await run(
        FFMPEG,
        [
          "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
          "-f", "concat", "-safe", "0",
          "-i", list,
          "-c", "copy",
          "-an",
          // Apple devices only play H.265 in MP4 with this tag.
          ...(codec.startsWith("hevc") ? ["-tag:v", "hvc1"] : []),
          // The index goes at the front, so playback starts before the
          // whole file has arrived.
          "-movflags", "+faststart",
          "-f", "mp4",
          output,
        ],
        60_000
      );
      const length = Number(
        await run(
          FFPROBE,
          ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", output],
          10_000
        ).catch(() => "")
      );
      return { file: output, seconds: Number.isFinite(length) && length > 0 ? length : available, wanted: seconds };
    } catch (error) {
      await fs.promises.rm(output, { force: true }).catch(() => {});
      if (error.code) throw error;
      console.warn("Camera clip failed:", error.message);
      throw fail("CLIP_FAILED", "Couldn't put the clip together. Try again.");
    } finally {
      this.clipping = false;
      await fs.promises.rm(list, { force: true }).catch(() => {});
    }
  }
}

// The recorders for all cameras. `find(id)` returns a saved camera;
// `addClip(file, meta)` is the clip library's addFile.
function createRecorders({ find, dataDir, addClip }) {
  const ROOT = path.join(dataDir, "recordings");
  const recorders = new Map(); // camera id -> CameraRecorder
  const dirOf = (id) => path.join(ROOT, id);

  // Starting, stopping and deleting happen one after another, so a camera
  // edited twice in a row can't have its new recording deleted by the first
  // edit's clean-up.
  let queue = Promise.resolve();
  const inOrder = (fn) => {
    queue = queue.then(fn).catch((error) => console.error("Recorder:", error.message));
    return queue;
  };

  async function remove(id) {
    const recorder = recorders.get(id);
    recorders.delete(id);
    if (recorder) await recorder.stop();
    await fs.promises.rm(dirOf(id), { recursive: true, force: true });
  }

  // Makes what's running match the camera's `record` flag.
  const sync = (id) =>
    inOrder(async () => {
      const camera = find(id);
      if (camera?.record) {
        if (recorders.has(id)) return;
        const recorder = new CameraRecorder(() => find(id), dirOf(id));
        recorders.set(id, recorder);
        recorder.start();
      } else {
        await remove(id);
      }
    });

  // The camera changed or went: what was recorded is of something else now.
  const forget = (id) => inOrder(() => remove(id));

  // At server start: clear recordings of cameras that are gone or no longer
  // recorded, then carry on with the rest (what they had stays usable until
  // it ages out).
  function startAll(cameras) {
    inOrder(async () => {
      const names = await fs.promises.readdir(ROOT).catch(() => []);
      for (const name of names) {
        if (!find(name)?.record) {
          await fs.promises.rm(path.join(ROOT, name), { recursive: true, force: true });
        } else {
          // Leftovers of a clip that was being made when the server stopped.
          for (const file of await fs.promises.readdir(dirOf(name)).catch(() => [])) {
            if (file.startsWith(".clip-")) await fs.promises.rm(path.join(dirOf(name), file), { force: true });
          }
        }
      }
    });
    for (const camera of cameras) if (camera.record) sync(camera.id);
  }

  const status = (id) => recorders.get(id)?.status() ?? null;

  // Fresh numbers (the recorder otherwise counts every few seconds).
  async function freshStatus(id) {
    const recorder = recorders.get(id);
    if (!recorder) return null;
    await recorder.tick().catch(() => {});
    return recorder.status();
  }

  // Saves the camera's last `seconds` as a clip: { clip, removed, note }.
  async function clip(camera, seconds) {
    if (!Number.isFinite(seconds) || seconds < MIN_CLIP_SECONDS || seconds > MAX_CLIP_SECONDS) {
      throw fail("BAD_REQUEST", `A clip can be ${MIN_CLIP_SECONDS} to ${MAX_CLIP_SECONDS} seconds long.`);
    }
    const recorder = recorders.get(camera.id);
    if (!camera.record || !recorder) {
      throw fail(
        "NOT_RECORDING",
        `"${camera.name}" isn't being recorded. Turn on "Keep recording on the Pi" for it in the camera list first.`
      );
    }
    if (!addClip) throw fail("BAD_REQUEST", "The clip library isn't available.");
    const made = await recorder.clip(seconds);
    const length = Math.round(made.seconds);
    const { clip: saved, removed } = await addClip(made.file, {
      name: `${camera.name}, last ${Math.min(length, Math.round(seconds))} s`,
      source: camera.name,
      seconds: made.seconds,
      type: "video/mp4",
    });
    return {
      clip: saved,
      removed,
      // Recording had only just started (or the camera dropped out).
      note:
        made.seconds < seconds - SEGMENT_SECONDS - 1
          ? `Only ${length} seconds were recorded, so the clip is shorter than asked.`
          : null,
    };
  }

  const close = () => {
    for (const recorder of recorders.values()) recorder.stopNow();
    recorders.clear();
  };
  // Also when the server ends some other way (a crash): "exit" still runs.
  process.once("exit", close);

  return { sync, forget, startAll, status, freshStatus, clip, close, keepSeconds: KEEP_SECONDS };
}

module.exports = { createRecorders, CameraRecorder };
