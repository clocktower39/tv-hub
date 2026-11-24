// Smart TV control: saved TVs, their drivers, custom buttons and the
// /api/tvs routes. HDMI-CEC (the Pi's own HDMI link) is one more target
// with id "cec", so the remote page drives every TV the same way.
//
//   GET    /api/tvs                     targets + key list
//   POST   /api/tvs/discover            scan the network
//   POST   /api/tvs                     add { type, host, name?, mac? }
//   PATCH  /api/tvs/:id                 { name?, host?, mac? }
//   DELETE /api/tvs/:id
//   GET    /api/tvs/:id/status          online / power / paired
//   POST   /api/tvs/:id/pair            asks the TV to allow TV Hub
//   POST   /api/tvs/:id/key             { key }
//   GET    /api/tvs/:id/apps            installed apps (?refresh=1)
//   GET    /api/tvs/:id/apps/:app/icon  app icon image
//   POST   /api/tvs/:id/launch          { appId }
//   GET    /api/tvs/:id/buttons         custom buttons
//   PUT    /api/tvs/:id/buttons         { buttons }
//   POST   /api/tvs/:id/run             { buttonId } runs a custom button
//   POST   /api/tvs/:id/text            { text } types it, or { key } for
//                                       "backspace" / "enter"
//   POST   /api/tvs/:id/open            { url } opens a web page on the TV
//   GET    /api/tvs/:id/schedules       timed buttons + the Pi's clock
//   PUT    /api/tvs/:id/schedules       { schedules }
//
// Routes that change the setup (discover, add, PATCH, DELETE, pair, PUT
// buttons, PUT schedules) go through requireAdmin (see ../admin.js); using the remote and
// every GET stay open.
const crypto = require("crypto");
const express = require("express");
const store = require("./store");
const { discover } = require("./discovery");
const { KEYS, KEY_IDS, unsupportedKey } = require("./keys");
const { normalizeMac, localAddressFor, isOwnName } = require("./net");
const samsung = require("./drivers/samsung");
const roku = require("./drivers/roku");
const lg = require("./drivers/lg");
const android = require("./drivers/android");

const DRIVERS = {
  samsung: samsung.SamsungTV,
  lg: lg.LgTV,
  roku: roku.RokuTV,
  android: android.AndroidTV,
};
const PROBES = { samsung: samsung.probe, roku: roku.probe, lg: lg.probe, android: android.probe };

const APPS_TTL_MS = 60_000;
const STATUS_TTL_MS = 3_000;
const MAX_BUTTONS = 48;
const MAX_STEPS = 20;
const MAX_WAIT_MS = 10_000;
const MAX_TEXT = 500;
const MAX_URL = 500;
const MAX_SCHEDULES = 24; // per TV
const SCHEDULE_CHECK_MS = 20_000;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID_PATTERN = /^[\w-]{1,40}$/;
const HOST_PATTERN = /^[a-zA-Z0-9.-]{1,253}(:\d{1,5})?$/;
// These drivers pick the TV's ports themselves.
const FIXED_PORT_TYPES = new Set(["samsung", "lg"]);
function checkHost(type, host) {
  if (!HOST_PATTERN.test(host)) throw fail("BAD_REQUEST", "That isn't a valid address.");
  if (FIXED_PORT_TYPES.has(type) && host.includes(":")) {
    throw fail("BAD_REQUEST", "Leave the port off the address for this kind of TV (like 192.168.1.20).");
  }
}
const BUTTON_COLORS = new Set(["default", "accent", "red", "green", "blue", "yellow", "purple"]);

// Keys the Pi's HDMI-CEC link understands.
const CEC_KEYS = [
  "power-toggle-function", "input-select", "setup-menu", "root-menu", "exit",
  "contents-menu", "up", "down", "left", "right", "select", "volume-up",
  "volume-down", "mute", "play", "pause", "rewind", "fast-forward",
  "backward", "forward", "channel-up", "channel-down",
];

const ERROR_STATUS = {
  UNSUPPORTED: 400,
  BAD_REQUEST: 400,
  DENIED: 403,
  NOT_FOUND: 404,
  NOT_PAIRED: 409,
  NO_ADB: 501,
  SAVE_FAILED: 507,
  OFFLINE: 504,
  TIMEOUT: 504,
};

