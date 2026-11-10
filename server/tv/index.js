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
const crypto = require("crypto");
const express = require("express");
const store = require("./store");
const { discover } = require("./discovery");
const { KEYS, KEY_IDS, unsupportedKey } = require("./keys");
const { normalizeMac } = require("./net");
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
const HOST_PATTERN = /^[a-zA-Z0-9.-]{1,253}(:\d{1,5})?$/;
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
  OFFLINE: 504,
  TIMEOUT: 504,
};

const fail = (code, message) => Object.assign(new Error(message), { code });
const cleanText = (value, max = 40) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, "").trim().slice(0, max) : "";

function createTvHub({ io, getCec, cecMode }) {
  const data = store.load();
  const drivers = new Map(); // tv id -> driver
  const appsCache = new Map(); // tv id -> { at, apps }
  const statusCache = new Map(); // tv id -> { at, promise }
  const iconCache = new Map(); // `${id}/${app}` -> { type, data }

  const persist = () => store.save(data);

  // Forgets what we learned from a TV (after its address changes or it's
  // removed).
  function forget(id) {
    drivers.get(id)?.close();
    drivers.delete(id);
    appsCache.delete(id);
    statusCache.delete(id);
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
          persist();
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

  function describe(tv) {
    const Driver = DRIVERS[tv.type];
    return {
      id: tv.id,
      type: tv.type,
      typeLabel: Driver.label,
      name: tv.name,
      host: tv.host,
      model: tv.model || null,
      mac: tv.mac || null,
      paired: tv.type === "roku" || Boolean(tv.auth?.token || tv.auth?.clientKey || tv.auth?.allowed),
      keys: driverFor(tv).keys,
      apps: true,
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
      },
      ...data.tvs.map(describe),
    ];
  }

  function status(id) {
    const cached = statusCache.get(id);
    if (cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.promise;
    const promise = target(id).info();
    statusCache.set(id, { at: Date.now(), promise });
    promise.catch(() => {
      if (statusCache.get(id)?.promise === promise) statusCache.delete(id);
    });
    return promise;
  }

  async function apps(id, refresh) {
    if (id === "cec") return [];
    const cached = appsCache.get(id);
    if (!refresh && cached && Date.now() - cached.at < APPS_TTL_MS) return cached.apps;
    const list = await target(id).apps();
    appsCache.set(id, { at: Date.now(), apps: list });
    return list;
  }

  // canLaunch is false for HDMI-CEC, which can't open apps.
  function cleanButtons(input, canLaunch) {
    if (!Array.isArray(input)) throw fail("BAD_REQUEST", "buttons must be a list");
    return input.slice(0, MAX_BUTTONS).map((button) => {
      const steps = (Array.isArray(button?.steps) ? button.steps : [])
        .slice(0, MAX_STEPS)
        .map((step) => {
          if (step?.type === "key" && KEY_IDS.has(step.key)) return { type: "key", key: step.key };
          if (step?.type === "app" && canLaunch && typeof step.appId === "string" && step.appId.length <= 200) {
            return { type: "app", appId: step.appId, name: cleanText(step.name, 60) };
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
        id: typeof button.id === "string" && /^[\w-]{1,40}$/.test(button.id)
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
        else if (step.type === "wait") await new Promise((resolve) => setTimeout(resolve, step.ms));
      }
    } finally {
      running.delete(runKey);
    }
  }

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
    handle(async () => {
      const found = await discover();
      const known = new Set(data.tvs.map((tv) => tv.host));
      return { found: found.map((device) => ({ ...device, added: known.has(device.host) })) };
    })
  );

  router.post(
    "/",
    handle(async (req) => {
      const { type } = req.body || {};
      const host = cleanText(req.body?.host, 260);
      if (!DRIVERS[type]) throw fail("BAD_REQUEST", "Unknown TV type.");
      if (!HOST_PATTERN.test(host)) throw fail("BAD_REQUEST", "That isn't a valid address.");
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
      await persist();
      changed();
      return describe(tv);
    })
  );

  router.patch(
    "/:id",
    handle(async (req) => {
      const tv = findTv(req.params.id);
      if (!tv) throw fail("NOT_FOUND", "No such TV.");
      const rawMac = req.body?.mac;
      const mac = normalizeMac(rawMac);
      if (rawMac && !mac) {
        throw fail("BAD_REQUEST", "That isn't a valid MAC address (like 00:11:22:aa:bb:cc).");
      }
      const name = cleanText(req.body?.name);
      if (name) tv.name = name;
      if (rawMac !== undefined) tv.mac = mac;
      const host = cleanText(req.body?.host, 260);
      if (host && host !== tv.host) {
        if (!HOST_PATTERN.test(host)) throw fail("BAD_REQUEST", "That isn't a valid address.");
        tv.host = host;
        forget(tv.id);
      }
      await persist();
      changed();
      return describe(tv);
    })
  );

  router.delete(
    "/:id",
    handle(async (req) => {
      const index = data.tvs.findIndex((tv) => tv.id === req.params.id);
      if (index < 0) throw fail("NOT_FOUND", "No such TV.");
      const [tv] = data.tvs.splice(index, 1);
      forget(tv.id);
      delete data.buttons[tv.id];
      await persist();
      changed();
    })
  );

  router.get("/:id/status", handle((req) => status(req.params.id)));

  router.post(
    "/:id/pair",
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
    handle(async (req) => {
      const driver = target(req.params.id);
      data.buttons[req.params.id] = cleanButtons(req.body?.buttons, Boolean(driver.launch));
      await persist();
      io.emit("tvs:buttons", { id: req.params.id });
      return { buttons: data.buttons[req.params.id] };
    })
  );

  router.post(
    "/:id/run",
    handle(async (req) => {
      await run(req.params.id, req.body?.buttonId);
    })
  );

  const close = () => drivers.forEach((driver) => driver.close());
  return { router, close };
}

module.exports = { createTvHub };
