// Samsung Tizen TVs (2016 and later), over the TV's network remote:
//   http://TV:8001/api/v2/                 device info and power state
//   wss://TV:8002/api/v2/channels/samsung.remote.control
//                                          keys, installed apps, launching
// The first connection makes the TV ask "Allow TV Hub?"; once allowed, the
// TV hands back a token that later connections pass to skip the prompt.
// Turning the TV on needs Wake-on-LAN, which works when the TV's "Power on
// with mobile" (or "Network standby") setting is on.
const WebSocket = require("ws");
const { http, wake, normalizeMac } = require("../net");
const { unsupportedKey } = require("../keys");

const APP_NAME = Buffer.from("TV Hub").toString("base64");
const IDLE_CLOSE_MS = 120_000;
const PAIR_TIMEOUT_MS = 30_000;
const REPLY_TIMEOUT_MS = 6_000;

const KEYMAP = {
  "power-toggle-function": "KEY_POWER",
  "power-off": "KEY_POWER",
  "input-select": "KEY_SOURCE",
  "setup-menu": "KEY_MENU",
  "root-menu": "KEY_HOME",
  exit: "KEY_RETURN",
  "contents-menu": "KEY_TOOLS",
  up: "KEY_UP",
  down: "KEY_DOWN",
  left: "KEY_LEFT",
  right: "KEY_RIGHT",
  select: "KEY_ENTER",
  "volume-up": "KEY_VOLUP",
  "volume-down": "KEY_VOLDOWN",
  mute: "KEY_MUTE",
  play: "KEY_PLAY",
  pause: "KEY_PAUSE",
  rewind: "KEY_REWIND",
  "fast-forward": "KEY_FF",
  backward: "KEY_REWIND",
  forward: "KEY_FF",
  "channel-up": "KEY_CHUP",
  "channel-down": "KEY_CHDOWN",
  info: "KEY_INFO",
  ...Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`${n}`, `KEY_${n}`])),
};

// Newer TVs stopped answering the "installed apps" request, so these well-
// known apps are checked one by one instead (the TV says whether each is
// installed). app_type 2 launches as a "deep link", 4 natively.
const KNOWN_APPS = [
  ["3201907018807", "Netflix"],
  ["11101200001", "Netflix"],
  ["3201512006785", "Prime Video"],
  ["3201504001965", "Tubi"],
  ["3201808016802", "Pluto TV"],
  ["3201708014618", "ESPN"],
  ["3201703012079", "Facebook Watch"],
  ["111299001912", "YouTube"],
  ["3201910019365", "Prime Video"],
  ["3201901017640", "Disney+"],
  ["3201606009684", "Spotify"],
  ["3201601007625", "Hulu"],
  ["3201807016597", "Apple TV"],
  ["3202301029760", "Max"],
  ["3201710015037", "Paramount+"],
  ["3202006020991", "Peacock"],
  ["3201512006963", "Plex"],
  ["3201707014489", "YouTube TV"],
  ["3201506003488", "Twitch"],
  ["3201908019041", "Apple Music"],
  ["org.tizen.browser", "Internet"],
  ["3201907018784", "Samsung TV Plus"],
];

