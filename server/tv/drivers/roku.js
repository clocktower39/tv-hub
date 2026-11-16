// Roku TVs and sticks, over Roku's External Control Protocol (plain HTTP on
// port 8060). No pairing; the Roku must allow it under Settings → System →
// Advanced system settings → Control by mobile apps → "Enabled" (or
// "Permissive" on newer firmware, which is needed for launching apps).
const { http, wake } = require("../net");
const { unsupportedKey } = require("../keys");

const KEYMAP = {
  "power-toggle-function": "Power",
  "power-on": "PowerOn",
  "power-off": "PowerOff",
  "root-menu": "Home",
  exit: "Back",
  "contents-menu": "Info", // the * options key
  "setup-menu": "Info",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  select: "Select",
  "volume-up": "VolumeUp",
  "volume-down": "VolumeDown",
  mute: "VolumeMute",
  play: "Play", // Roku has one play/pause key
  pause: "Play",
  rewind: "Rev",
  "fast-forward": "Fwd",
  backward: "InstantReplay",
  forward: "Fwd",
  "channel-up": "ChannelUp",
  "channel-down": "ChannelDown",
  "input-select": "InputHDMI1",
  ...Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`${n}`, `Lit_${n}`])),
};

const TEXT_KEYS = { backspace: "Backspace", enter: "Enter" };

const tag = (xml, name) =>
  new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim() || null;

const decode = (text) =>
  text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'");

class RokuTV {
  static type = "roku";
  static label = "Roku";

  constructor(tv, { save }) {
    this.tv = tv;
    this.saveAuth = save;
  }

  // ECP's port is 8060 unless the saved address names another.
  get base() {
    return `http://${this.tv.host.includes(":") ? this.tv.host : `${this.tv.host}:8060`}`;
  }

  get keys() {
    return Object.keys(KEYMAP);
  }

  async info() {
    try {
      const response = await http(`${this.base}/query/device-info`, { timeout: 2500 });
      const xml = await response.text();
      const mac = tag(xml, "wifi-mac") || tag(xml, "ethernet-mac");
      if (mac && !this.tv.mac) this.saveAuth({ mac });
      const mode = tag(xml, "power-mode");
      return {
        online: true,
        power: mode && mode !== "PowerOn" ? "standby" : "on",
        model: tag(xml, "model-name"),
        name: tag(xml, "user-device-name") || tag(xml, "friendly-device-name"),
        paired: true,
      };
    } catch {
      return { online: false, power: "off", paired: true };
    }
  }

  async pair() {
    const state = await this.info();
    if (!state.online) throw new Error("Can't reach the Roku.");
    return { ok: true };
  }

  async post(path) {
    const response = await http(`${this.base}${path}`, { method: "POST" });
    if (response.status === 403) {
      throw Object.assign(
        new Error(
          "The Roku blocked it. Set Settings → System → Advanced system settings → Control by mobile apps to Permissive."
        ),
        { code: "DENIED", answered: true }
      );
    }
    if (!response.ok) {
      throw Object.assign(new Error(`The Roku answered ${response.status}.`), { answered: true });
    }
  }

  async key(id) {
    const code = KEYMAP[id];
    if (!code) throw unsupportedKey(id);
    try {
      await this.post(`/keypress/${code}`);
    } catch (error) {
      // A Roku TV in deep standby isn't listening; try waking it. Not for
      // power-off, and not when the Roku answered (it's awake and said no).
      if (id !== "power-off" && id.startsWith("power") && !error.answered && this.tv.mac) {
        return wake(this.tv.mac);
      }
      throw error;
    }
    return undefined;
  }

  async apps() {
    const response = await http(`${this.base}/query/apps`);
    const xml = await response.text();
    return [...xml.matchAll(/<app id="([^"]+)"[^>]*>([^<]*)<\/app>/g)].map(
      ([, id, name]) => ({ id, name: decode(name.trim()), icon: true })
    );
  }

  async icon(appId) {
    const response = await http(`${this.base}/query/icon/${encodeURIComponent(appId)}`);
    if (!response.ok) return null;
    return {
      type: response.headers.get("content-type") || "image/png",
      data: Buffer.from(await response.arrayBuffer()),
    };
  }

  launch(appId) {
    return this.post(`/launch/${encodeURIComponent(appId)}`);
  }

  // Roku types one character per key press, in order.
  async text(string) {
    for (const char of string) {
      await this.post(`/keypress/Lit_${encodeURIComponent(char)}`);
    }
  }

  get textKeys() {
    return Object.keys(TEXT_KEYS);
  }

  textKey(name) {
    if (!TEXT_KEYS[name]) throw new Error("No such key.");
    return this.post(`/keypress/${TEXT_KEYS[name]}`);
  }

  // No openUrl: a Roku has no web browser.

  close() {}
}

async function probe(host) {
  try {
    const address = host.includes(":") ? host : `${host}:8060`;
    const response = await http(`http://${address}/query/device-info`, { timeout: 2000 });
    if (!response.ok) return null;
    const xml = await response.text();
    return {
      type: "roku",
      host,
      name: tag(xml, "user-device-name") || tag(xml, "friendly-device-name") || "Roku",
      model: tag(xml, "model-name"),
      mac: null,
    };
  } catch {
    return null;
  }
}

module.exports = { RokuTV, probe };
