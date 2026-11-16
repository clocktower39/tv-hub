// The clip library: short videos kept on the Pi so a coach can show a stunt
// again later, or an athlete can take it home.
//
//   GET    /api/clips             { clips (newest first), usedBytes, maxBytes }
//   POST   /api/clips             the request body is the video itself
//                                 (Content-Type video/webm or video/mp4);
//                                 ?name=&source=&seconds= describe it.
//                                 -> { clip, removed }
//   GET    /api/clips/:id/file    the video (HTTP Range works, so phones can
//                                 seek); ?download=1 offers it as a download
//   PATCH  /api/clips/:id         { name }
//   DELETE /api/clips/:id         (through requireAdmin, see ../admin.js)
//
// Saving is open to every phone and TV on the network, like everything that
// isn't setup. "clips:changed" goes out over Socket.IO after any change.
//
// The videos are files in DATA_DIR/clips/, named by their id, next to
// index.json which lists them. The library has a size limit: when a new clip
// doesn't fit, the oldest ones are deleted to make room (`removed` in the
// answer says which).
const crypto = require("crypto");
const express = require("express");
const fs = require("fs");
const path = require("path");
const { pipeline } = require("stream/promises");
const { Transform } = require("stream");
const { DATA_DIR } = require("../tv/store");

const MB = 1024 * 1024;
const positive = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

const TYPES = { "video/webm": "webm", "video/mp4": "mp4" };
const ID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FILE_PATTERN = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(webm|mp4)$/;
const MAX_SECONDS = 24 * 60 * 60;

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const cleanText = (value, max) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, max)
    : "";
const cleanSeconds = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= MAX_SECONDS
    ? Math.round(number * 10) / 10
    : null;
};
const megabytes = (bytes) => `${Math.round(bytes / MB)} MB`;

// "video/webm;codecs=vp9,opus" -> "video/webm"; null for anything else.
const videoType = (header) => {
  const type = String(header || "").split(";")[0].trim().toLowerCase();
  return TYPES[type] ? type : null;
};

// Used when no admin PIN middleware is passed in.
const open = (req, res, next) => next();

