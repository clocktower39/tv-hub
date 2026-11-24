require("dotenv").config();
const express = require("express");
const cors = require("cors");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const CecController = require("cec-controller");
const { PiCamera } = require("./piCamera");
const { createTvHub } = require("./tv");
const { createCameras } = require("./cameras");
const { createClips } = require("./clips");
const { DATA_DIR } = require("./tv/store");

const PORT = process.env.PORT || 8000;
const useCec = process.env.USE_CEC !== "false";

const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin: "*", methods: ["GET", "POST"] },
});

app.use(cors());
app.use(express.json());

// --- HDMI-CEC -------------------------------------------------------------

// Set once cec-client reports ready. Until then key presses get a 503 instead
// of the whole server waiting on the TV.
let cecDevice = null;

if (useCec) {
  const cecCtl = new CecController();
  cecCtl.on("ready", (controller) => {
    cecDevice = controller.dev0;
    console.log("HDMI-CEC ready.");
  });
  cecCtl.on("error", console.error);
} else {
  console.log("CEC disabled; key presses will be logged only.");
  cecDevice = {
    sendKey: async (key) => console.log(`[CEC disabled] ${key}`),
  };
}

async function handleKey(req, res) {
  const key = req.body?.key;
  if (typeof key !== "string" || key.length === 0) {
    return res.status(400).json({ error: "body must be { key: string }" });
  }
  if (!cecDevice) {
    return res.status(503).json({ error: "HDMI-CEC not ready" });
  }
  try {
    await cecDevice.sendKey(key);
    res.json({ key });
  } catch (error) {
    console.error(`Failed to send key ${key}`, error);
    res.status(500).json({ error: String(error?.message || error) });
  }
}

// --- Admin PIN (see admin.js) ---------------------------------------------
//
// Optional. Without a PIN requireAdmin lets everything through; with one,
// routes that change the setup need the token a phone gets for the PIN.
const { createAdmin, clientAddress } = require("./admin");
const { router: adminRouter, requireAdmin } = createAdmin();
app.use("/api/admin", adminRouter);

// --- Smart TVs (see tv/index.js) ------------------------------------------

const cecMode = () => {
  if (!useCec) return "disabled";
  return cecDevice ? "ready" : "starting";
};

const tvHub = createTvHub({
  io,
  getCec: () => cecDevice,
  cecMode,
  requireAdmin,
});
app.use("/api/tvs", tvHub.router);

// --- TURN relay credentials ----------------------------------------------
//
// When two devices can't reach each other directly (another subnet, guest
// Wi-Fi with client isolation, Firefox unable to resolve the other side's
// hidden .local address), WebRTC falls back to a TURN relay on the Pi
// (coturn, see deploy/coturn/). coturn's "use-auth-secret" mode checks
// short-lived credentials made from a shared secret, so nothing long-lived
// reaches the browser. The page builds the relay address from the host it
// was loaded from, so this works on any network without configuration.
const TURN_SECRET = process.env.TURN_SECRET || "";
const TURN_PORT = Number(process.env.TURN_PORT || 3478);
const TURN_TTL_SECONDS = 12 * 60 * 60;

app.get("/api/ice", (req, res) => {
  if (!TURN_SECRET) return res.json({ turn: null });
  const expires = Math.floor(Date.now() / 1000) + TURN_TTL_SECONDS;
  const username = `${expires}:tv-hub`;
  const credential = crypto
    .createHmac("sha1", TURN_SECRET)
    .update(username)
    .digest("base64");
  res.json({ turn: { port: TURN_PORT, username, credential, expires } });
});

// --- Raspberry Pi camera module (see piCamera.js) ------------------------

const piCamera = new PiCamera();
if (piCamera.available) {
  console.log(`Pi camera: using ${piCamera.status().tool} when watched.`);
}

app.get("/api/picam/status", (req, res) => res.json(piCamera.status()));
app.get("/api/picam/stream.mjpeg", (req, res) => piCamera.serve(req, res));

// --- Clip library (see clips/index.js) -------------------------------------

const clips = createClips({ io, requireAdmin });
app.use("/api/clips", clips.router);

// --- Network (RTSP) cameras (see cameras/index.js) -------------------------

const cameras = createCameras({ io, requireAdmin, clips });
app.use("/api/cameras", cameras.router);

