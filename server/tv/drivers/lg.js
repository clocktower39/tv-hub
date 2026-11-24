// LG webOS TVs, over the TV's "second screen" API: a WebSocket on port 3001
// (TLS, newer firmware) or 3000. The first connection makes the TV ask to
// allow TV Hub; the TV then gives a client key that later connections use.
// Arrow, OK and Back keys go through a second "pointer input" socket that
// the TV hands out on request. Turning the TV on needs Wake-on-LAN, with
// the TV's "Turn on via Wi-Fi" / "Mobile TV on" setting enabled.
//
// lgPairing.json is the registration manifest from the MIT-licensed lgtv2
// package (https://github.com/hobbyquaker/lgtv2, (c) Sebastian Raff); the
// TV only grants the full set of remote permissions to this signed manifest.
const https = require("https");
const WebSocket = require("ws");
const PAIRING = require("./lgPairing.json");
const { http, wake } = require("../net");
const { unsupportedKey } = require("../keys");

const IDLE_CLOSE_MS = 120_000;
const PAIR_TIMEOUT_MS = 40_000;
const REPLY_TIMEOUT_MS = 6_000;

// Keys sent through the pointer socket ("type:button").
const BUTTONS = {
  "root-menu": "HOME",
  exit: "BACK",
  "contents-menu": "MENU",
  up: "UP",
  down: "DOWN",
  left: "LEFT",
  right: "RIGHT",
  select: "ENTER",
  info: "INFO",
  "channel-up": "CHANNELUP",
  "channel-down": "CHANNELDOWN",
  ...Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`${n}`, `${n}`])),
};

// Keys that are API calls instead.
const REQUESTS = {
  "volume-up": ["ssap://audio/volumeUp"],
  "volume-down": ["ssap://audio/volumeDown"],
  play: ["ssap://media.controls/play"],
  pause: ["ssap://media.controls/pause"],
  rewind: ["ssap://media.controls/rewind"],
  "fast-forward": ["ssap://media.controls/fastForward"],
  backward: ["ssap://media.controls/rewind"],
  forward: ["ssap://media.controls/fastForward"],
  "power-off": ["ssap://system/turnOff"],
  "setup-menu": ["ssap://system.launcher/launch", { id: "com.palm.app.settings" }],
};

const TEXT_KEYS = {
  backspace: ["ssap://com.webos.service.ime/deleteCharacters", { count: 1 }],
  enter: ["ssap://com.webos.service.ime/sendEnterKey"],
};

const insecure = new https.Agent({ rejectUnauthorized: false });

class LgTV {
  static type = "lg";
  static label = "LG (webOS)";

  constructor(tv, { save }) {
    this.tv = tv;
    this.saveAuth = save;
    this.socket = null;
    this.ready = null;
    this.pointer = null;
    this.nextId = 1;
    this.pending = new Map(); // id -> { resolve, reject, timer }
    this.idleTimer = null;
  }

  get keys() {
    return [
      ...Object.keys(BUTTONS),
      ...Object.keys(REQUESTS),
      "mute",
      "power-on",
      "power-toggle-function",
    ];
  }

  async info() {
    // Connecting registers, which pops the "allow" prompt; only do that when
    // asked to pair.
    if (!this.tv.auth?.clientKey) {
      const reachable = await probe(this.tv.host);
      return { online: Boolean(reachable), power: reachable ? "on" : "off", paired: false };
    }
    try {
      await this.connect();
      const info = await this.request("ssap://system/getSystemInfo").catch(() => ({}));
      return {
        online: true,
        power: "on",
        model: info.modelName || null,
        name: null,
        paired: true,
      };
    } catch (error) {
      return {
        online: error.code !== "OFFLINE",
        power: error.code === "OFFLINE" ? "off" : "on",
        paired: Boolean(this.tv.auth?.clientKey),
      };
    }
  }

