// Moving cameras that can pan, tilt or zoom (ONVIF PTZ).
//
//   GET  /api/cameras/:id/ptz        { ptz, panTilt, zoom, home, message }
//                                    (asks the camera the first time)
//   POST /api/cameras/:id/ptz/check  the same, asking the camera again
//   POST /api/cameras/:id/ptz        { pan, tilt, zoom }, each -1..1: keep
//                                    moving at that speed. Stops by itself
//                                    AUTO_STOP_MS after the last request, so
//                                    whoever holds the button keeps asking.
//   POST /api/cameras/:id/ptz/stop
//   POST /api/cameras/:id/ptz/home   back to the camera's home position
//
// These are operating controls like the remote's keys, so they aren't behind
// the admin PIN.
//
// What is known about a camera is saved on it as `camera.ptz`:
// { can, service, address, token, panTilt, zoom, home, checkedAt }. Cameras
// found by the scan already have their ONVIF address (`camera.service`);
// for cameras added by RTSP address it is guessed (see candidates()).
const onvif = require("./onvif");
const { isRtsp, scrub } = require("./ffmpeg");

const AUTO_STOP_MS = 600;
const STOP_RETRIES = 3;
const GUESS_TIMEOUT_MS = 2500;
// "Nothing answered" may only mean the camera was off: ask again later.
const MISS_TTL_MS = 10 * 60_000;
const OFFSET_TTL_MS = 10 * 60_000;

const PTZ_NS = "http://www.onvif.org/ver20/ptz/wsdl";
const SCHEMA_NS = "http://www.onvif.org/ver10/schema";

const NO_ONVIF =
  "The camera didn't answer ONVIF requests, so TV Hub can't move it. ONVIF may need turning on in the camera's settings.";
const NO_PTZ = "This camera can't move.";
const UNREACHABLE = "Can't reach the camera. Is it on and on this network?";

const fail = (code, message) => Object.assign(new Error(message), { code });
const STATUS = { BAD_REQUEST: 400, DENIED: 403, NOT_FOUND: 404, NO_PTZ: 409 };

// A speed from the request: a number from -1 to 1 (anything else is 0).
function speed(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(Math.max(-1, Math.min(1, number)) * 100) / 100;
}

// The error to show on a phone: plain words, and never an address or login.
function plain(error) {
  if (error.code && STATUS[error.code]) return error;
  const reason = `${error.name} ${error.message} ${error.cause?.code || ""} ${error.cause?.message || ""}`;
  if (/timeout|abort|fetch failed|ECONN|EHOST|ENET|ENOTFOUND|EAI_AGAIN|socket|other side closed/i.test(reason)) {
    return fail("UNREACHABLE", UNREACHABLE);
  }
  const text = scrub(error.message || "").replace(/\s+/g, " ").slice(0, 160);
  return fail("CAMERA", text ? `The camera wouldn't do that: ${text}` : "The camera wouldn't do that.");
}

// Where a camera added by its RTSP address might answer ONVIF: the usual
// place on its web port. CAMERA_ONVIF_PORTS (e.g. "80,2020,8899") is for
// brands that use another port.
const GUESS_PORTS = (process.env.CAMERA_ONVIF_PORTS || "80")
  .split(",")
  .map((port) => Number(port))
  .filter((port) => Number.isInteger(port) && port > 0 && port < 65536)
  .slice(0, 6);

function candidates(camera) {
  if (!isRtsp(camera.url || "")) return [];
  try {
    const { hostname } = new URL(camera.url);
    return GUESS_PORTS.map(
      (port) => `http://${hostname}${port === 80 ? "" : `:${port}`}/onvif/device_service`
    );
  } catch {
    return [];
  }
}