// The camera is a child process; don't leave it holding the camera.
const EXIT_WAIT_MS = 1500;
let exiting = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGUSR2"]) {
  process.on(signal, () => {
    if (exiting) return;
    exiting = true;
    // Nothing new from here on: a viewer reconnecting or a phone asking a
    // camera to move during the wait below would start work again.
    httpServer.close();
    httpServer.closeAllConnections?.();
    piCamera.stopNow();
    const camerasStopped = cameras.close();
    clips.close();
    tvHub.close();
    // A camera that was moving gets a moment to be told to stop.
    const exit = () => process.exit(0);
    setTimeout(exit, EXIT_WAIT_MS);
    Promise.resolve(camerasStopped).then(exit, exit);
  });
}

// This computer's addresses on the network, for the pairing QR code a TV
// shows: a TV running on the Pi itself loads the app from "localhost",
// which is no use to a phone. Wi-Fi first (the hotspot's side).
app.get("/api/address", (req, res) => {
  const addresses = Object.entries(require("os").networkInterfaces())
    .flatMap(([name, list]) =>
      (list || [])
        // Not Docker's or a VPN's made-up networks: phones aren't on those.
        .filter(
          (entry) =>
            entry.family === "IPv4" &&
            !entry.internal &&
            !/^(br-|docker|veth|virbr|tun|tap|wg|tailscale|zt)/.test(name)
        )
        .map((entry) => ({ name, address: entry.address }))
    )
    .sort((a, b) => Number(b.name.startsWith("wl")) - Number(a.name.startsWith("wl")));
  res.json({ addresses });
});

// Lets the UI show whether key presses will reach the TV.
app.get("/api/status", (req, res) => res.json({ cec: cecMode() }));

app.post("/api/key", handleKey);
// Older clients POST to the root.
app.post("/", handleKey);

// --- WebRTC signalling ----------------------------------------------------
//
// One broadcaster (the phone) per room and any number of watchers. Whichever
// side joins first, the broadcaster is told about every watcher and creates
// one peer connection per watcher. Each channel is its own room
// ("channel-1" … "channel-4"), so several phones can broadcast at once.

const roomBroadcasters = new Map(); // roomId -> socket id
// Rooms whose broadcaster is showing its Review screen instead of the camera,
// so watchers that join mid-review know to show it as a review.
const roomsInReview = new Set();

// Shared with the client so both sides agree on the channel list.
const CHANNELS = require("../shared/channels.json");
const channelRoom = (id) => `${CHANNELS.roomPrefix}${id}`;

// Which channels have a phone broadcasting, for the channel pickers.
function channelState() {
  return CHANNELS.ids.map((id) => {
    const room = channelRoom(id);
    return {
      id,
      live: roomBroadcasters.has(room),
      review: roomsInReview.has(room),
      watchers: watchersIn(room).length,
    };
  });
}

function publishChannels() {
  io.to("channel-listeners").emit("channels:state", channelState());
}

// --- Screens (TVs) and the phones that control them ----------------------
//
// Every Watch page registers as a screen with a stable id and a name it shows
// on the TV. Phones on the Screens page list them, pair with one using the
// code shown on that TV, and send it commands (delay, channel, replay).
//
// The server only relays. The TV owns its replay buffer, checks the pairing
// code, hands out tokens and checks the token on every command, so pairings
// survive a server restart. The server's part is making sure only the TV
// that first registered a screen id can speak for it: each TV registers with
// a secret key, and a different key for a known id is refused.

const screens = new Map(); // screenId -> { socketId, name, state }

const isId = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 64;

// screenId -> key, saved to disk so a restart doesn't let another device
// claim a known TV's id before the real TV reconnects.
const SCREEN_KEYS_FILE = path.join(DATA_DIR, "screens.json");
const MAX_SCREEN_KEYS = 200;
const MAX_NEW_SCREENS_PER_SOCKET = 5;
const screenKeys = new Map(loadScreenKeys().slice(-MAX_SCREEN_KEYS));
let savingKeys = Promise.resolve();

function loadScreenKeys() {
  try {
    const data = JSON.parse(fs.readFileSync(SCREEN_KEYS_FILE, "utf8"));
    return Object.entries(data.keys || {}).filter(
      ([id, key]) => isId(id) && isId(key)
    );
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn(`Screens: couldn't read ${SCREEN_KEYS_FILE}:`, error.message);
    }
    return [];
  }
}

function saveScreenKeys() {
  const text = JSON.stringify({ keys: Object.fromEntries(screenKeys) }, null, 2);
  savingKeys = savingKeys
    .then(async () => {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
      const temp = `${SCREEN_KEYS_FILE}.tmp`;
      await fs.promises.writeFile(temp, text, { mode: 0o600 });
      await fs.promises.rename(temp, SCREEN_KEYS_FILE);
    })
    .catch((error) => console.error("Screens: couldn't save keys:", error.message));
}