function createClips({ io, requireAdmin = open, dataDir = DATA_DIR } = {}) {
  const DIR = path.join(dataDir, "clips");
  const INDEX = path.join(DIR, "index.json");
  const maxBytes = Math.round(positive(process.env.CLIPS_MAX_GB, 8) * 1024 * MB);
  const maxClipBytes = Math.round(positive(process.env.CLIPS_MAX_CLIP_MB, 300) * MB);
  // Other things on the Pi need the disk too (logs, updates, the cameras'
  // rolling recordings), so nothing is saved once it gets this full.
  const minFreeBytes = Math.round(positive(process.env.CLIPS_MIN_FREE_MB, 500) * MB);

  fs.mkdirSync(DIR, { recursive: true });
  let clips = load(); // oldest first

  const fileOf = (clip) => path.join(DIR, `${clip.id}.${TYPES[clip.type]}`);
  const usedBytes = () => clips.reduce((sum, clip) => sum + clip.bytes, 0);
  const changed = () => io?.emit("clips:changed");

  // Reads the index and makes it match the folder: entries without a file
  // are dropped, videos without an entry (a lost or damaged index) are
  // listed again, and half-finished uploads are deleted.
  function load() {
    let listed = [];
    try {
      const data = JSON.parse(fs.readFileSync(INDEX, "utf8"));
      if (Array.isArray(data.clips)) listed = data.clips;
    } catch (error) {
      if (error.code !== "ENOENT") console.warn(`Clips: couldn't read ${INDEX}:`, error.message);
    }
    const onDisk = new Map(); // id -> { type, bytes, mtimeMs }
    for (const name of fs.readdirSync(DIR)) {
      const file = path.join(DIR, name);
      if (name.endsWith(".part")) {
        fs.rmSync(file, { force: true });
        continue;
      }
      const match = FILE_PATTERN.exec(name);
      if (!match) continue;
      const stats = fs.statSync(file);
      const type = match[2] === "mp4" ? "video/mp4" : "video/webm";
      onDisk.set(match[1], { type, bytes: stats.size, mtimeMs: stats.mtimeMs });
    }
    const result = [];
    for (const entry of listed) {
      const found = entry && typeof entry.id === "string" ? onDisk.get(entry.id) : null;
      if (!found) continue;
      onDisk.delete(entry.id);
      result.push({
        id: entry.id,
        name: cleanText(entry.name, 80) || "Clip",
        source: cleanText(entry.source, 40),
        createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : Math.round(found.mtimeMs),
        seconds: cleanSeconds(entry.seconds),
        bytes: found.bytes,
        type: found.type,
      });
    }
    for (const [id, found] of onDisk) {
      result.push({
        id,
        name: "Recovered clip",
        source: "",
        createdAt: Math.round(found.mtimeMs),
        seconds: null,
        bytes: found.bytes,
        type: found.type,
      });
    }
    return result.sort((a, b) => a.createdAt - b.createdAt);
  }

  // Through a temp file, so a crash mid-write can't leave half an index.
  async function persist() {
    const temp = `${INDEX}.tmp`;
    await fs.promises.writeFile(temp, JSON.stringify({ clips }, null, 2), { mode: 0o600 });
    await fs.promises.rename(temp, INDEX);
  }

  // Changes to the list happen one at a time, so two uploads finishing
  // together can't both count on the same free room.
  let queue = Promise.resolve();
  const exclusive = (fn) => {
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  };

  const find = (id) =>
    typeof id === "string" && ID_PATTERN.test(id) ? clips.find((clip) => clip.id === id) : null;
  const need = (id) => {
    const clip = find(id);
    if (!clip) throw fail(404, "NOT_FOUND", "That clip isn't on the Pi any more.");
    return clip;
  };

  async function checkDiskSpace(incomingBytes = 0) {
    let free;
    try {
      const stats = await fs.promises.statfs(DIR);
      free = stats.bavail * stats.bsize;
    } catch {
      return; // can't tell on this system; the library limit still holds
    }
    if (free - incomingBytes < minFreeBytes) {
      throw fail(
        507,
        "DISK_FULL",
        `The Pi's disk is almost full (${megabytes(free)} free), so the clip wasn't saved. Delete some clips first.`
      );
    }
  }

  function checkSize(bytes) {
    if (bytes > Math.min(maxClipBytes, maxBytes)) {
      throw fail(
        413,
        "TOO_BIG",
        `That clip is too big to keep on the Pi (the most is ${megabytes(Math.min(maxClipBytes, maxBytes))}). Try a shorter one.`
      );
    }
  }

  // Lists a finished file (already in DIR under a temporary name) as a clip
  // and deletes the oldest clips if the library is now over its limit.
  function adopt(tempFile, id, type, meta) {
    return exclusive(async () => {
      const { size } = await fs.promises.stat(tempFile);
      if (size === 0) throw fail(400, "EMPTY", "That video was empty.");
      checkSize(size);
      const clip = {
        id,
        name: cleanText(meta.name, 80) || "Clip",
        source: cleanText(meta.source, 40),
        createdAt: Date.now(),
        seconds: cleanSeconds(meta.seconds),
        bytes: size,
        type,
      };
      await fs.promises.rename(tempFile, fileOf(clip));
      clips.push(clip);
      const removed = [];
      while (usedBytes() > maxBytes && clips[0] !== clip) {
        const oldest = clips.shift();
        await fs.promises.rm(fileOf(oldest), { force: true });
        removed.push(oldest);
      }
      await persist();
      if (removed.length) {
        console.log(`Clips: deleted the ${removed.length} oldest to make room for "${clip.name}".`);
      }
      changed();
      return { clip, removed };
    });
  }

  // For clips made on the Pi itself (a camera's last N seconds): moves the
  // file at `source` into the library. meta: { name, source, seconds, type }.
  // Resolves to { clip, removed }; the file is gone from `source` either way.
  async function addFile(source, meta = {}) {
    const type = videoType(meta.type);
    const id = crypto.randomUUID();
    const temp = path.join(DIR, `${id}.part`);
    try {
      if (!type) throw fail(415, "BAD_TYPE", "Clips are WebM or MP4 videos.");
      const { size } = await fs.promises.stat(source);
      checkSize(size);
      await checkDiskSpace();
      try {
        await fs.promises.rename(source, temp);
      } catch (error) {
        if (error.code !== "EXDEV") throw error;
        // From another disk: it has to be copied, so there must be room.
        await checkDiskSpace(size);
        await fs.promises.copyFile(source, temp);
      }
      return await adopt(temp, id, type, meta);
    } finally {
      await fs.promises.rm(source, { force: true }).catch(() => {});
      await fs.promises.rm(temp, { force: true }).catch(() => {});
    }
  }

  // Writes the request body to a temp file without ever holding more than a
  // chunk of it in memory, and gives up as soon as it is over the cap.
  async function receive(req, temp) {
    let received = 0;
    const counter = new Transform({
      transform(chunk, encoding, done) {
        received += chunk.length;
        if (received > maxClipBytes) {
          done(fail(413, "TOO_BIG", `Clips can be up to ${megabytes(maxClipBytes)}.`));
        } else {
          done(null, chunk);
        }
      },
    });
    try {
      await pipeline(req, counter, fs.createWriteStream(temp, { mode: 0o600 }));
    } catch (error) {
      if (error.status) throw error;
      if (error.code === "ENOSPC") {
        throw fail(507, "DISK_FULL", "The Pi's disk is full, so the clip wasn't saved.");
      }
      // The phone went away mid-upload; nobody is left to read the answer.
      throw fail(400, "ABORTED", "The upload stopped before the whole clip arrived.");
    }
  }

  // Whether a file starts like the video it claims to be: WebM begins with
  // the EBML mark, MP4 has "ftyp" after a 4-byte size. Uploads are open to
  // the whole network, so at least it has to be a video.
  async function looksLike(file, type) {
    const handle = await fs.promises.open(file, "r");
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0);
      if (bytesRead < 12) return false;
      return type === "video/webm"
        ? buffer.readUInt32BE(0) === 0x1a45dfa3
        : buffer.toString("latin1", 4, 8) === "ftyp";
    } finally {
      await handle.close();
    }
  }

  // --- Routes ----------------------------------------------------------

  const router = express.Router();
  const handle = (fn) => async (req, res) => {
    try {
      const result = await fn(req, res);
      if (!res.headersSent) res.json(result ?? { ok: true });
    } catch (error) {
      if (!error.status) console.error("Clips:", error);
      if (res.headersSent) return;
      res.status(error.status || 500).json({
        error: error.status ? error.message : "Something went wrong on the Pi.",
        code: error.code || null,
      });
    }
  };

  const overview = () => ({ count: clips.length, usedBytes: usedBytes(), maxBytes });

  router.get(
    "/",
    handle(() => ({ clips: [...clips].reverse(), usedBytes: usedBytes(), maxBytes }))
  );

  router.post(
    "/",
    handle(async (req, res) => {
      // A refused upload may still be on its way; without this the phone
      // would keep sending into a connection nobody reads.
      const refuse = (error) => {
        res.set("Connection", "close");
        throw error;
      };
      const type = videoType(req.headers["content-type"]);
      if (!type) refuse(fail(415, "BAD_TYPE", "Clips are WebM or MP4 videos."));
      const announced = Number(req.headers["content-length"]);
      if (announced > maxClipBytes) {
        refuse(fail(413, "TOO_BIG", `Clips can be up to ${megabytes(maxClipBytes)}.`));
      }
      try {
        checkSize(announced || 0);
        await checkDiskSpace(announced || 0);
      } catch (error) {
        refuse(error);
      }
      const id = crypto.randomUUID();
      const temp = path.join(DIR, `${id}.part`);
      try {
        await receive(req, temp);
        if (!(await looksLike(temp, type))) {
          throw fail(415, "BAD_TYPE", "That file isn't a WebM or MP4 video.");
        }
        return await adopt(temp, id, type, req.query);
      } catch (error) {
        if (!req.complete) res.set("Connection", "close");
        throw error;
      } finally {
        await fs.promises.rm(temp, { force: true }).catch(() => {});
      }
    })
  );

  router.get(
    "/:id/file",
    handle((req, res) => {
      const clip = need(req.params.id);
      if (req.query.download === "1") {
        // Sets Content-Disposition with a filename every browser accepts.
        const safe = clip.name.replace(/[\\/:*?"<>|]/g, "_");
        res.attachment(`${safe}.${TYPES[clip.type]}`);
      }
      res.set("Content-Type", clip.type);
      // sendFile answers Range requests (206 with the asked-for part), which
      // is how phones seek in a video and how Safari plays one at all. The
      // file name comes from the index, never from the request. (`root`
      // also keeps a dot in the data folder's own path from being refused.)
      const options = { root: DIR, acceptRanges: true, cacheControl: false };
      return new Promise((resolve) => {
        res.sendFile(path.basename(fileOf(clip)), options, (error) => {
          // 416: asked for a part past the end of the file.
          if (error?.status === 416 && !res.headersSent) {
            res.status(416).end();
          } else if (error && !res.headersSent) {
            res.status(404).json({ error: "That clip isn't on the Pi any more.", code: "NOT_FOUND" });
          }
          resolve();
        });
      });
    })
  );

  router.patch(
    "/:id",
    handle((req) =>
      exclusive(async () => {
        const clip = need(req.params.id);
        const name = cleanText(req.body?.name, 80);
        if (!name) throw fail(400, "BAD_REQUEST", "The clip needs a name.");
        clip.name = name;
        await persist();
        changed();
        return clip;
      })
    )
  );

  router.delete(
    "/:id",
    requireAdmin,
    handle((req) =>
      exclusive(async () => {
        const clip = need(req.params.id);
        clips = clips.filter((entry) => entry !== clip);
        await fs.promises.rm(fileOf(clip), { force: true });
        await persist();
        changed();
      })
    )
  );

  // Nothing runs in the background; half-finished uploads are cleared at
  // the next start.
  const close = () => {};

  return { router, close, overview, addFile, dir: DIR };
}

module.exports = { createClips };
