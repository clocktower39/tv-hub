// Optional admin PIN. Without one (the default) everything is open, as
// before. With one, the routes that change the setup (adding or removing
// smart TVs, editing remote buttons, …) need a token that a phone gets by
// entering the PIN once.
//
//   GET  /api/admin         { pinSet, unlocked }
//   POST /api/admin/pin     { pin, currentPin? }  set, change or clear ("")
//   POST /api/admin/unlock  { pin } -> { token }
//   POST /api/admin/lock    forgets this phone's token
//
// Phones send the token as the X-Admin-Token header. Only a salted scrypt
// hash of the PIN is saved (server/data/admin.json); tokens live in memory,
// so a restart locks every phone again. Forgot the PIN? Delete admin.json
// and restart (see deploy/README.md).
const crypto = require("crypto");
const express = require("express");
const fs = require("fs");
const path = require("path");
const { DATA_DIR } = require("./tv/store");

const PIN_PATTERN = /^\d{4,8}$/;
const TOKEN_TTL_MS = 12 * 60 * 60_000;
const KEY_BYTES = 32;

// Wrong PINs per phone (by address), so guessing takes months and one phone
// can't lock out the others.
const WRONG_PIN_LIMITS = [
  { windowMs: 60_000, max: 5 },
  { windowMs: 60 * 60_000, max: 20 },
];
const LONGEST_WINDOW_MS = WRONG_PIN_LIMITS[WRONG_PIN_LIMITS.length - 1].windowMs;

const fail = (status, code, message, extra) =>
  Object.assign(new Error(message), { status, code, extra });

const scrypt = (pin, salt) =>
  new Promise((resolve, reject) => {
    crypto.scrypt(pin, salt, KEY_BYTES, (error, key) => (error ? reject(error) : resolve(key)));
  });

const isLoopback = (address = "") =>
  address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127.");