// Pairing attempts per phone (by address) per screen, so guessing the
// 4-digit code takes months and one phone can't lock out the others.
const PAIR_LIMITS = [
  { windowMs: 60_000, max: 5 },
  { windowMs: 60 * 60_000, max: 15 },
];
const pairAttempts = new Map(); // `${address}|${screenId}` -> [timestamps]

function allowPairAttempt(address, screenId) {
  const now = Date.now();
  const longest = PAIR_LIMITS[PAIR_LIMITS.length - 1].windowMs;
  const id = `${address}|${screenId}`;
  const recent = (pairAttempts.get(id) || []).filter((at) => now - at < longest);
  const allowed = PAIR_LIMITS.every(
    ({ windowMs, max }) => recent.filter((at) => now - at < windowMs).length < max
  );
  if (allowed) recent.push(now);
  pairAttempts.set(id, recent);
  return allowed;
}

setInterval(() => {
  const longest = PAIR_LIMITS[PAIR_LIMITS.length - 1].windowMs;
  for (const [id, times] of pairAttempts) {
    if (!times.some((at) => Date.now() - at < longest)) pairAttempts.delete(id);
  }
}, 10 * 60_000).unref();


const toEntry = (id, screen) => ({ id, name: screen.name, state: screen.state });

function screenList() {
  return [...screens.entries()].map(([id, screen]) => toEntry(id, screen));
}

function publishScreens() {
  io.to("screen-controllers").emit("screens:list", screenList());
}

const cleanName = (name) =>
  typeof name === "string" ? name.trim().slice(0, 40) : "";

// The screen this socket registered, if it still owns it.
function ownScreen(socket) {
  const screenId = socket.data.screenId;
  const screen = screens.get(screenId);
  return screen && screen.socketId === socket.id ? { screenId, screen } : null;
}

function dropScreen(socket) {
  const own = ownScreen(socket);
  socket.data.screenId = null;
  if (!own) return;
  screens.delete(own.screenId);
  publishScreens();
}

function watchersIn(roomId) {
  const ids = io.sockets.adapter.rooms.get(roomId) || new Set();
  return [...ids].filter(
    (id) => io.sockets.sockets.get(id)?.data.role === "watcher"
  );
}

function relay(event) {
  return (socket) =>
    socket.on(event, ({ targetId, ...payload } = {}) => {
      if (!targetId) return;
      io.to(targetId).emit(event, { ...payload, fromId: socket.id });
    });
}
const relays = ["webrtc:offer", "webrtc:answer", "webrtc:ice"].map(relay);