const fail = (code, message) => Object.assign(new Error(message), { code });
const cleanText = (value, max = 40) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, "").trim().slice(0, max) : "";

// A web address a TV's browser can be sent to, tidied (spaces and odd
// characters percent-encoded).
function cleanUrl(value) {
  let parsed = null;
  if (typeof value === "string" && value.trim().length <= MAX_URL) {
    try {
      parsed = new URL(value.trim());
    } catch {
      // Reported below.
    }
  }
  if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.href.length > MAX_URL * 2) {
    throw fail("BAD_REQUEST", "That isn't a web address (it should start with http:// or https://).");
  }
  return parsed.href;
}

const two = (number) => String(number).padStart(2, "0");
const clockTime = (date) => `${two(date.getHours())}:${two(date.getMinutes())}`;

const openToAll = (req, res, next) => next();

function createTvHub({ io, getCec, cecMode, requireAdmin = openToAll }) {
  const data = store.load();
  const drivers = new Map(); // tv id -> driver
  const appsCache = new Map(); // tv id -> { at, apps }
  const statusCache = new Map(); // tv id -> { at, promise }
  const lastStatus = new Map(); // tv id -> { at, info }, the last answer
  const iconCache = new Map(); // `${id}/${app}` -> { type, data }

  const persist = () => store.save(data);
  // Saves, then runs `tell` (which lets the phones know) whether or not the
  // save worked: a change that couldn't be saved is still in use until the
  // next restart, so every phone should show it.
  const persistThen = async (tell) => {
    try {
      await persist();
    } finally {
      tell();
    }
  };

  // Forgets what we learned from a TV (after its address changes or it's
  // removed).
  function forget(id) {
    drivers.get(id)?.close();
    drivers.delete(id);
    appsCache.delete(id);
    statusCache.delete(id);
    lastStatus.delete(id);
    for (const key of iconCache.keys()) {
      if (key.startsWith(`${id}/`)) iconCache.delete(key);
    }
  }
  const changed = () => io.emit("tvs:changed");
  const findTv = (id) => data.tvs.find((tv) => tv.id === id);

  function driverFor(tv) {
    let driver = drivers.get(tv.id);
    if (!driver) {
      const Driver = DRIVERS[tv.type];
      driver = new Driver(tv, {
        // Drivers save tokens and MAC addresses they learn.
        save: (patch) => {
          Object.assign(tv, patch);
          persist().catch(() => {}); // logged by the store
          if (patch.auth) changed();
        },
      });
      drivers.set(tv.id, driver);
    }
    return driver;
  }

  // The CEC link as a driver-shaped object.
  const cecTarget = {
    keys: CEC_KEYS,
    async key(id) {
      if (!CEC_KEYS.includes(id)) throw unsupportedKey(id);
      const device = getCec();
      if (!device) throw fail("OFFLINE", "HDMI-CEC isn't ready yet.");
      await device.sendKey(id);
    },
    async info() {
      return {
        online: Boolean(getCec()),
        power: null,
        paired: true,
        mode: cecMode(),
      };
    },
  };

  function target(id) {
    if (id === "cec") return cecTarget;
    const tv = findTv(id);
    if (!tv) throw fail("NOT_FOUND", "No such TV.");
    return driverFor(tv);
  }

  const isPaired = (tv) =>
    tv.type === "roku" || Boolean(tv.auth?.token || tv.auth?.clientKey || tv.auth?.allowed);

  function describe(tv) {
    const Driver = DRIVERS[tv.type];
    const driver = driverFor(tv);
    return {
      id: tv.id,
      type: tv.type,
      typeLabel: Driver.label,
      name: tv.name,
      host: tv.host,
      model: tv.model || null,
      mac: tv.mac || null,
      paired: isPaired(tv),
      keys: driver.keys,
      apps: true,
      // What else this kind of TV can do: take typed text (and which extra
      // typing keys), open a web page.
      text: typeof driver.text === "function",
      textKeys: driver.textKeys || [],
      openUrl: typeof driver.openUrl === "function",
    };
  }

  function targets() {
    return [
      {
        id: "cec",
        type: "cec",
        typeLabel: "HDMI-CEC",
        name: "TV on the Pi's HDMI",
        host: null,
        paired: true,
        keys: CEC_KEYS,
        apps: false,
        text: false,
        textKeys: [],
        openUrl: false,
      },
      ...data.tvs.map(describe),
    ];
  }

  function status(id) {
    const cached = statusCache.get(id);
    if (cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.promise;
    const promise = target(id).info();
    statusCache.set(id, { at: Date.now(), promise });
    promise.then(
      (info) => {
        if (statusCache.get(id)?.promise === promise) lastStatus.set(id, { at: Date.now(), info });
      },
      () => {
        if (statusCache.get(id)?.promise === promise) statusCache.delete(id);
      }
    );
    return promise;
  }

  // Saved TVs with the last status a remote asked for, for /api/health.
  // Only reads what's in memory: it never contacts (or wakes) a TV.
  function overview() {
    return data.tvs.map((tv) => {
      const last = lastStatus.get(tv.id);
      return {
        name: tv.name,
        type: tv.type,
        typeLabel: DRIVERS[tv.type].label,
        host: tv.host,
        paired: isPaired(tv),
        status: last
          ? {
              checkedAt: last.at,
              online: Boolean(last.info?.online),
              power: last.info?.power ?? null,
              paired: last.info?.paired ?? null,
            }
          : null,
      };
    });
  }

  async function apps(id, refresh) {
    if (id === "cec") return [];
    const cached = appsCache.get(id);
    if (!refresh && cached && Date.now() - cached.at < APPS_TTL_MS) return cached.apps;
    const list = await target(id).apps();
    appsCache.set(id, { at: Date.now(), apps: list });
    return list;
  }

  // Opens a web page in the TV's browser and returns the address the TV
  // was given. An address that means "this computer" (localhost, pi.local)
  // is no use to the TV, so it gets our address on the TV's network.
  async function openUrl(id, url) {
    const driver = target(id);
    if (!driver.openUrl) throw fail("UNSUPPORTED", "This TV can't open web pages.");
    const parsed = new URL(url);
    if (await isOwnName(parsed.hostname)) {
      const address = await localAddressFor(findTv(id).host);
      if (address) parsed.hostname = address;
      else if (/^(localhost|127\.|\[::1\])/.test(parsed.hostname)) {
        throw fail(
          "BAD_REQUEST",
          `The TV can't open "${parsed.hostname}". Open TV Hub by the Pi's network address and try again.`
        );
      }
    }
    await driver.openUrl(parsed.href);
    return parsed.href;
  }

  // One piece of typing per TV at a time, so two phones (or two quick
  // sends) don't mix their letters.
  const typing = new Map(); // tv id -> promise of the last job
  function typeInOrder(id, job) {
    const next = (typing.get(id) || Promise.resolve()).catch(() => {}).then(job);
    typing.set(id, next);
    return next;
  }

  // canLaunch / canOpenUrl: HDMI-CEC can't open apps, and only some TVs
  // have a web browser.
  function cleanButtons(input, { canLaunch, canOpenUrl }) {
    if (!Array.isArray(input)) throw fail("BAD_REQUEST", "buttons must be a list");
    return input.slice(0, MAX_BUTTONS).map((button) => {
      const steps = (Array.isArray(button?.steps) ? button.steps : [])
        .slice(0, MAX_STEPS)
        .map((step) => {
          if (step?.type === "key" && KEY_IDS.has(step.key)) return { type: "key", key: step.key };
          if (step?.type === "app" && canLaunch && typeof step.appId === "string" && step.appId.length <= 200) {
            return { type: "app", appId: step.appId, name: cleanText(step.name, 60) };
          }
          if (step?.type === "url") {
            if (!canOpenUrl) throw fail("UNSUPPORTED", "This TV can't open web pages.");
            return { type: "url", url: cleanUrl(step.url) };
          }
          if (step?.type === "wait") {
            const ms = Math.round(Number(step.ms));
            if (ms > 0) return { type: "wait", ms: Math.min(ms, MAX_WAIT_MS) };
          }
          return null;
        })
        .filter(Boolean);
      if (steps.length === 0) {
        throw fail(
          "BAD_REQUEST",
          canLaunch
            ? "Every button needs at least one step."
            : "Every button needs at least one step (this TV can't open apps)."
        );
      }
      return {
        id: typeof button.id === "string" && ID_PATTERN.test(button.id)
          ? button.id
          : crypto.randomUUID(),
        label: cleanText(button.label, 24) || "Button",
        color: BUTTON_COLORS.has(button.color) ? button.color : "default",
        steps,
      };
    });
  }

  const running = new Set(); // one run per button at a time
  async function run(id, buttonId) {
    const button = (data.buttons[id] || []).find((entry) => entry.id === buttonId);
    if (!button) throw fail("NOT_FOUND", "No such button.");
    const runKey = `${id}/${buttonId}`;
    if (running.has(runKey)) return;
    running.add(runKey);
    try {
      const driver = target(id);
      for (const step of button.steps) {
        if (step.type === "key") await driver.key(step.key);
        else if (step.type === "app") {
          if (!driver.launch) throw fail("UNSUPPORTED", "This TV can't open apps.");
          await driver.launch(step.appId);
        }
        else if (step.type === "url") await openUrl(id, step.url);
        else if (step.type === "wait") await new Promise((resolve) => setTimeout(resolve, step.ms));
      }
    } finally {
      running.delete(runKey);
    }
  }

  // --- Schedules -------------------------------------------------------
  //
  // A schedule runs one of a TV's custom buttons at a time of day (the
  // Pi's clock and time zone) on chosen weekdays (0 = Sunday).

  const schedulesOf = (id) => data.schedules.filter((entry) => entry.tvId === id);

  // What the phone gets: lastFired is the scheduler's own bookkeeping.
  const publicSchedule = ({ id, buttonId, time, days, enabled, lastRun }) => ({
    id, buttonId, time, days, enabled, lastRun: lastRun || null,
  });

  // The Pi's idea of the time, for the schedule screen: a Pi without
  // internet (on its own hotspot) often has the wrong time.
  function clock() {
    const now = new Date();
    return {
      now: now.getTime(),
      time: clockTime(now),
      day: now.getDay(),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
    };
  }

  function cleanSchedules(input, tvId) {
    if (!Array.isArray(input)) throw fail("BAD_REQUEST", "schedules must be a list");
    if (input.length > MAX_SCHEDULES) {
      throw fail("BAD_REQUEST", `A TV can have up to ${MAX_SCHEDULES} schedules.`);
    }
    const buttonIds = new Set((data.buttons[tvId] || []).map((button) => button.id));
    const before = new Map(schedulesOf(tvId).map((entry) => [entry.id, entry]));
    const used = new Set();
    return input.map((entry) => {
      if (!buttonIds.has(entry?.buttonId)) {
        throw fail("BAD_REQUEST", "A schedule needs one of this TV's saved buttons.");
      }
      if (typeof entry.time !== "string" || !TIME_PATTERN.test(entry.time)) {
        throw fail("BAD_REQUEST", "A schedule needs a time like 07:30.");
      }
      const days = [...new Set(Array.isArray(entry.days) ? entry.days : [])]
        .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
        .sort();
      if (days.length === 0) throw fail("BAD_REQUEST", "Pick at least one day.");
      const id =
        typeof entry.id === "string" && ID_PATTERN.test(entry.id) && !used.has(entry.id)
          ? entry.id
          : crypto.randomUUID();
      used.add(id);
      const old = before.get(id);
      return {
        id,
        tvId,
        buttonId: entry.buttonId,
        time: entry.time,
        days,
        enabled: entry.enabled !== false,
        // Kept from before, never taken from the request.
        ...(old?.lastFired ? { lastFired: old.lastFired } : {}),
        ...(old?.lastRun ? { lastRun: old.lastRun } : {}),
      };
    });
  }

  async function fire(schedule, minute) {
    // Saved before running, so a restart within this minute doesn't run
    // the button a second time.
    schedule.lastFired = minute;
    await persist().catch(() => {});
    let error = null;
    try {
      await run(schedule.tvId, schedule.buttonId);
    } catch (problem) {
      error = problem.message;
      console.warn(`TVs: scheduled button failed (${schedule.time}):`, error);
    }
    // Looked up again: the list may have been saved anew while this ran.
    const current = data.schedules.find((entry) => entry.id === schedule.id);
    if (!current) return;
    current.lastRun = { at: Date.now(), ok: !error, error };
    await persist().catch(() => {});
    io.emit("tvs:schedules", { id: current.tvId });
  }

  // Runs what is due this minute. A minute that passed while the Pi was
  // off or busy is skipped, not made up for later: a TV switching itself
  // on an hour late is worse than not at all.
  function checkSchedules() {
    const now = new Date();
    const time = clockTime(now);
    const minute = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${time}`;
    for (const schedule of data.schedules) {
      if (
        schedule.enabled &&
        schedule.time === time &&
        schedule.days.includes(now.getDay()) &&
        schedule.lastFired !== minute
      ) {
        fire(schedule, minute).catch((error) => console.warn("TVs: schedule:", error.message));
      }
    }
  }

  // Three looks a minute, so every minute is seen at least twice.
  const scheduleTimer = setInterval(checkSchedules, SCHEDULE_CHECK_MS);
  scheduleTimer.unref();
  const firstCheck = setTimeout(checkSchedules, 1000);
  firstCheck.unref();

  // --- Routes ----------------------------------------------------------

  const router = express.Router();
  const handle = (fn) => async (req, res) => {
    try {
      const result = await fn(req, res);
      if (!res.headersSent) res.json(result ?? { ok: true });
    } catch (error) {
      const code = ERROR_STATUS[error.code] || 502;
      if (code >= 500) console.warn(`TVs: ${req.method} ${req.path}:`, error.message);
      if (!res.headersSent) res.status(code).json({ error: error.message, code: error.code || null });
    }
  };

  router.get("/", handle(() => ({ targets: targets(), keys: KEYS })));

  router.post(
    "/discover",
    requireAdmin,
    handle(async () => {
      const found = await discover();
      const known = new Set(data.tvs.map((tv) => tv.host));
      return { found: found.map((device) => ({ ...device, added: known.has(device.host) })) };
    })
  );

  router.post(
    "/",
    requireAdmin,
    handle(async (req) => {
      const { type } = req.body || {};
      const host = cleanText(req.body?.host, 260);
      if (!DRIVERS[type]) throw fail("BAD_REQUEST", "Unknown TV type.");
      checkHost(type, host);
      if (data.tvs.some((tv) => tv.host === host)) throw fail("BAD_REQUEST", "That TV is already added.");
      const probed = await PROBES[type](host).catch(() => null);
      const tv = {
        id: crypto.randomUUID(),
        type,
        host,
        name: cleanText(req.body?.name) || probed?.name || DRIVERS[type].label,
        model: probed?.model || cleanText(req.body?.model, 80) || null,
        mac: normalizeMac(req.body?.mac) || probed?.mac || null,
        auth: {},
        addedAt: Date.now(),
      };
      data.tvs.push(tv);
      await persistThen(changed);
      return describe(tv);
    })
  );

  router.patch(
    "/:id",
    requireAdmin,
    handle(async (req) => {
      const tv = findTv(req.params.id);
      if (!tv) throw fail("NOT_FOUND", "No such TV.");
      const rawMac = req.body?.mac;
      const mac = normalizeMac(rawMac);
      if (rawMac && !mac) {
        throw fail("BAD_REQUEST", "That isn't a valid MAC address (like 00:11:22:aa:bb:cc).");
      }
      const name = cleanText(req.body?.name);
      const host = cleanText(req.body?.host, 260);
      const moved = Boolean(host) && host !== tv.host;
      // Everything is checked before anything is changed.
      if (moved) checkHost(tv.type, host);
      if (name) tv.name = name;
      if (rawMac !== undefined) tv.mac = mac;
      if (moved) {
        tv.host = host;
        forget(tv.id);
      }
      await persistThen(changed);
      return describe(tv);
    })
  );

  router.delete(
    "/:id",
    requireAdmin,
    handle(async (req) => {
      const index = data.tvs.findIndex((tv) => tv.id === req.params.id);
      if (index < 0) throw fail("NOT_FOUND", "No such TV.");
      const [tv] = data.tvs.splice(index, 1);
      forget(tv.id);
      typing.delete(tv.id);
      delete data.buttons[tv.id];
      data.schedules = data.schedules.filter((entry) => entry.tvId !== tv.id);
      await persistThen(changed);
    })
  );

  router.get("/:id/status", handle((req) => status(req.params.id)));

  router.post(
    "/:id/pair",
    requireAdmin,
    handle(async (req) => {
      if (req.params.id === "cec") return { ok: true };
      await target(req.params.id).pair();
      statusCache.delete(req.params.id);
      changed();
      return { ok: true };
    })
  );

  router.post(
    "/:id/key",
    handle(async (req) => {
      const key = req.body?.key;
      if (!KEY_IDS.has(key)) throw fail("BAD_REQUEST", "Unknown key.");
      await target(req.params.id).key(key);
      return { key };
    })
  );

  router.get(
    "/:id/apps",
    handle(async (req) => ({ apps: await apps(req.params.id, req.query.refresh === "1") }))
  );

  router.get("/:id/apps/:appId/icon", async (req, res) => {
    const cacheKey = `${req.params.id}/${req.params.appId}`;
    try {
      let icon = iconCache.get(cacheKey);
      if (!icon) {
        icon = await target(req.params.id).icon(req.params.appId);
        if (icon) iconCache.set(cacheKey, icon);
      }
      if (!icon) return res.status(404).end();
      res.set("Content-Type", icon.type);
      res.set("Cache-Control", "public, max-age=86400");
      return res.send(icon.data);
    } catch {
      return res.status(404).end();
    }
  });

  router.post(
    "/:id/launch",
    handle(async (req) => {
      const appId = req.body?.appId;
      if (typeof appId !== "string" || !appId) throw fail("BAD_REQUEST", "appId is required.");
      await target(req.params.id).launch(appId);
    })
  );

  router.get(
    "/:id/buttons",
    handle((req) => {
      target(req.params.id); // 404s for unknown TVs
      return { buttons: data.buttons[req.params.id] || [] };
    })
  );

  router.put(
    "/:id/buttons",
    requireAdmin,
    handle(async (req) => {
      const driver = target(req.params.id);
      const { id } = req.params;
      data.buttons[id] = cleanButtons(req.body?.buttons, {
        canLaunch: Boolean(driver.launch),
        canOpenUrl: Boolean(driver.openUrl),
      });
      // A deleted button takes its schedules with it.
      const kept = new Set(data.buttons[id].map((button) => button.id));
      const count = data.schedules.length;
      data.schedules = data.schedules.filter(
        (entry) => entry.tvId !== id || kept.has(entry.buttonId)
      );
      await persistThen(() => {
        io.emit("tvs:buttons", { id });
        if (data.schedules.length !== count) io.emit("tvs:schedules", { id });
      });
      return { buttons: data.buttons[id] };
    })
  );

  router.post(
    "/:id/run",
    handle(async (req) => {
      await run(req.params.id, req.body?.buttonId);
    })
  );

  router.post(
    "/:id/text",
    handle(async (req) => {
      const { id } = req.params;
      const driver = target(id);
      if (!driver.text) throw fail("UNSUPPORTED", "This TV can't be typed on from here.");
      const key = req.body?.key;
      if (key !== undefined) {
        if (!driver.textKeys?.includes(key)) throw fail("UNSUPPORTED", "This TV has no such key.");
        await typeInOrder(id, () => driver.textKey(key));
        return { key };
      }
      if (typeof req.body?.text !== "string") throw fail("BAD_REQUEST", "text is required.");
      // Whole characters (an emoji is two code units), no control codes.
      const text = Array.from(req.body.text.replace(/[\u0000-\u001f\u007f]/g, ""))
        .slice(0, MAX_TEXT)
        .join("");
      if (!text) throw fail("BAD_REQUEST", "Nothing to type.");
      await typeInOrder(id, () => driver.text(text));
      return { typed: Array.from(text).length };
    })
  );

  router.post(
    "/:id/open",
    handle(async (req) => ({ url: await openUrl(req.params.id, cleanUrl(req.body?.url)) }))
  );

  const schedulesReply = (id) => ({
    schedules: schedulesOf(id).map(publicSchedule),
    clock: clock(),
  });

  router.get(
    "/:id/schedules",
    handle((req) => {
      target(req.params.id); // 404s for unknown TVs
      return schedulesReply(req.params.id);
    })
  );

  router.put(
    "/:id/schedules",
    requireAdmin,
    handle(async (req) => {
      const { id } = req.params;
      target(id);
      const next = cleanSchedules(req.body?.schedules, id);
      data.schedules = [...data.schedules.filter((entry) => entry.tvId !== id), ...next];
      await persistThen(() => io.emit("tvs:schedules", { id }));
      return schedulesReply(id);
    })
  );

  const close = () => {
    clearInterval(scheduleTimer);
    clearTimeout(firstCheck);
    drivers.forEach((driver) => driver.close());
  };
  return { router, close, overview };
}

module.exports = { createTvHub };
