// Android TV and Google TV (Sony, TCL, Hisense, Philips, Chromecast with
// Google TV, Nvidia Shield …) over ADB on the network. The Pi needs adb
// (sudo apt install -y adb) and the TV needs Developer options → Network
// debugging (or "USB debugging" on older ones) switched on. The first
// connection makes the TV ask "Allow network debugging?"; tick "Always
// allow from this computer".
const { execFile } = require("child_process");
const { unsupportedKey } = require("../keys");
const { wake } = require("../net");

const ADB = process.env.ADB_PATH || "adb";

const KEYMAP = {
  "power-toggle-function": "KEYCODE_POWER",
  "power-on": "KEYCODE_WAKEUP",
  "power-off": "KEYCODE_SLEEP",
  "input-select": "KEYCODE_TV_INPUT",
  "setup-menu": "KEYCODE_SETTINGS",
  "root-menu": "KEYCODE_HOME",
  exit: "KEYCODE_BACK",
  "contents-menu": "KEYCODE_MENU",
  up: "KEYCODE_DPAD_UP",
  down: "KEYCODE_DPAD_DOWN",
  left: "KEYCODE_DPAD_LEFT",
  right: "KEYCODE_DPAD_RIGHT",
  select: "KEYCODE_DPAD_CENTER",
  "volume-up": "KEYCODE_VOLUME_UP",
  "volume-down": "KEYCODE_VOLUME_DOWN",
  mute: "KEYCODE_VOLUME_MUTE",
  play: "KEYCODE_MEDIA_PLAY",
  pause: "KEYCODE_MEDIA_PAUSE",
  rewind: "KEYCODE_MEDIA_REWIND",
  "fast-forward": "KEYCODE_MEDIA_FAST_FORWARD",
  backward: "KEYCODE_MEDIA_PREVIOUS",
  forward: "KEYCODE_MEDIA_NEXT",
  "channel-up": "KEYCODE_CHANNEL_UP",
  "channel-down": "KEYCODE_CHANNEL_DOWN",
  info: "KEYCODE_INFO",
  ...Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`${n}`, `KEYCODE_${n}`])),
};

// Android only reports package names; these get proper names. Anything
// else is named from its package ("com.example.cheer.tv" → "Cheer").
const KNOWN_NAMES = {
  "com.netflix.ninja": "Netflix",
  "com.google.android.youtube.tv": "YouTube",
  "com.google.android.youtube.tvunplugged": "YouTube TV",
  "com.google.android.youtube.tvkids": "YouTube Kids",
  "com.amazon.amazonvideo.livingroom": "Prime Video",
  "com.disney.disneyplus": "Disney+",
  "com.spotify.tv.android": "Spotify",
  "com.hulu.livingroomplus": "Hulu",
  "com.apple.atve.androidtv.appletv": "Apple TV",
  "com.wbd.stream": "Max",
  "com.cbs.ott": "Paramount+",
  "com.peacocktv.peacockandroid": "Peacock",
  "com.plexapp.android": "Plex",
  "tv.twitch.android.app": "Twitch",
  "org.videolan.vlc": "VLC",
  "com.google.android.tvlauncher": "Home",
  "com.android.tv.settings": "Settings",
  "com.google.android.play.games": "Play Games",
  "com.android.vending": "Play Store",
  "com.google.android.videos": "Google TV",
  "com.sony.dtv.tvx": "Sony TV",
};

// Launcher apps that aren't worth a button.
const HIDDEN = new Set([
  "com.google.android.tvlauncher",
  "com.google.android.apps.tv.launcherx",
  "com.android.tv.settings",
]);

function prettyName(pkg) {
  if (KNOWN_NAMES[pkg]) return KNOWN_NAMES[pkg];
  const skip = new Set(["com", "org", "net", "tv", "android", "app", "apps", "atv", "androidtv", "google", "ott", "player", "mobile", "leanback"]);
  const part = pkg.split(".").reverse().find((piece) => !skip.has(piece)) || pkg;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

const TEXT_KEYS = { backspace: "KEYCODE_DEL", enter: "KEYCODE_ENTER" };

// adb hands the command to the TV's shell, so anything typed by a person
// goes inside single quotes, where the shell treats every character as
// plain text. A single quote itself is closed, escaped and reopened.
const shellQuote = (text) => `'${text.replace(/'/g, "'\\''")}'`;

function adb(args, timeout = 8000) {
  return new Promise((resolve, reject) => {
    execFile(ADB, args, { timeout }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === "ENOENT") {
          reject(
            Object.assign(new Error("adb isn't installed on the Pi (sudo apt install -y adb)."), {
              code: "NO_ADB",
            })
          );
        } else reject(new Error((stderr || error.message).trim()));
      } else resolve(stdout);
    });
  });
}

class AndroidTV {
  static type = "android";
  static label = "Android / Google TV";

  constructor(tv, { save }) {
    this.tv = tv;
    this.saveAuth = save;
    this.connecting = null;
  }

  get serial() {
    return this.tv.host.includes(":") ? this.tv.host : `${this.tv.host}:5555`;
  }

  get keys() {
    return Object.keys(KEYMAP);
  }

  // "device" when connected and allowed, "unauthorized" while the TV's
  // prompt is unanswered, null when unreachable.
  async state() {
    try {
      const out = await adb(["-s", this.serial, "get-state"], 3000);
      return out.trim();
    } catch (error) {
      if (error.code === "NO_ADB") throw error;
      if (/unauthorized/.test(error.message)) return "unauthorized";
      return null;
    }
  }

