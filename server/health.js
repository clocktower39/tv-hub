// GET /api/health: one cheap, read-only snapshot of the Pi and of what TV
// Hub is doing, for the System status page. It only reads what the server
// already knows (plus a few files and `vcgencmd`), so it never wakes a TV
// or makes one show a pairing prompt.
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const CACHE_MS = 2_000;
const TEMP_FILE = "/sys/class/thermal/thermal_zone0/temp";
const { version } = require("./package.json");

// What the bits of `vcgencmd get_throttled` mean. The low bits are "right
// now", the same ones shifted up by 16 are "at some point since boot".
const THROTTLE_BITS = {
  underVoltage: 0x1,
  frequencyCapped: 0x2,
  throttled: 0x4,
  softTempLimit: 0x8,
};

const run = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 1500 }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout).trim())
    );
  });

async function cpuTemperature() {
  try {
    const raw = Number(await fs.promises.readFile(TEMP_FILE, "utf8"));
    return Number.isFinite(raw) ? Math.round(raw / 100) / 10 : null;
  } catch {
    return null; // not a Pi (or no sensor)
  }
}

// null when this machine has no vcgencmd; then we stop asking.
let hasVcgencmd = true;
async function throttling() {
  if (!hasVcgencmd) return null;
  try {
    const match = /throttled=(0x[0-9a-f]+)/i.exec(await run("vcgencmd", ["get_throttled"]));
    if (!match) return null;
    const bits = Number.parseInt(match[1], 16);
    const read = (shift) =>
      Object.fromEntries(
        Object.entries(THROTTLE_BITS).map(([name, bit]) => [name, Boolean(bits & (bit << shift))])
      );
    return { raw: match[1], now: read(0), sinceBoot: read(16) };
  } catch (error) {
    if (error.code === "ENOENT") hasVcgencmd = false;
    return null;
  }
}

async function diskSpace(dir) {
  // The data folder is only made on the first save; its parent is on the
  // same disk.
  for (const candidate of [dir, path.dirname(dir)]) {
    try {
      const stats = await fs.promises.statfs(candidate);
      return {
        totalBytes: stats.blocks * stats.bsize,
        freeBytes: stats.bavail * stats.bsize,
      };
    } catch {
      // try the parent
    }
  }
  return null;
}

// The few fields of a screen's state the status page shows. Screens send
// their own state, so only known fields of the expected type are passed on.
function screenSummary({ name, state = {} }) {
  const text = (value) => (typeof value === "string" ? value.slice(0, 40) : null);
  const number = (value) => (Number.isFinite(value) ? value : null);
  return {
    name,
    status: text(state.status),
    source: text(state.source),
    sourceName: text(state.sourceName),
    channel: number(state.channel) ?? text(state.channel),
    mode: text(state.mode),
    review: Boolean(state.review),
    delayActive: Boolean(state.delayActive),
    delaySetting: number(state.delaySetting),
  };
}

// The getters hand over state the server already keeps in memory:
//   cecMode()   "ready" | "starting" | "disabled"
//   piCamera()  PiCamera.status()
//   channels()  [{ id, live, review, watchers }]
//   screens()   [{ id, name, state }]
//   tvs()       saved smart TVs with their last known status
//   cameras()   saved network cameras, what's watching and recording them
//   clips()     { count, usedBytes, maxBytes } of the clip library
function createHealth({
  dataDir,
  cecMode,
  piCamera,
  channels,
  screens,
  tvs,
  cameras = () => [],
  clips = () => null,
}) {
  const startedAt = Date.now();
  let commit = null;
  run("git", ["-C", __dirname, "rev-parse", "--short", "HEAD"])
    .then((hash) => {
      commit = hash || null;
    })
    .catch(() => {});

  async function snapshot() {
    const [tempC, throttled, disk] = await Promise.all([
      cpuTemperature(),
      throttling(),
      diskSpace(dataDir),
    ]);
    return {
      at: Date.now(),
      server: {
        version,
        commit,
        node: process.version,
        startedAt,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      },
      system: {
        hostname: os.hostname(),
        uptimeSeconds: Math.round(os.uptime()),
        cpus: os.cpus().length,
        load: os.loadavg().map((value) => Math.round(value * 100) / 100),
        memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
        disk,
        tempC,
        throttled,
      },
      cec: { mode: cecMode(), ready: cecMode() === "ready" },
      piCamera: piCamera(),
      channels: channels(),
      screens: screens().map(screenSummary),
      tvs: tvs(),
      cameras: cameras(),
      clips: clips(),
    };
  }

  // Several phones with the page open share one snapshot.
  let cache = { at: 0, promise: null };
  return async function health(req, res) {
    if (!cache.promise || Date.now() - cache.at >= CACHE_MS) {
      cache = { at: Date.now(), promise: snapshot() };
    }
    try {
      res.set("Cache-Control", "no-store");
      res.json(await cache.promise);
    } catch (error) {
      cache = { at: 0, promise: null };
      console.error("Health:", error);
      res.status(500).json({ error: "Couldn't read the system status." });
    }
  };
}

module.exports = { createHealth };