// The phone's address. Behind the app's own HTTPS proxy (Vite, on the same
// machine) every request arrives from 127.0.0.1, so then the address the
// proxy added to X-Forwarded-For counts instead. The header is only believed
// when the request really came from this machine, and only its last entry
// (the one the proxy wrote), so a phone can't make up an address.
function clientAddress(req) {
  const direct = req.socket?.remoteAddress || "";
  if (!isLoopback(direct)) return direct;
  const forwarded = String(req.headers["x-forwarded-for"] || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return forwarded[forwarded.length - 1] || direct;
}

function createAdmin({ dataDir = DATA_DIR } = {}) {
  const FILE = path.join(dataDir, "admin.json");
  let saved = load(); // { salt, hash } as Buffers, or null when no PIN is set
  const tokens = new Map(); // token -> expiry time
  const wrongPins = new Map(); // address -> [timestamps]

  function load() {
    try {
      const data = JSON.parse(fs.readFileSync(FILE, "utf8"));
      const salt = Buffer.from(String(data.salt || ""), "hex");
      const hash = Buffer.from(String(data.hash || ""), "hex");
      if (salt.length === 0 || hash.length !== KEY_BYTES) return null;
      return { salt, hash };
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.warn(`Admin: couldn't read ${FILE}:`, error.message);
      }
      return null;
    }
  }

  // Through a temp file, so a crash mid-write can't leave half a file.
  async function save() {
    if (!saved) {
      await fs.promises.rm(FILE, { force: true });
      return;
    }
    const text = JSON.stringify(
      { salt: saved.salt.toString("hex"), hash: saved.hash.toString("hex") },
      null,
      2
    );
    await fs.promises.mkdir(dataDir, { recursive: true });
    const temp = `${FILE}.tmp`;
    await fs.promises.writeFile(temp, text, { mode: 0o600 });
    await fs.promises.rename(temp, FILE);
  }

  const pinSet = () => Boolean(saved);

  function tokenValid(req) {
    const token = req.headers["x-admin-token"];
    if (typeof token !== "string" || !token) return false;
    const expires = tokens.get(token);
    if (!expires) return false;
    if (expires <= Date.now()) {
      tokens.delete(token);
      return false;
    }
    return true;
  }

  function newToken() {
    const token = crypto.randomBytes(32).toString("base64url");
    tokens.set(token, Date.now() + TOKEN_TTL_MS);
    return token;
  }

  function recentWrongPins(address) {
    const now = Date.now();
    return (wrongPins.get(address) || []).filter((at) => now - at < LONGEST_WINDOW_MS);
  }

  // Throws "locked" when this address has used up its wrong guesses.
  function checkNotLocked(address) {
    const now = Date.now();
    const recent = recentWrongPins(address);
    let waitMs = 0;
    for (const { windowMs, max } of WRONG_PIN_LIMITS) {
      const inWindow = recent.filter((at) => now - at < windowMs);
      if (inWindow.length >= max) {
        // Free again once enough old guesses have left this window.
        const blocking = inWindow[inWindow.length - max];
        waitMs = Math.max(waitMs, blocking + windowMs - now);
      }
    }
    if (waitMs <= 0) return;
    const seconds = Math.ceil(waitMs / 1000);
    const wait =
      seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;
    throw fail(429, "LOCKED", `Too many wrong PINs. Try again in ${wait}.`, {
      retryAfter: seconds,
    });
  }

  // Checks a PIN against the saved hash; wrong ones count toward the lock.
  async function verifyPin(req, pin) {
    const address = clientAddress(req);
    checkNotLocked(address);
    // Hash whatever was sent, so a malformed PIN takes as long as a wrong one.
    // (`saved` can change during the hash; check against the one hashed.)
    const { salt, hash } = saved;
    const key = await scrypt(typeof pin === "string" ? pin : "", salt);
    if (crypto.timingSafeEqual(key, hash)) return;
    wrongPins.set(address, [...recentWrongPins(address), Date.now()]);
    throw fail(401, "WRONG_PIN", "Wrong PIN.");
  }

  setInterval(() => {
    const now = Date.now();
    for (const [token, expires] of tokens) {
      if (expires <= now) tokens.delete(token);
    }
    for (const address of wrongPins.keys()) {
      if (recentWrongPins(address).length === 0) wrongPins.delete(address);
    }
  }, 10 * 60_000).unref();

  // Express middleware for routes that change the setup.
  function requireAdmin(req, res, next) {
    if (!pinSet() || tokenValid(req)) return next();
    return res
      .status(401)
      .json({ error: "Enter the admin PIN to change this.", code: "ADMIN" });
  }

  // --- Routes ----------------------------------------------------------

  const router = express.Router();
  const handle = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (error) {
      if (!error.status) console.error("Admin:", error);
      res.status(error.status || 500).json({
        error: error.status ? error.message : "Something went wrong on the server.",
        code: error.code || null,
        ...error.extra,
      });
    }
  };

  router.get(
    "/",
    handle((req) => ({ pinSet: pinSet(), unlocked: !pinSet() || tokenValid(req) }))
  );

  // Unlocks and PIN changes run one at a time: two phones setting a PIN at
  // once can't both pass the "no PIN yet" check, and an unlock can't finish
  // against a PIN that was changed while it was being checked.
  let changing = Promise.resolve();
  const inTurn = (fn) => {
    const result = changing.then(fn);
    changing = result.catch(() => {});
    return result;
  };

  router.post(
    "/unlock",
    handle((req) =>
      inTurn(async () => {
        if (!pinSet()) throw fail(400, "NO_PIN", "No admin PIN is set.");
        await verifyPin(req, req.body?.pin);
        return { token: newToken(), expiresIn: TOKEN_TTL_MS / 1000 };
      })
    )
  );

  router.post(
    "/lock",
    handle((req) => {
      tokens.delete(req.headers["x-admin-token"]);
      return { pinSet: pinSet(), unlocked: !pinSet() };
    })
  );

  router.post("/pin", handle((req) => inTurn(() => changePin(req))));

  async function changePin(req) {
    const pin = req.body?.pin ?? "";
    if (pin !== "" && !(typeof pin === "string" && PIN_PATTERN.test(pin))) {
      throw fail(400, "BAD_PIN", "The PIN must be 4 to 8 digits.");
    }
    if (pinSet() && !tokenValid(req)) {
      if (req.body?.currentPin === undefined) {
        throw fail(401, "ADMIN", "Enter the current PIN to change it.");
      }
      await verifyPin(req, req.body.currentPin);
    }
    if (pin === "") {
      saved = null;
    } else {
      const salt = crypto.randomBytes(16);
      saved = { salt, hash: await scrypt(pin, salt) };
    }
    await save();
    // Every phone unlocks again with the new PIN; this one stays unlocked.
    tokens.clear();
    return saved
      ? { pinSet: true, unlocked: true, token: newToken() }
      : { pinSet: false, unlocked: true };
  }

  return { router, requireAdmin, pinSet };
}

module.exports = { createAdmin, clientAddress };