function createPtz({ find, need, persist, changed }) {
  // id -> { offset, miss, checking, busy, next, timer, stale }
  const states = new Map();
  let closed = false; // the server is stopping: no more commands
  const stateOf = (id) => {
    let state = states.get(id);
    if (!state) {
      state = { offset: null, miss: null, checking: null, busy: false, next: null, timer: null, stale: false };
      states.set(id, state);
    }
    return state;
  };
  const freshMiss = (id) => {
    const miss = states.get(id)?.miss;
    return miss && Date.now() - miss.at < MISS_TTL_MS ? miss : null;
  };

  // true / false / null (not asked yet) for the camera list.
  const can = (camera) => {
    if (camera.ptz) return Boolean(camera.ptz.can);
    return freshMiss(camera.id) ? false : null;
  };

  const describe = (camera) => {
    const info = camera.ptz;
    const able = Boolean(info?.can);
    return {
      ptz: can(camera),
      panTilt: able && Boolean(info.panTilt),
      zoom: able && Boolean(info.zoom),
      home: able && Boolean(info.home),
      message: able ? null : info ? NO_PTZ : freshMiss(camera.id)?.message ?? null,
    };
  };

  // --- Finding out what the camera can do -----------------------------

  // The camera's ONVIF address and clock offset, or null when it has none.
  async function locate(camera) {
    if (camera.service) {
      try {
        return { service: camera.service, offset: await onvif.deviceClock(camera.service) };
      } catch (error) {
        // Some cameras want a login even to tell the time.
        if (error.code === "DENIED") return { service: camera.service, offset: 0 };
        throw error;
      }
    }
    for (const service of candidates(camera)) {
      try {
        return { service, offset: await onvif.deviceClock(service, GUESS_TIMEOUT_MS) };
      } catch (error) {
        if (error.code === "DENIED") return { service, offset: 0 };
      }
    }
    return null;
  }

  async function inspect(camera, state) {
    const found = await locate(camera);
    if (!found) return null;
    const { service, offset } = found;
    state.offset = { at: Date.now(), value: offset };
    const header = () => onvif.security(camera.username, camera.password, offset);
    const capabilities = (category) =>
      onvif.soap(
        service,
        `<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>${category}</Category></GetCapabilities>`,
        header()
      );

    let xml;
    try {
      xml = await capabilities("All");
    } catch (error) {
      if (error.code === "DENIED") throw error;
      // Cameras that won't list everything at once.
      const parts = await Promise.allSettled([capabilities("PTZ"), capabilities("Media")]);
      const denied = parts.find((part) => part.reason?.code === "DENIED");
      if (denied) throw denied.reason;
      xml = parts.map((part) => part.value || "").join("");
    }
    const none = { can: false, service, checkedAt: Date.now() };
    const address = onvif.serviceAddress(xml, "PTZ", service);
    if (!address) return none;

    const profiles = onvif
      .elements(
        await onvif.soap(
          onvif.serviceAddress(xml, "Media", service) || service,
          '<GetProfiles xmlns="http://www.onvif.org/ver10/media/wsdl"/>',
          header()
        ),
        "Profiles"
      )
      .map((profile) => ({
        token: onvif.unescape(/\btoken="([^"]+)"/.exec(profile.attributes)?.[1] || ""),
        config: onvif.elements(profile.inner, "PTZConfiguration")[0]?.inner,
      }))
      .filter((profile) => profile.token && profile.config !== undefined);
    // The profile being watched when it can move, else any that can.
    const profile = profiles.find((entry) => entry.token === camera.profileToken) || profiles[0];
    if (!profile) return none;

    const panTilt = /ContinuousPanTiltVelocitySpace/.test(profile.config);
    const zoom = /ContinuousZoomVelocitySpace/.test(profile.config);
    let home = false;
    try {
      const nodes = await onvif.soap(address, `<GetNodes xmlns="${PTZ_NS}"/>`, header());
      home = /<(?:[\w-]+:)?HomeSupported>\s*true/i.test(nodes);
    } catch {
      // Not every camera lists its nodes; it just gets no home button.
    }
    return {
      can: true,
      service,
      address,
      token: profile.token,
      // A configuration that names neither is taken to do both.
      panTilt: panTilt || !zoom,
      zoom: zoom || !panTilt,
      home,
      checkedAt: Date.now(),
    };
  }

  // What's known about the camera's movement, asking it when that isn't
  // known yet (or `force`). Resolves to camera.ptz, or { can: false } when
  // nothing answered.
  function setup(camera, force = false) {
    const state = stateOf(camera.id);
    if (state.checking) return state.checking;
    if (!force) {
      if (camera.ptz) return Promise.resolve(camera.ptz);
      if (freshMiss(camera.id)) return Promise.resolve({ can: false });
    }
    const before = can(camera);
    state.checking = (async () => {
      const info = await inspect(camera, state);
      if (state.stale || find(camera.id) !== camera) {
        throw fail("BAD_REQUEST", "The camera was changed meanwhile. Try again.");
      }
      if (info) {
        state.miss = null;
        camera.ptz = info;
        await persist();
      } else {
        state.miss = { at: Date.now(), message: NO_ONVIF };
        if (camera.ptz) {
          delete camera.ptz;
          await persist();
        }
      }
      if (can(camera) !== before) changed();
      return info || { can: false };
    })().finally(() => {
      state.checking = null;
    });
    return state.checking;
  }

  // --- Commands --------------------------------------------------------

  // One request to the camera's PTZ service, logged in.
  async function send(camera, info, body) {
    const state = stateOf(camera.id);
    const offset = async (refresh) => {
      const cached = state.offset;
      if (!refresh && cached && Date.now() - cached.at < OFFSET_TTL_MS) return cached.value;
      let value = cached?.value ?? 0;
      try {
        value = await onvif.deviceClock(info.service);
      } catch {
        // Keep what we had.
      }
      state.offset = { at: Date.now(), value };
      return value;
    };
    const attempt = async (refresh) =>
      onvif.soap(
        info.address,
        body,
        onvif.security(camera.username, camera.password, await offset(refresh))
      );
    try {
      return await attempt(false);
    } catch (error) {
      if (error.code !== "DENIED") throw error;
      // The camera's clock may have been set since we last asked.
      const old = state.offset?.value ?? 0;
      if (Math.abs((await offset(true)) - old) < 2000) throw error;
      return attempt(true);
    }
  }

  async function run(camera, command) {
    const info = await setup(camera);
    if (!info.can) throw fail("NO_PTZ", NO_PTZ);
    const token = `<ProfileToken>${onvif.escape(info.token)}</ProfileToken>`;
    if (command.kind === "home") {
      await send(camera, info, `<GotoHomePosition xmlns="${PTZ_NS}">${token}</GotoHomePosition>`);
      return { ok: true };
    }
    const pan = info.panTilt ? command.pan || 0 : 0;
    const tilt = info.panTilt ? command.tilt || 0 : 0;
    const zoom = info.zoom ? command.zoom || 0 : 0;
    if (command.kind === "move" && (pan || tilt || zoom)) {
      const velocity =
        (pan || tilt ? `<PanTilt xmlns="${SCHEMA_NS}" x="${pan}" y="${tilt}"/>` : "") +
        (zoom ? `<Zoom xmlns="${SCHEMA_NS}" x="${zoom}"/>` : "");
      await send(
        camera,
        info,
        `<ContinuousMove xmlns="${PTZ_NS}">${token}<Velocity>${velocity}</Velocity></ContinuousMove>`
      );
      return { ok: true, moving: true, pan, tilt, zoom };
    }
    await send(
      camera,
      info,
      `<Stop xmlns="${PTZ_NS}">${token}${info.panTilt ? "<PanTilt>true</PanTilt>" : ""}${
        info.zoom ? "<Zoom>true</Zoom>" : ""
      }</Stop>`
    );
    return { ok: true, moving: false, pan: 0, tilt: 0, zoom: 0 };
  }

  // Stops the camera by itself a moment after the last move request, so a
  // phone that drops off the Wi-Fi can't leave it turning.
  function arm(id, tries = STOP_RETRIES) {
    const state = stateOf(id);
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      submit(id, { kind: "stop" }).catch((error) => {
        const camera = find(id);
        if (!camera || states.get(id) !== state) return;
        console.warn(`Camera "${camera.name}": couldn't stop it moving: ${plain(error).message}`);
        if (tries > 1 && !state.next && !state.busy && !state.timer) arm(id, tries - 1);
      });
    }, AUTO_STOP_MS);
  }

  // One command at a time per camera. A command still waiting is replaced
  // by a newer one: only the latest wish matters.
  async function pump(id) {
    const state = stateOf(id);
    if (state.busy) return;
    state.busy = true;
    try {
      while (state.next) {
        const job = state.next;
        state.next = null;
        let moved = false;
        try {
          const result = await run(need(id), job.command);
          moved = Boolean(result.moving);
          job.resolve(result);
        } catch (error) {
          // It may have started moving all the same: stop it to be sure.
          moved = job.command.kind === "move" && !STATUS[error.code];
          job.reject(error);
        }
        if (moved && !state.next && !state.stale) arm(id);
      }
    } finally {
      state.busy = false;
    }
  }

  function submit(id, command) {
    if (closed) return Promise.reject(fail("BAD_REQUEST", "TV Hub is stopping."));
    const state = stateOf(id);
    clearTimeout(state.timer);
    state.timer = null;
    return new Promise((resolve, reject) => {
      state.next?.resolve({ ok: true, replaced: true });
      state.next = { command, resolve, reject };
      pump(id);
    });
  }

  // Forgets what was learned about a camera (its address or login changed,
  // or it was removed). `address` also forgets where its ONVIF service is.
  function reset(camera, { address = false } = {}) {
    const state = states.get(camera.id);
    if (state) {
      clearTimeout(state.timer);
      state.stale = true;
      state.next?.resolve({ ok: true, replaced: true });
      state.next = null;
      states.delete(camera.id);
    }
    delete camera.ptz;
    if (address) {
      delete camera.service;
      delete camera.profileToken;
    }
  }

  // Resolves once every camera that was moving has been told to stop.
  function close() {
    const stops = [];
    for (const [id, state] of states) {
      // Moving (the stop timer is set), or a move is on its way out.
      if (!state.timer && !state.busy && !state.next) continue;
      // One last try at stopping it, queued behind any command in flight.
      if (find(id)?.ptz?.can) stops.push(submit(id, { kind: "stop" }).catch(() => {}));
    }
    closed = true;
    return Promise.all(stops);
  }

  function routes(router) {
    const handle = (fn) => async (req, res) => {
      try {
        res.json(await fn(need(req.params.id), req.body || {}));
      } catch (error) {
        const shown = plain(error);
        res.status(STATUS[shown.code] || 502).json({ error: shown.message, code: shown.code || null });
      }
    };
    router.get("/:id/ptz", handle(async (camera) => {
      await setup(camera);
      return describe(camera);
    }));
    router.post("/:id/ptz/check", handle(async (camera) => {
      await setup(camera, true);
      return describe(camera);
    }));
    router.post("/:id/ptz", handle((camera, body) =>
      submit(camera.id, {
        kind: "move",
        pan: speed(body.pan),
        tilt: speed(body.tilt),
        zoom: speed(body.zoom),
      })
    ));
    router.post("/:id/ptz/stop", handle((camera) => submit(camera.id, { kind: "stop" })));
    router.post("/:id/ptz/home", handle((camera) => submit(camera.id, { kind: "home" })));
  }

  return { can, routes, reset, close };
}

module.exports = { createPtz, AUTO_STOP_MS };
