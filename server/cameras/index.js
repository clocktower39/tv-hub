// Network (RTSP) cameras as sources for the Watch page.
//
//   GET    /api/cameras                    saved cameras (no logins)
//   POST   /api/cameras/discover           scan the network (ONVIF)
//   POST   /api/cameras                    add { name?, url } or
//                                          { name?, service } (found by the
//                                          scan), with { username, password }
//   PATCH  /api/cameras/:id                { name?, url?, subUrl?, username?,
//                                          password? }
//   DELETE /api/cameras/:id
//                                          (those four go through
//                                          requireAdmin, see ../admin.js)
//   POST   /api/cameras/:id/test           what the camera sends
//   GET    /api/cameras/:id/status
//   POST   /api/cameras/:id/clip           { seconds }: saves the last 5 to
//                                          300 s as a clip (needs the
//                                          camera's `record` switch on, set
//                                          with PATCH { record }; see
//                                          recorder.js and ../clips)
//   GET    /api/cameras/:id/snapshot.jpg   a still picture
//   GET    /api/cameras/:id/stream.mp4     live, as sent by the camera
//   GET    /api/cameras/:id/stream.mjpeg   live, re-encoded to JPEG (for
//                                          H.265 cameras and browsers
//                                          without Media Source Extensions)
//
// Add ?sub=1 to the last three for the camera's small second stream.
// Moving a camera (/api/cameras/:id/ptz…) is in ./ptz.js.
const crypto = require("crypto");
const { execFile } = require("child_process");
const express = require("express");
const store = require("./store");
const onvif = require("./onvif");
const { CameraFeed } = require("./feed");
const { createRecorders } = require("./recorder");
const { DATA_DIR } = require("../tv/store");
const { PiCamera } = require("../piCamera");
const { createPtz } = require("./ptz");
const {
  FFMPEG,
  FFPROBE,
  ANY_INPUT,
  ffmpegAvailable,
  isRtsp,
  inputArgs,
  probeArgs,
  explain,
} = require("./ffmpeg");

const MAX_CAMERAS = 32;
const SNAPSHOT_TTL_MS = 15_000;
const NO_FFMPEG = "ffmpeg isn't installed on the Pi (sudo apt install -y ffmpeg).";

const fail = (code, message) => Object.assign(new Error(message), { code });
const ERROR_STATUS = {
  BAD_REQUEST: 400,
  DENIED: 403,
  NOT_FOUND: 404,
  NO_FFMPEG: 501,
  // Saving a clip (recorder.js and ../clips).
  NOT_RECORDING: 409,
  NOT_ENOUGH: 409,
  BUSY: 429,
  TOO_BIG: 413,
  DISK_FULL: 507,
  SAVE_FAILED: 507,
};
const cleanText = (value, max = 40) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, "").trim().slice(0, max) : "";