  connect({ timeout = REPLY_TIMEOUT_MS, pairing = false } = {}) {
    if (!this.tv.auth?.clientKey && !pairing) {
      return Promise.reject(
        Object.assign(new Error("Pair this TV first."), { code: "NOT_PAIRED" })
      );
    }
    this.touch();
    if (this.ready) return this.ready;
    this.ready = this.open(`wss://${this.tv.host}:3001`, timeout)
      .catch((error) => {
        if (error.code === "OFFLINE") return this.open(`ws://${this.tv.host}:3000`, timeout);
        throw error;
      })
      .catch((error) => {
        if (error.code !== "OFFLINE") throw error;
        throw Object.assign(new Error("Can't reach the TV. Is it on and on this network?"), {
          code: "OFFLINE",
        });
      });
    const attempt = this.ready;
    attempt.catch(() => {
      // (Not a newer attempt, started after a close() meanwhile.)
      if (this.ready === attempt) this.ready = null;
    });
    return attempt;
  }

  open(url, timeout) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, {
        rejectUnauthorized: false,
        handshakeTimeout: 3000,
      });
      // close() ends attempts still in flight, and one that it has ended
      // must not become the driver's socket.
      const opening = (this.opening ??= new Set());
      opening.add(socket);
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        opening.delete(socket);
        clearTimeout(timer);
        if (error) {
          socket.terminate();
          reject(error);
        } else resolve(socket);
      };
      const timer = setTimeout(() => {
        finish(
          Object.assign(
            new Error(
              this.tv.auth?.clientKey
                ? "The TV didn't answer."
                : "No answer on the TV. Accept the pop-up on the TV, then try again."
            ),
            { code: "TIMEOUT" }
          )
        );
      }, timeout);

      socket.on("open", () => {
        const payload = { ...PAIRING };
        if (this.tv.auth?.clientKey) payload["client-key"] = this.tv.auth.clientKey;
        socket.send(JSON.stringify({ type: "register", id: "register_0", payload }));
      });
      socket.on("message", (raw) => {
        let message;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (message.id === "register_0") {
          if (message.type === "registered") {
            const clientKey = message.payload?.["client-key"];
            if (clientKey && clientKey !== this.tv.auth?.clientKey) {
              this.saveAuth({ auth: { ...this.tv.auth, clientKey } });
            }
            if (!opening.has(socket)) return;
            this.socket = socket;
            finish();
          } else if (message.type === "error") {
            finish(
              Object.assign(new Error("The TV refused. Try pairing again and accept on the TV."), {
                code: "DENIED",
              })
            );
          }
          return;
        }
        const wait = this.pending.get(message.id);
        if (!wait || wait.socket !== socket) return;
        this.pending.delete(message.id);
        clearTimeout(wait.timer);
        if (message.type === "error" || message.payload?.returnValue === false) {
          wait.reject(new Error(message.error || message.payload?.errorText || "The TV said no."));
        } else wait.resolve(message.payload || {});
      });
      socket.on("error", (error) => {
        if (["ECONNREFUSED", "EHOSTUNREACH", "ETIMEDOUT", "ENETUNREACH"].includes(error.code) ||
            /timed out/i.test(error.message)) {
          error.code = "OFFLINE";
        }
        finish(error);
      });
      socket.on("close", () => {
        if (this.socket === socket) {
          this.socket = null;
          this.ready = null;
          this.pointer?.close();
          this.pointer = null;
        }
        // Only this socket's requests; a replacement may already be open.
        for (const [id, wait] of this.pending) {
          if (wait.socket !== socket) continue;
          clearTimeout(wait.timer);
          wait.reject(new Error("The TV closed the connection."));
          this.pending.delete(id);
        }
        finish(Object.assign(new Error("The TV closed the connection."), { code: "OFFLINE" }));
      });
    });
  }

  touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS);
  }

  async request(uri, payload) {
    const socket = await this.connect();
    const id = `r${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("The TV didn't answer."));
      }, REPLY_TIMEOUT_MS);
      this.pending.set(id, { socket, resolve, reject, timer });
      socket.send(JSON.stringify({ type: "request", id, uri, ...(payload ? { payload } : {}) }));
    });
  }

  async pointerSocket() {
    if (this.pointer?.readyState === WebSocket.OPEN) return this.pointer;
    const { socketPath } = await this.request(
      "ssap://com.webos.service.networkinput/getPointerInputSocket"
    );
    return new Promise((resolve, reject) => {
      const pointer = new WebSocket(socketPath, { rejectUnauthorized: false });
      pointer.once("open", () => {
        this.pointer = pointer;
        resolve(pointer);
      });
      pointer.once("error", reject);
      pointer.on("close", () => {
        if (this.pointer === pointer) this.pointer = null;
      });
    });
  }

  async pair() {
    this.close(); // a fresh registration, so the TV shows its prompt
    await this.connect({ timeout: PAIR_TIMEOUT_MS, pairing: true });
    return { ok: true };
  }

  async key(id) {
    if (id === "power-on" || id === "power-toggle-function") {
      let online = true;
      try {
        await this.connect();
      } catch (error) {
        if (error.code !== "OFFLINE") throw error;
        online = false;
      }
      if (!online) return wake(this.tv.mac);
      if (id === "power-on") return undefined;
      await this.request("ssap://system/turnOff");
      return undefined;
    }
    if (id === "mute") {
      const status = await this.request("ssap://audio/getStatus").catch(() => ({}));
      await this.request("ssap://audio/setMute", { mute: !status.mute });
      return undefined;
    }
    if (REQUESTS[id]) {
      await this.request(...REQUESTS[id]);
      return undefined;
    }
    const button = BUTTONS[id];
    if (!button) throw unsupportedKey(id);
    const pointer = await this.pointerSocket();
    pointer.send(`type:button\nname:${button}\n\n`);
    return undefined;
  }

  async apps() {
    const { launchPoints = [] } = await this.request(
      "ssap://com.webos.applicationManager/listLaunchPoints"
    );
    this.icons = new Map(
      launchPoints.map((app) => [app.id, app.largeIcon || app.icon || null])
    );
    return launchPoints.map((app) => ({
      id: app.id,
      name: app.title,
      icon: Boolean(app.largeIcon || app.icon),
    }));
  }

  async icon(appId) {
    if (!this.icons) await this.apps();
    const url = this.icons.get(appId);
    if (!url) return null;
    if (url.startsWith("https:")) {
      return new Promise((resolve) => {
        https
          .get(url, { agent: insecure, timeout: 4000 }, (response) => {
            const chunks = [];
            response.on("data", (chunk) => chunks.push(chunk));
            response.on("end", () =>
              resolve(
                response.statusCode === 200
                  ? { type: response.headers["content-type"] || "image/png", data: Buffer.concat(chunks) }
                  : null
              )
            );
          })
          .on("error", () => resolve(null));
      });
    }
    const response = await http(url);
    if (!response.ok) return null;
    return {
      type: response.headers.get("content-type") || "image/png",
      data: Buffer.from(await response.arrayBuffer()),
    };
  }

  async launch(appId) {
    await this.request("ssap://system.launcher/launch", { id: appId });
  }

  // Goes into whichever text box has the TV's keyboard open. (request()
  // refuses with NOT_PAIRED before connecting, so this never pops the
  // TV's pairing prompt.)
  async text(string) {
    await this.request("ssap://com.webos.service.ime/insertText", { text: string, replace: 0 });
  }

  get textKeys() {
    return Object.keys(TEXT_KEYS);
  }

  async textKey(name) {
    if (!TEXT_KEYS[name]) throw new Error("No such key.");
    await this.request(...TEXT_KEYS[name]);
  }

  // Opens the page in the TV's web browser.
  async openUrl(url) {
    await this.request("ssap://system.launcher/open", { target: url });
  }

  close() {
    clearTimeout(this.idleTimer);
    this.pointer?.close();
    this.socket?.close();
    this.pointer = null;
    this.socket = null;
    this.ready = null;
    // Attempts still connecting or waiting on the TV's pop-up.
    for (const socket of this.opening ?? []) socket.terminate();
    this.opening?.clear();
  }
}

// An LG TV answers on 3000/3001; that's enough to offer it.
async function probe(host) {
  const open = (url) =>
    new Promise((resolve) => {
      const socket = new WebSocket(url, { rejectUnauthorized: false, handshakeTimeout: 2000 });
      socket.once("open", () => {
        socket.terminate();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
  if ((await open(`wss://${host}:3001`)) || (await open(`ws://${host}:3000`))) {
    return { type: "lg", host, name: "LG TV", model: null, mac: null };
  }
  return null;
}

module.exports = { LgTV, probe };