io.on("connection", (socket) => {
  relays.forEach((attach) => attach(socket));

  socket.on("channels:subscribe", () => {
    socket.join("channel-listeners");
    socket.emit("channels:state", channelState());
  });
  socket.on("channels:unsubscribe", () => socket.leave("channel-listeners"));

  socket.on("screen:register", ({ screenId, key, name, state } = {}) => {
    if (!isId(screenId) || !isId(key)) return;
    const knownKey = screenKeys.get(screenId);
    if (knownKey && knownKey !== key) {
      socket.emit("screen:rejected", { screenId });
      return;
    }
    if (knownKey) {
      // Moved to the end: the list is kept in order of last use.
      screenKeys.delete(screenId);
      screenKeys.set(screenId, key);
    } else {
      // A real TV has one id; this stops one connection filling the list.
      socket.data.newScreenIds = (socket.data.newScreenIds || 0) + 1;
      if (socket.data.newScreenIds > MAX_NEW_SCREENS_PER_SOCKET) {
        socket.emit("screen:rejected", { screenId });
        return;
      }
      screenKeys.set(screenId, key);
      // Over the limit, the ids unused for longest go (not a TV that's on).
      for (const id of screenKeys.keys()) {
        if (screenKeys.size <= MAX_SCREEN_KEYS) break;
        if (id !== screenId && !screens.has(id)) screenKeys.delete(id);
      }
      saveScreenKeys();
    }
    if (socket.data.screenId && socket.data.screenId !== screenId) {
      dropScreen(socket);
    }
    // A reload of the same TV takes over its old registration; the old
    // socket's disconnect then leaves it alone (its socketId no longer
    // matches).
    socket.data.screenId = screenId;
    screens.set(screenId, {
      socketId: socket.id,
      name: cleanName(name) || "TV",
      state: state && typeof state === "object" ? state : {},
    });
    publishScreens();
  });

  socket.on("screen:unregister", () => dropScreen(socket));

  // Only the changed screen goes out, not the whole list.
  socket.on("screen:state", ({ name, state } = {}) => {
    const own = ownScreen(socket);
    if (!own) return;
    if (cleanName(name)) own.screen.name = cleanName(name);
    if (state && typeof state === "object") own.screen.state = state;
    io.to("screen-controllers").emit(
      "screens:update",
      toEntry(own.screenId, own.screen)
    );
  });

  socket.on("screens:subscribe", () => {
    socket.join("screen-controllers");
    socket.emit("screens:list", screenList());
  });
  socket.on("screens:unsubscribe", () => socket.leave("screen-controllers"));

  // Phone -> TV: pairing attempts and commands. The TV checks them.
  socket.on("screen:pair", ({ screenId, code } = {}) => {
    const screen = screens.get(screenId);
    if (!screen || typeof code !== "string") return;
    // Behind the app's own proxy every phone arrives from this machine; the
    // proxy passes the phone's address on.
    const phone = clientAddress({
      socket: { remoteAddress: socket.handshake.address },
      headers: socket.handshake.headers,
    });
    if (!allowPairAttempt(phone, screenId)) {
      socket.emit("screen:reply", { type: "pair", ok: false, reason: "locked", screenId });
      return;
    }
    io.to(screen.socketId).emit("screen:pair", {
      code: code.slice(0, 16),
      fromId: socket.id,
    });
  });

  socket.on("screen:command", ({ screenId, token, type, value } = {}) => {
    const screen = screens.get(screenId);
    if (!screen || typeof type !== "string") return;
    io.to(screen.socketId).emit("screen:command", {
      token,
      type,
      value,
      fromId: socket.id,
    });
  });

  // TV -> phone: the answer to a pairing attempt or a refused command.
  socket.on("screen:reply", ({ targetId, ...reply } = {}) => {
    const own = ownScreen(socket);
    if (!own || typeof targetId !== "string") return;
    io.to(targetId).emit("screen:reply", { ...reply, screenId: own.screenId });
  });

  socket.on("webrtc:join", ({ roomId, role } = {}) => {
    if (!roomId || !["broadcaster", "watcher"].includes(role)) return;
    if (socket.data.roomId) return; // one join per socket
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.role = role;

    if (role === "broadcaster") {
      const previous = roomBroadcasters.get(roomId);
      if (previous && previous !== socket.id) {
        io.to(previous).emit("webrtc:replaced");
      }
      roomBroadcasters.set(roomId, socket.id);
      if (roomsInReview.delete(roomId)) {
        socket.to(roomId).emit("webrtc:review", { active: false });
      }
      for (const watcherId of watchersIn(roomId)) {
        socket.emit("webrtc:watcher-join", { watcherId });
      }
    } else {
      const broadcasterId = roomBroadcasters.get(roomId);
      if (broadcasterId) {
        io.to(broadcasterId).emit("webrtc:watcher-join", {
          watcherId: socket.id,
        });
      }
      if (roomsInReview.has(roomId)) {
        socket.emit("webrtc:review", { active: true });
      }
    }
    publishChannels();
  });

  // The broadcaster opened or closed its Review screen.
  socket.on("webrtc:review", ({ active } = {}) => {
    const { roomId, role } = socket.data;
    if (role !== "broadcaster" || roomBroadcasters.get(roomId) !== socket.id) {
      return;
    }
    if (active) roomsInReview.add(roomId);
    else roomsInReview.delete(roomId);
    socket.to(roomId).emit("webrtc:review", { active: Boolean(active) });
    publishChannels();
  });

  socket.on("disconnect", () => {
    dropScreen(socket);
    const { roomId, role } = socket.data;
    if (!roomId) return;
    if (role === "broadcaster") {
      if (roomBroadcasters.get(roomId) === socket.id) {
        roomBroadcasters.delete(roomId);
        roomsInReview.delete(roomId);
        socket.to(roomId).emit("webrtc:broadcaster-left");
      }
    } else {
      const broadcasterId = roomBroadcasters.get(roomId);
      if (broadcasterId) {
        io.to(broadcasterId).emit("webrtc:watcher-left", {
          watcherId: socket.id,
        });
      }
    }
    publishChannels();
  });
});

// --- System status (see health.js) ----------------------------------------
//
// Everything the System status page shows, read from what's already in
// memory above.
const { createHealth } = require("./health");
app.get(
  "/api/health",
  createHealth({
    dataDir: DATA_DIR,
    cecMode,
    piCamera: () => piCamera.status(),
    channels: channelState,
    screens: screenList,
    tvs: tvHub.overview,
    cameras: cameras.overview,
    clips: clips.overview,
  })
);

httpServer.listen(PORT, () => {
  console.log(`Server is listening on port ${PORT}`);
});