  async connect() {
    let state = await this.state();
    if (state === "device") return;
    if (!state) {
      this.connecting ??= adb(["connect", this.serial], 8000).finally(() => {
        this.connecting = null;
      });
      const out = await this.connecting;
      // "failed to authenticate" means the TV is there and is showing its
      // Allow prompt, not that it can't be reached.
      const asking = /authenticat/i.test(out);
      if (!asking && /failed|unable|refused|cannot/i.test(out)) {
        throw Object.assign(
          new Error("Can't reach the TV. Turn on Developer options → Network debugging on the TV."),
          { code: "OFFLINE" }
        );
      }
      state = await this.state();
      if (asking && state !== "device") state = "unauthorized";
    }
    if (state === "unauthorized") {
      throw Object.assign(
        new Error('Allow the connection on the TV ("Always allow from this computer"), then try again.'),
        { code: "DENIED" }
      );
    }
    if (state !== "device") {
      throw Object.assign(new Error("The TV isn't answering."), { code: "OFFLINE" });
    }
  }

  shell(command) {
    return this.connect().then(() => adb(["-s", this.serial, "shell", command]));
  }

  async info() {
    try {
      const state = await this.state();
      if (state !== "device") {
        return { online: state === "unauthorized", power: state ? "on" : null, paired: false };
      }
      const [model, power] = await Promise.all([
        adb(["-s", this.serial, "shell", "getprop ro.product.model"], 3000).catch(() => ""),
        adb(["-s", this.serial, "shell", "dumpsys power | grep -m1 mWakefulness="], 3000).catch(() => ""),
      ]);
      if (!this.tv.auth?.allowed) this.saveAuth({ auth: { allowed: true } });
      return {
        online: true,
        power: /Asleep|Dozing/.test(power) ? "standby" : "on",
        model: model.trim() || null,
        paired: true,
      };
    } catch (error) {
      return { online: false, power: null, paired: false, error: error.message };
    }
  }

  async pair() {
    // adb shows the TV's prompt on connect; wait for someone to answer it.
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        await this.connect();
        this.saveAuth({ auth: { allowed: true } });
        return { ok: true };
      } catch (error) {
        if (error.code !== "DENIED" || Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }
  }

  async key(id) {
    const code = KEYMAP[id];
    if (!code) throw unsupportedKey(id);
    try {
      await this.shell(`input keyevent ${code}`);
    } catch (error) {
      if (id.startsWith("power") && this.tv.mac && error.code === "OFFLINE") {
        return wake(this.tv.mac);
      }
      throw error;
    }
    return undefined;
  }

  async apps() {
    const out = await this.shell(
      "cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER"
    );
    const packages = new Set();
    for (const line of out.split("\n")) {
      const match = /^\s*([a-zA-Z0-9_.]+)\/[^\s]+\s*$/.exec(line);
      if (match && !HIDDEN.has(match[1])) packages.add(match[1]);
    }
    return [...packages]
      .map((id) => ({ id, name: prettyName(id), icon: false }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  icon() {
    return Promise.resolve(null);
  }

  async launch(appId) {
    if (!/^[a-zA-Z0-9_.]+$/.test(appId)) throw new Error("Not an app id.");
    const out = await this.shell(
      `monkey -p ${appId} -c android.intent.category.LEANBACK_LAUNCHER 1`
    );
    if (/No activities found|aborted/i.test(out)) throw new Error("The TV couldn't open that app.");
  }

  // Sending anything connects, and connecting to a TV that hasn't allowed
  // us pops its "Allow debugging?" prompt.
  requirePairing() {
    if (!this.tv.auth?.allowed) {
      throw Object.assign(new Error("Pair this TV first (Pair, then allow on the TV)."), {
        code: "NOT_PAIRED",
      });
    }
  }

  // `input text` only knows the keys of a US keyboard, and it reads "%s"
  // as a space. So: plain ASCII only, spaces sent as %s, and a typed "%"
  // followed by "s" split over two commands so it stays "%s".
  async text(string) {
    this.requirePairing();
    if (!/^[\x20-\x7e]*$/.test(string)) {
      throw Object.assign(
        new Error("This TV can only type plain letters, numbers and symbols (no accents or emoji)."),
        { code: "UNSUPPORTED" }
      );
    }
    for (const piece of string.split(/(?<=%)(?=s)/)) {
      if (piece) await this.shell(`input text ${shellQuote(piece.replace(/ /g, "%s"))}`);
    }
  }

  get textKeys() {
    return Object.keys(TEXT_KEYS);
  }

  async textKey(name) {
    if (!TEXT_KEYS[name]) throw new Error("No such key.");
    this.requirePairing();
    await this.shell(`input keyevent ${TEXT_KEYS[name]}`);
  }

  // Opens the page in whichever app the TV uses for web links (it needs a
  // browser installed; many Android TVs come without one).
  async openUrl(url) {
    this.requirePairing();
    const out = await this.shell(
      `am start -a android.intent.action.VIEW -d ${shellQuote(url)}`
    );
    if (/^Error|unable to resolve intent/im.test(out)) {
      throw new Error("The TV has no app that opens web pages. Install a browser on it.");
    }
  }

  close() {}
}

// Port 5555 is ADB's; checking it needs adb itself, so adding an Android TV
// by address is taken on trust and checked when paired.
async function probe() {
  return null;
}

module.exports = { AndroidTV, probe, shellQuote };