// The TV sends names HTML-escaped (65&quot; Crystal UHD).
function decodeName(text) {
  if (typeof text !== "string") return text;
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

class SamsungTV {
  static type = "samsung";
  static label = "Samsung (Tizen)";

  constructor(tv, { save }) {
    this.tv = tv;
    this.saveAuth = save;
    this.socket = null;
    this.ready = null; // promise of an open, allowed socket
    this.idleTimer = null;
    this.waiting = []; // { event, resolve, reject, timer }
    this.appTypes = new Map();
    this.iconQueue = Promise.resolve();
  }

  get keys() {
    return [...Object.keys(KEYMAP), "power-on"];
  }

  async deviceInfo() {
    const response = await http(`http://${this.tv.host}:8001/api/v2/`, { timeout: 2500 });
    if (!response.ok) throw new Error(`TV answered ${response.status}`);
    return response.json();
  }

  async info() {
    try {
      const { device = {}, name } = await this.deviceInfo();
      const mac = normalizeMac(device.wifiMac);
      if (mac && mac !== this.tv.mac) this.saveAuth({ mac });
      return {
        online: true,
        power: device.PowerState === "standby" ? "standby" : "on",
        model: device.modelName || null,
        name: decodeName(device.name || name) || null,
        paired: this.paired,
      };
    } catch {
      return { online: false, power: "off", paired: this.paired };
    }
  }

  url(secure) {
    const token = this.tv.auth?.token;
    const base = secure
      ? `wss://${this.tv.host}:8002`
      : `ws://${this.tv.host}:8001`;
    return `${base}/api/v2/channels/samsung.remote.control?name=${APP_NAME}${
      token ? `&token=${token}` : ""
    }`;
  }

  // Opens (or reuses) the remote-control socket. Resolves once the TV has
  // allowed us, which on first use means someone pressed Allow on the TV.
  connect({ timeout = REPLY_TIMEOUT_MS } = {}) {
    this.touch();
    if (this.ready) return this.ready;
    this.ready = this.open(true, timeout).catch(async (error) => {
      // TVs from 2016-2017 only have the unencrypted port.
      if (error.code === "ECONNREFUSED") return this.open(false, timeout);
      throw error;
    });
    const attempt = this.ready;
    attempt.catch(() => {
      // (Not a newer attempt, started after a close() meanwhile.)
      if (this.ready === attempt) this.ready = null;
    });
    return attempt;
  }

  open(secure, timeout) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.url(secure), {
        rejectUnauthorized: false, // the TV's certificate is self-signed
        handshakeTimeout: 4000,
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
        const error = new Error(
          this.tv.auth?.token
            ? "The TV didn't answer."
            : "No answer on the TV. Press Allow on the TV's pop-up, then try again."
        );
        error.code = "TIMEOUT";
        finish(error);
      }, timeout);

      socket.on("message", (raw) => {
        let message;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (message.event === "ms.channel.connect") {
          const token = message.data?.token;
          if (token && token !== this.tv.auth?.token) {
            this.saveAuth({ auth: { ...this.tv.auth, token } });
          } else if (!token && !this.tv.auth?.token && !this.tv.auth?.allowed) {
            // TVs without token auth (2016-2017) just let us in; remember
            // that they did.
            this.saveAuth({ auth: { ...this.tv.auth, allowed: true } });
          }
          if (!opening.has(socket)) return;
          this.socket = socket;
          finish();
        } else if (message.event === "ms.channel.unauthorized") {
          const error = new Error(
            "The TV refused. Allow TV Hub on the TV (Settings → General → External Device Manager → Device Connection Manager → Device List)."
          );
          error.code = "DENIED";
          finish(error);
        } else if (message.event === "ms.channel.timeOut") {
          finish(Object.assign(new Error("Nobody answered the pop-up on the TV."), { code: "TIMEOUT" }));
        } else {
          this.deliver(socket, message);
        }
      });
      socket.on("error", (error) => finish(error));
      socket.on("close", () => {
        if (this.socket === socket) {
          this.socket = null;
          this.ready = null;
        }
        // Only this socket's requests; a replacement may already be open.
        for (const wait of this.waiting.filter((entry) => entry.socket === socket)) {
          this.waiting.splice(this.waiting.indexOf(wait), 1);
          clearTimeout(wait.timer);
          wait.reject(new Error("The TV closed the connection."));
        }
        finish(new Error("The TV closed the connection."));
      });
    });
  }

  touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS);
  }

  deliver(socket, message) {
    const index = this.waiting.findIndex(
      (wait) => wait.socket === socket && wait.event === message.event
    );
    if (index < 0) return;
    const [wait] = this.waiting.splice(index, 1);
    clearTimeout(wait.timer);
    wait.resolve(message.data);
  }

  async request(event, data, replyEvent) {
    const socket = await this.connect();
    const reply = replyEvent
      ? new Promise((resolve, reject) => {
          const wait = { socket, event: replyEvent, resolve, reject };
          wait.timer = setTimeout(() => {
            const index = this.waiting.indexOf(wait);
            if (index >= 0) this.waiting.splice(index, 1);
            reject(Object.assign(new Error("The TV didn't answer."), { code: "TIMEOUT" }));
          }, REPLY_TIMEOUT_MS);
          this.waiting.push(wait);
        })
      : null;
    socket.send(
      JSON.stringify({
        method: "ms.channel.emit",
        params: { event, to: "host", ...(data ? { data } : {}) },
      })
    );
    return reply;
  }

  async pair() {
    this.close(); // a fresh connection, so the TV asks
    await this.connect({ timeout: PAIR_TIMEOUT_MS });
    return { ok: true };
  }

  async key(id) {
    if (id === "power-on") {
      const state = await this.info();
      if (state.power === "standby") {
        if (this.paired) return this.sendKey("KEY_POWER");
        // Unpaired, the only way in from standby is Wake-on-LAN.
        if (this.tv.mac) return wake(this.tv.mac);
        this.requirePairing();
      }
      if (state.online) return undefined;
      return wake(this.tv.mac);
    }
    if (id === "power-off") {
      // The TV's power key is a toggle: pressed while the TV is already
      // off, it would turn it on.
      const state = await this.info();
      if (!state.online || state.power !== "on") return undefined;
    }
    if (id === "power-toggle-function") {
      const state = await this.info();
      if (!state.online) return wake(this.tv.mac);
    }
    const code = KEYMAP[id];
    if (!code) throw unsupportedKey(id);
    this.requirePairing();
    return this.sendKey(code);
  }

  async sendKey(code) {
    const socket = await this.connect();
    socket.send(
      JSON.stringify({
        method: "ms.remote.control",
        params: {
          Cmd: "Click",
          DataOfCmd: code,
          Option: "false",
          TypeOfRemote: "SendRemoteKey",
        },
      })
    );
  }

  get paired() {
    return Boolean(this.tv.auth?.token || this.tv.auth?.allowed);
  }

  requirePairing() {
    if (!this.paired) {
      throw Object.assign(new Error("Pair this TV first (Pair, then Allow on the TV)."), {
        code: "NOT_PAIRED",
      });
    }
  }

  async apps() {
    let list = [];
    // Without pairing the socket would pop the TV's prompt; the known-app
    // check needs no permission.
    if (this.paired) {
      try {
        const data = await this.request("ed.installedApp.get", null, "ed.installedApp.get");
        list = (data?.data || []).map((app) => ({
          id: String(app.appId),
          name: decodeName(app.name),
          type: app.app_type,
          iconPath: app.icon || null,
        }));
      } catch (error) {
        if (error.code === "DENIED") throw error;
      }
    }
    if (list.length === 0) list = await this.probeKnownApps();
    for (const app of list) this.appTypes.set(app.id, app);
    return list.map(({ id, name, iconPath }) => ({ id, name, icon: Boolean(iconPath) }));
  }

  async probeKnownApps() {
    const checks = await Promise.all(
      KNOWN_APPS.map(async ([id, name]) => {
        try {
          const response = await http(
            `http://${this.tv.host}:8001/api/v2/applications/${id}`,
            { timeout: 3000 }
          );
          if (!response.ok) return null;
          const app = name ? {} : await response.json().catch(() => ({}));
          // The short name; the TV's own is often "Spotify - Music and Podcasts".
          return { id, name: name || decodeName(app.name), type: 2, iconPath: null };
        } catch {
          return null;
        }
      })
    );
    const seen = new Set();
    return checks.filter((app) => {
      if (!app || seen.has(app.name)) return false;
      seen.add(app.name);
      return true;
    });
  }

  // Icons come over the socket as base64, one request at a time.
  icon(appId) {
    const app = this.appTypes.get(appId);
    if (!app?.iconPath) return Promise.resolve(null);
    const next = this.iconQueue.then(async () => {
      const data = await this.request(
        "ed.apps.icon",
        { iconPath: app.iconPath },
        "ed.apps.icon"
      );
      if (!data?.imageBase64) return null;
      return { type: "image/png", data: Buffer.from(data.imageBase64, "base64") };
    });
    this.iconQueue = next.catch(() => {});
    return next;
  }

  async launch(appId) {
    const app = this.appTypes.get(appId);
    if (!this.paired) return this.launchOverHttp(appId);
    try {
      await this.request("ed.apps.launch", {
        appId,
        action_type: app?.type === 4 ? "NATIVE_LAUNCH" : "DEEP_LINK",
      });
    } catch (error) {
      if (error.code === "DENIED") throw error;
      // The REST API launches most apps too.
      await this.launchOverHttp(appId);
    }
    return undefined;
  }

  // Fills the text box whose on-screen keyboard is open on the TV; without
  // an open keyboard the TV ignores it.
  async text(string) {
    this.requirePairing(); // connecting unpaired would pop the TV's prompt
    const socket = await this.connect();
    socket.send(
      JSON.stringify({
        method: "ms.remote.control",
        params: {
          Cmd: Buffer.from(string, "utf8").toString("base64"),
          DataOfCmd: "base64",
          TypeOfRemote: "SendInputString",
        },
      })
    );
  }

  // Opens the page in the TV's Internet app.
  async openUrl(url) {
    this.requirePairing();
    await this.request("ed.apps.launch", {
      appId: "org.tizen.browser",
      action_type: "NATIVE_LAUNCH",
      metaTag: url,
    });
  }

  async launchOverHttp(appId) {
    const response = await http(
      `http://${this.tv.host}:8001/api/v2/applications/${encodeURIComponent(appId)}`,
      { method: "POST" }
    );
    if (response.status === 404) throw new Error("That app isn't installed on this TV.");
    if (!response.ok) throw new Error(`The TV couldn't open that app (${response.status}).`);
  }

  close() {
    clearTimeout(this.idleTimer);
    this.socket?.close();
    this.socket = null;
    this.ready = null;
    // Attempts still connecting or waiting on the TV's pop-up.
    for (const socket of this.opening ?? []) socket.terminate();
    this.opening?.clear();
  }
}

// Recognises a Samsung TV at an address (used when adding one by hand).
async function probe(host) {
  try {
    const response = await http(`http://${host}:8001/api/v2/`, { timeout: 2000 });
    if (!response.ok) return null;
    const { device = {}, name } = await response.json();
    return {
      type: "samsung",
      host,
      name: decodeName(device.name || name) || "Samsung TV",
      model: device.modelName || null,
      mac: normalizeMac(device.wifiMac),
    };
  } catch {
    return null;
  }
}

module.exports = { SamsungTV, probe };
