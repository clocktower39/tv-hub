// Finding cameras and their stream addresses with ONVIF, which most IP
// cameras speak (sometimes after turning it on in the camera's settings).
//
// discover() sends the WS-Discovery "who's a camera?" question to the
// network and lists who answers. streamAddresses() then logs in to one
// camera and asks for its RTSP addresses: the first profile is the full
// quality stream, the second (when there is one) a small one.
const crypto = require("crypto");
const dgram = require("dgram");
const { http } = require("../tv/net");

const MULTICAST = "239.255.255.250";
const WS_DISCOVERY_PORT = 3702;

const unescape = (text) =>
  text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");

const escape = (text) =>
  String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

// The text of the first <prefix:name> element, whatever its prefix.
function tag(xml, name) {
  const match = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`).exec(xml);
  return match ? unescape(match[1].trim()) : null;
}

function discover(timeout = 2500) {
  const probe = `<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
<e:Header><w:MessageID>uuid:${crypto.randomUUID()}</w:MessageID><w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>
<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>`;
  return new Promise((resolve) => {
    const found = new Map(); // host -> camera
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const finish = () => {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
      resolve([...found.values()]);
    };
    socket.on("error", finish);
    socket.on("message", (message, remote) => {
      const xml = message.toString();
      const addresses = (tag(xml, "XAddrs") || "").split(/\s+/).filter(Boolean);
      // Prefer the address on the network the answer came from.
      const service =
        addresses.find((address) => address.includes(remote.address)) || addresses[0];
      if (!service || found.has(remote.address)) return;
      const scopes = (tag(xml, "Scopes") || "").split(/\s+/);
      const scope = (kind) => {
        const entry = scopes.find((value) => value.includes(`/${kind}/`));
        if (!entry) return null;
        const text = entry.split(`/${kind}/`)[1] || "";
        try {
          return decodeURIComponent(text);
        } catch {
          return text; // badly encoded: shown as sent
        }
      };
      found.set(remote.address, {
        host: remote.address,
        service,
        name: scope("name") || "Camera",
        model: scope("hardware"),
      });
    });
    socket.bind(() => {
      const data = Buffer.from(probe);
      // Twice: UDP sometimes drops one.
      socket.send(data, WS_DISCOVERY_PORT, MULTICAST);
      setTimeout(() => {
        try {
          socket.send(data, WS_DISCOVERY_PORT, MULTICAST);
        } catch {
          // Closed already.
        }
      }, 400);
    });
    setTimeout(finish, timeout);
  });
}

// The login header ONVIF wants: a one-time value and the time, hashed with
// the password. `offsetMs` is how far the camera's clock is from ours, since
// cameras refuse logins that look like they're from another time.
function security(username, password, offsetMs) {
  if (!username) return "";
  const nonce = crypto.randomBytes(16);
  const created = new Date(Date.now() + offsetMs).toISOString();
  const digest = crypto
    .createHash("sha1")
    .update(Buffer.concat([nonce, Buffer.from(created), Buffer.from(password || "")]))
    .digest("base64");
  return `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"><UsernameToken><Username>${escape(username)}</Username><Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password><Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString("base64")}</Nonce><Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created></UsernameToken></Security></s:Header>`;
}

async function soap(url, body, header = "", timeout = 5000) {
  const response = await http(url, {
    method: "POST",
    timeout,
    headers: { "Content-Type": "application/soap+xml; charset=utf-8" },
    body: `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">${header}<s:Body xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">${body}</s:Body></s:Envelope>`,
  });
  const xml = await response.text();
  if (response.status === 401 || /NotAuthorized|Unauthorized|FailedAuthentication/i.test(xml)) {
    throw Object.assign(new Error("The camera refused the user name or password."), {
      code: "DENIED",
    });
  }
  if (!response.ok) {
    throw new Error(tag(xml, "Text") || `The camera answered ${response.status}.`);
  }
  return xml;
}