// A login as typed: one with a bare % in it isn't percent-encoded.
function decodeLogin(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// Checks a stream address and takes any login out of it:
// { url, username, password }.
function parseAddress(value) {
  const text = cleanText(value, 500);
  if (!text) throw fail("BAD_REQUEST", "The camera needs an address.");
  if (!isRtsp(text)) {
    if (ANY_INPUT) return { url: text };
    throw fail("BAD_REQUEST", "The address should start with rtsp:// (like rtsp://192.168.1.50:554/stream1).");
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw fail("BAD_REQUEST", "That isn't a valid camera address.");
  }
  if (!url.hostname) throw fail("BAD_REQUEST", "That isn't a valid camera address.");
  const login = url.username
    ? {
        username: decodeLogin(url.username),
        password: decodeLogin(url.password),
      }
    : {};
  url.username = "";
  url.password = "";
  return { url: url.toString(), ...login };
}

const hostOf = (camera) => {
  try {
    return new URL(camera.url).host;
  } catch {
    return null;
  }
};

// Used when no admin PIN middleware is passed in.
const open = (req, res, next) => next();

// `clips` is the clip library (../clips), where camera clips are saved.
function createCameras({ io, requireAdmin = open, clips = null, dataDir = DATA_DIR }) {
  const data = store.load();
  const feeds = new Map(); // `${id}|${sub}|${kind}` -> CameraFeed | PiCamera
  const snapshots = new Map(); // `${id}|${sub}` -> { at, promise }

  const persist = () => store.save(data);
  const changed = () => io.emit("cameras:changed");
  // Saves, then tells the phones whether or not the save worked: a change
  // that couldn't be saved is still in use until the next restart.
  const persistAndTell = async () => {
    try {
      await persist();
    } finally {
      changed();
    }
  };
  const find = (id) => data.cameras.find((camera) => camera.id === id);
  const need = (id) => {
    const camera = find(id);
    if (!camera) throw fail("NOT_FOUND", "No such camera.");
    return camera;
  };
  const ptz = createPtz({
    find,
    need,
    // Only what the camera said it can do: asked again if it wasn't saved.
    persist: () => persist().catch(() => {}),
    changed,
  });

  const describe = (camera) => ({
    id: camera.id,
    name: camera.name,
    host: hostOf(camera),
    hasLogin: Boolean(camera.username),
    hasSub: Boolean(camera.subUrl),
    // Can it be moved: true, false, or null while nobody has asked it.
    ptz: ptz.can(camera),
    // Kept on the Pi's disk all the time (see recorder.js).
    recording: Boolean(camera.record),
    recordMinutes: Math.round(recorders.keepSeconds / 60),
  });

  const recorders = createRecorders({ find, dataDir, addClip: clips?.addFile });
  recorders.startAll(data.cameras);

  function feed(camera, sub, kind) {
    const key = `${camera.id}|${sub ? 1 : 0}|${kind}`;
    let entry = feeds.get(key);
    if (!entry) {
      const current = () => find(camera.id);
      entry =
        kind === "mp4"
          ? new CameraFeed(current, { sub })
          : new PiCamera({
              label: `Camera "${camera.name}" (JPEG)`,
              explain,
              command: () => {
                const now = current();
                if (!now) return null;
                return {
                  command: FFMPEG,
                  args: [
                    ...inputArgs(now, { sub }),
                    // No bigger than 720p: every viewer gets every frame as
                    // a full picture, which is a lot of Wi-Fi.
                    "-vf", "scale='min(1280,iw)':-2",
                    "-c:v", "mjpeg",
                    "-q:v", "6",
                    "-f", "mjpeg",
                    "pipe:1",
                  ],
                };
              },
            });
      feeds.set(key, entry);
    }
    return entry;
  }

  // Stops and forgets everything running for a camera (it changed or went).
  function forget(id) {
    for (const [key, entry] of feeds) {
      if (!key.startsWith(`${id}|`)) continue;
      if (entry instanceof CameraFeed) entry.stop();
      else entry.stopNow();
      feeds.delete(key);
    }
    for (const key of snapshots.keys()) {
      if (key.startsWith(`${id}|`)) snapshots.delete(key);
    }
  }

  function snapshot(camera, sub) {
    const key = `${camera.id}|${sub ? 1 : 0}`;
    const cached = snapshots.get(key);
    if (cached && Date.now() - cached.at < SNAPSHOT_TTL_MS) return cached.promise;
    const promise = new Promise((resolve, reject) => {
      execFile(
        FFMPEG,
        [
          ...inputArgs(camera, { sub }),
          "-frames:v", "1",
          "-vf", "scale='min(640,iw)':-2",
          "-f", "mjpeg",
          "pipe:1",
        ],
        { encoding: "buffer", timeout: 12_000, maxBuffer: 8 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (stdout?.length) return resolve(stdout);
          const lines = String(stderr || error?.message || "").trim().split("\n");
          return reject(new Error(explain(lines[lines.length - 1] || "No picture.")));
        }
      );
    });
    snapshots.set(key, { at: Date.now(), promise });
    promise.catch(() => {
      if (snapshots.get(key)?.promise === promise) snapshots.delete(key);
    });
    return promise;
  }

  function test(camera, sub) {
    return new Promise((resolve, reject) => {
      execFile(
        FFPROBE,
        probeArgs(camera, { sub }),
        { timeout: 12_000 },
        (error, stdout, stderr) => {
          let stream = null;
          try {
            [stream] = JSON.parse(stdout).streams || [];
          } catch {
            // No answer to read.
          }
          if (!stream) {
            const lines = String(stderr || error?.message || "").trim().split("\n");
            return reject(new Error(explain(lines[lines.length - 1] || "The camera sent no video.")));
          }
          const [frames, per] = String(stream.avg_frame_rate || "").split("/").map(Number);
          return resolve({
            codec: stream.codec_name,
            width: stream.width,
            height: stream.height,
            fps: per ? Math.round(frames / per) : null,
            // Only H.264 can be passed on untouched; anything else is
            // re-encoded, which costs the Pi a lot more.
            direct: stream.codec_name === "h264",
          });
        }
      );
    });
  }

  // --- Routes ----------------------------------------------------------

  const router = express.Router();
  const handle = (fn) => async (req, res) => {
    try {
      const result = await fn(req, res);
      if (!res.headersSent) res.json(result ?? { ok: true });
    } catch (error) {
      const code = ERROR_STATUS[error.code] || 502;
      if (!res.headersSent) res.status(code).json({ error: error.message, code: error.code || null });
    }
  };
  const needFfmpeg = () => {
    if (!ffmpegAvailable()) throw fail("NO_FFMPEG", NO_FFMPEG);
  };

  router.get(
    "/",
    handle(() => ({ cameras: data.cameras.map(describe), ffmpeg: ffmpegAvailable() }))
  );

  router.post(
    "/discover",
    requireAdmin,
    handle(async () => {
      const found = await onvif.discover();
      const known = new Set(data.cameras.map((camera) => hostOf(camera)?.split(":")[0]));
      return {
        found: found.map((camera) => ({ ...camera, added: known.has(camera.host) })),
      };
    })
  );

  router.post(
    "/",
    requireAdmin,
    handle(async (req) => {
      if (data.cameras.length >= MAX_CAMERAS) throw fail("BAD_REQUEST", "That's the most cameras TV Hub keeps.");
      const body = req.body || {};
      let address;
      let login = {
        username: cleanText(body.username, 80),
        password: typeof body.password === "string" ? body.password.slice(0, 120) : "",
      };
      if (body.url) {
        const parsed = parseAddress(body.url);
        address = { url: parsed.url, subUrl: null };
        if (parsed.username && !login.username) {
          login = { username: parsed.username, password: parsed.password };
        }
      } else if (typeof body.service === "string" && /^https?:\/\//.test(body.service)) {
        // Found by the scan: ask the camera itself for its addresses.
        let service;
        try {
          service = new URL(body.service.slice(0, 300));
        } catch {
          throw fail("BAD_REQUEST", "That isn't a valid camera address.");
        }
        service.username = "";
        service.password = "";
        const found = await onvif.streamAddresses(
          service.toString(),
          login.username,
          login.password
        );
        address = {
          url: parseAddress(found.url).url,
          subUrl: found.subUrl ? parseAddress(found.subUrl).url : null,
          // Kept for moving the camera (see ./ptz.js).
          service: service.toString(),
          profileToken: found.profileToken,
        };
      } else {
        throw fail("BAD_REQUEST", "The camera needs an address.");
      }
      if (data.cameras.some((camera) => camera.url === address.url)) {
        throw fail("BAD_REQUEST", "That camera is already added.");
      }
      const camera = {
        id: crypto.randomUUID(),
        name: cleanText(body.name) || `Camera ${data.cameras.length + 1}`,
        ...address,
        ...login,
        addedAt: Date.now(),
      };
      data.cameras.push(camera);
      await persistAndTell();
      return describe(camera);
    })
  );

  router.patch(
    "/:id",
    requireAdmin,
    handle(async (req) => {
      const camera = need(req.params.id);
      const body = req.body || {};
      const next = {};
      if (body.url !== undefined) {
        const parsed = parseAddress(body.url);
        next.url = parsed.url;
        if (parsed.username) Object.assign(next, { username: parsed.username, password: parsed.password });
      }
      if (body.subUrl !== undefined) {
        next.subUrl = body.subUrl ? parseAddress(body.subUrl).url : null;
      }
      if (body.username !== undefined) next.username = cleanText(body.username, 80);
      // An empty password with a user name means "keep the saved one".
      if (typeof body.password === "string" && (body.password || !next.username)) {
        next.password = body.password.slice(0, 120);
      }
      const name = cleanText(body.name);
      if (name) next.name = name;
      if (typeof body.record === "boolean") {
        if (body.record) needFfmpeg();
        next.record = body.record;
      }
      const streamChanged = ["url", "subUrl", "username", "password"].some(
        (key) => key in next && next[key] !== camera[key]
      );
      const addressChanged = "url" in next && next.url !== camera.url;
      Object.assign(camera, next);
      if (streamChanged) forget(camera.id);
      if (streamChanged) ptz.reset(camera, { address: addressChanged });
      // What was recorded is of the old stream; then start or stop
      // recording to match the switch.
      if (streamChanged) recorders.forget(camera.id);
      recorders.sync(camera.id);
      await persistAndTell();
      return describe(camera);
    })
  );

  router.delete(
    "/:id",
    requireAdmin,
    handle(async (req) => {
      const camera = need(req.params.id);
      data.cameras.splice(data.cameras.indexOf(camera), 1);
      forget(camera.id);
      ptz.reset(camera);
      recorders.forget(camera.id);
      await persistAndTell();
    })
  );

  router.post(
    "/:id/test",
    handle((req) => {
      needFfmpeg();
      return test(need(req.params.id), req.query.sub === "1");
    })
  );

  router.get(
    "/:id/status",
    handle(async (req) => {
      const camera = need(req.params.id);
      const sub = req.query.sub === "1" ? 1 : 0;
      const direct = feeds.get(`${camera.id}|${sub}|mp4`);
      const jpeg = feeds.get(`${camera.id}|${sub}|mjpeg`);
      return {
        ...describe(camera),
        ffmpeg: ffmpegAvailable(),
        direct: direct ? direct.status() : null,
        jpeg: jpeg ? jpeg.status() : null,
        // null unless the camera is recorded: { running, live, seconds,
        // bytes, keepSeconds, error }.
        recorder: await recorders.freshStatus(camera.id),
        error: direct?.error || jpeg?.error || (ffmpegAvailable() ? null : NO_FFMPEG),
      };
    })
  );

  // Open, like watching: anyone at practice may save what just happened.
  router.post(
    "/:id/clip",
    handle((req) => {
      needFfmpeg();
      return recorders.clip(need(req.params.id), Number(req.body?.seconds));
    })
  );

  router.get("/:id/snapshot.jpg", async (req, res) => {
    try {
      needFfmpeg();
      const camera = need(req.params.id);
      // The small stream when there is one: it's only a thumbnail.
      const picture = await snapshot(camera, Boolean(camera.subUrl));
      res.set("Content-Type", "image/jpeg");
      res.set("Cache-Control", "no-store");
      res.send(picture);
    } catch (error) {
      res.status(ERROR_STATUS[error.code] || 502).json({ error: error.message });
    }
  });

  const stream = (kind) => (req, res) => {
    const camera = find(req.params.id);
    if (!camera) return res.status(404).json({ error: "No such camera." });
    if (!ffmpegAvailable()) return res.status(501).json({ error: NO_FFMPEG });
    const sub = req.query.sub === "1" && Boolean(camera.subUrl);
    return feed(camera, sub, kind).serve(req, res);
  };
  router.get("/:id/stream.mp4", stream("mp4"));
  router.get("/:id/stream.mjpeg", stream("mjpeg"));

  ptz.routes(router);

  // Resolves once any camera that was moving has been told to stop.
  const close = () => {
    const stopped = ptz.close();
    for (const id of new Set([...feeds.keys()].map((key) => key.split("|")[0]))) forget(id);
    // Stops the recorders; what they recorded stays for the next start.
    recorders.close();
    return stopped;
  };
  // For the System status page: each camera and whether it's being watched.
  // Never contacts a camera.
  const overview = () =>
    data.cameras.map((camera) => {
      const running = [...feeds]
        .filter(([key]) => key.startsWith(`${camera.id}|`))
        .map(([, entry]) => entry.status());
      return {
        ...describe(camera),
        running: running.some((status) => status.running),
        viewers: running.reduce((sum, status) => sum + (status.viewers || 0), 0),
        error: running.find((status) => status.error)?.error ?? null,
        recorder: recorders.status(camera.id),
      };
    });

  return { router, close, overview };
}

module.exports = { createCameras };
