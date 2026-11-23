// Finds TVs on the network with SSDP (the "who's there?" broadcast phones
// use for casting). Roku, Samsung and LG answer with their own service
// types; Android / Google TVs answer the DIAL (cast) search, and their
// description says who made them.
const dgram = require("dgram");
const { http, macFromArp } = require("./net");
const samsung = require("./drivers/samsung");
const roku = require("./drivers/roku");

const SEARCHES = {
  "roku:ecp": "roku",
  "urn:samsung.com:device:RemoteControlReceiver:1": "samsung",
  "urn:lge-com:service:webos-second-screen:1": "lg",
  "urn:dial-multiscreen-org:service:dial:1": "dial",
};

const tag = (xml, name) =>
  new RegExp(`<${name}>([^<]*)</${name}>`, "i").exec(xml)?.[1]?.trim() || null;

function ssdp(timeoutMs) {
  return new Promise((resolve) => {
    const found = new Map(); // host -> { kinds:Set, location, server }
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const finish = () => {
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(found);
    };
    socket.on("error", finish);
    socket.on("message", (message, remote) => {
      const text = message.toString();
      const headers = {};
      for (const line of text.split("\r\n")) {
        const colon = line.indexOf(":");
        if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
      }
      const kind = SEARCHES[headers.st];
      if (!kind) return;
      const entry = found.get(remote.address) || { kinds: new Set(), locations: {}, server: "" };
      entry.kinds.add(kind);
      entry.locations[kind] = headers.location;
      entry.server ||= headers.server || "";
      found.set(remote.address, entry);
    });
    socket.bind(() => {
      for (const st of Object.keys(SEARCHES)) {
        const search = Buffer.from(
          "M-SEARCH * HTTP/1.1\r\n" +
            "HOST: 239.255.255.250:1900\r\n" +
            'MAN: "ssdp:discover"\r\n' +
            "MX: 2\r\n" +
            `ST: ${st}\r\n\r\n`
        );
        // Twice: UDP on Wi-Fi drops packets.
        // (A send on a socket that an error has already closed throws.)
        const send = () => {
          try {
            socket.send(search, 1900, "239.255.255.250", () => {});
          } catch {
            // The scan has already ended.
          }
        };
        send();
        setTimeout(send, 300);
      }
    });
    setTimeout(finish, timeoutMs);
  });
}

async function describe(location) {
  try {
    const response = await http(location, { timeout: 2500 });
    const xml = await response.text();
    return {
      name: tag(xml, "friendlyName"),
      manufacturer: tag(xml, "manufacturer") || "",
      model: tag(xml, "modelName"),
    };
  } catch {
    return { name: null, manufacturer: "", model: null };
  }
}

async function identify(host, entry) {
  if (entry.kinds.has("roku")) return roku.probe(host);
  if (entry.kinds.has("samsung")) {
    return (await samsung.probe(host)) || { type: "samsung", host, name: "Samsung TV", model: null, mac: null };
  }
  const location = entry.locations.lg || entry.locations.dial;
  const about = location ? await describe(location) : { manufacturer: "" };
  const maker = `${about.manufacturer} ${entry.server}`;
  if (entry.kinds.has("lg") || /\bLG\b|webos/i.test(maker)) {
    return { type: "lg", host, name: about.name || "LG TV", model: about.model, mac: null };
  }
  if (/samsung/i.test(maker)) return samsung.probe(host);
  if (/roku/i.test(maker)) return roku.probe(host);
  // Everything else that casts is most likely Android / Google TV. Cast-
  // only devices without ADB (a plain Chromecast) can't be controlled, but
  // pairing says so.
  if (entry.kinds.has("dial")) {
    return {
      type: "android",
      host,
      name: about.name || "Android TV",
      model: [about.manufacturer, about.model].filter(Boolean).join(" ") || null,
      mac: null,
    };
  }
  return null;
}

async function discover({ timeoutMs = 3500 } = {}) {
  const found = await ssdp(timeoutMs);
  const devices = await Promise.all(
    [...found].map(([host, entry]) => identify(host, entry).catch(() => null))
  );
  return devices
    .filter(Boolean)
    .map((device) => ({ ...device, mac: device.mac || macFromArp(device.host) }));
}

module.exports = { discover };