// Asks the camera the time, which needs no login. Resolves to how far its
// clock is from this computer's (0 if the answer has no time in it), and
// throws when nothing that speaks ONVIF answers.
async function deviceClock(service, timeout) {
  const xml = await soap(
    service,
    '<GetSystemDateAndTime xmlns="http://www.onvif.org/ver10/device/wsdl"/>',
    "",
    timeout
  );
  if (!/GetSystemDateAndTimeResponse/.test(xml)) {
    throw new Error("That isn't an ONVIF camera.");
  }
  const utc = /<(?:[\w-]+:)?UTCDateTime>([\s\S]*?)<\/(?:[\w-]+:)?UTCDateTime>/.exec(xml)?.[1];
  if (!utc) return 0;
  const number = (name) => Number(tag(utc, name));
  const cameraTime = Date.UTC(
    number("Year"), number("Month") - 1, number("Day"),
    number("Hour"), number("Minute"), number("Second")
  );
  return Number.isFinite(cameraTime) ? cameraTime - Date.now() : 0;
}

// How far the camera's clock is from this computer's (0 if it won't say).
async function clockOffset(service) {
  try {
    return await deviceClock(service);
  } catch {
    return 0;
  }
}

// Every <prefix:name ...>...</prefix:name> element, each as
// { attributes, inner }.
function elements(xml, name) {
  const pattern = new RegExp(`<((?:[\\w-]+:)?)${name}\\b([^>]*)>([\\s\\S]*?)</\\1${name}>`, "g");
  return [...xml.matchAll(pattern)].map((match) => ({ attributes: match[2], inner: match[3] }));
}

// The address of one of the camera's services ("Media", "PTZ") from a
// GetCapabilities answer, on the host we already know the camera by (some
// cameras report an address from another network card). Null if not listed.
function serviceAddress(capabilities, name, service) {
  const section = elements(capabilities, name)[0]?.inner;
  const address = section && tag(section, "XAddr");
  if (!address) return null;
  try {
    const reported = new URL(address);
    reported.hostname = new URL(service).hostname;
    return reported.toString();
  } catch {
    return null;
  }
}

// Resolves to { url, subUrl, profileToken }: RTSP addresses without the
// login in them, and the camera's name for its main stream's profile.
async function streamAddresses(service, username, password) {
  const offset = await clockOffset(service);
  const header = () => security(username, password, offset);

  let media = service;
  try {
    const capabilities = await soap(
      service,
      '<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>Media</Category></GetCapabilities>',
      header()
    );
    const section = /<(?:[\w-]+:)?Media>([\s\S]*?)<\/(?:[\w-]+:)?Media>/.exec(capabilities)?.[1];
    media = (section && tag(section, "XAddr")) || service;
    // Some cameras report an address from another network card; keep ours.
    const reported = new URL(media);
    const known = new URL(service);
    reported.hostname = known.hostname;
    media = reported.toString();
  } catch (error) {
    if (error.code === "DENIED") throw error;
  }

  const profilesXml = await soap(
    media,
    '<GetProfiles xmlns="http://www.onvif.org/ver10/media/wsdl"/>',
    header()
  );
  const tokens = [...profilesXml.matchAll(/<(?:[\w-]+:)?Profiles\b[^>]*\btoken="([^"]+)"/g)].map(
    (match) => unescape(match[1])
  );
  if (tokens.length === 0) throw new Error("The camera didn't list any video streams.");

  const address = async (token) => {
    const xml = await soap(
      media,
      `<GetStreamUri xmlns="http://www.onvif.org/ver10/media/wsdl"><StreamSetup><Stream xmlns="http://www.onvif.org/ver10/schema">RTP-Unicast</Stream><Transport xmlns="http://www.onvif.org/ver10/schema"><Protocol>RTSP</Protocol></Transport></StreamSetup><ProfileToken>${escape(token)}</ProfileToken></GetStreamUri>`,
      header()
    );
    return tag(xml, "Uri");
  };
  const url = await address(tokens[0]);
  if (!url) throw new Error("The camera didn't give a stream address.");
  const subUrl = tokens[1] ? await address(tokens[1]).catch(() => null) : null;
  return { url, subUrl: subUrl && subUrl !== url ? subUrl : null, profileToken: tokens[0] };
}

module.exports = {
  discover,
  streamAddresses,
  // For ptz.js.
  soap,
  security,
  deviceClock,
  elements,
  serviceAddress,
  tag,
  escape,
  unescape,
};
