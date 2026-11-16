// Small network helpers shared by the drivers: HTTP with a timeout, Wake-on-
// LAN, and finding a device's MAC address from the Pi's ARP table.
const dgram = require("dgram");
const dns = require("dns");
const fs = require("fs");
const os = require("os");

async function http(url, { method = "GET", body, timeout = 4000, headers } = {}) {
  const response = await fetch(url, {
    method,
    body,
    headers,
    signal: AbortSignal.timeout(timeout),
  });
  return response;
}

function normalizeMac(mac) {
  const hex = String(mac || "").replace(/[^0-9a-f]/gi, "").toLowerCase();
  if (hex.length !== 12 || /^0+$/.test(hex)) return null;
  return hex.match(/../g).join(":");
}

// Sends the magic packet a few times; TVs on Wi-Fi often miss the first.
function wake(mac) {
  const hex = normalizeMac(mac)?.replace(/:/g, "");
  if (!hex) return Promise.reject(new Error("No MAC address saved for this TV"));
  const target = Buffer.from(hex, "hex");
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i += 1) target.copy(packet, 6 + i * 6);
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    socket.once("error", (error) => {
      socket.close();
      reject(error);
    });
    socket.bind(() => {
      socket.setBroadcast(true);
      let sent = 0;
      const send = () => {
        socket.send(packet, 9, "255.255.255.255", () => {
          sent += 1;
          if (sent < 3) setTimeout(send, 100);
          else {
            socket.close();
            resolve();
          }
        });
      };
      send();
    });
  });
}

// Linux keeps recently contacted devices in /proc/net/arp.
function macFromArp(ip) {
  try {
    const line = fs
      .readFileSync("/proc/net/arp", "utf8")
      .split("\n")
      .find((row) => row.split(/\s+/)[0] === ip);
    return normalizeMac(line?.split(/\s+/)[3]);
  } catch {
    return null;
  }
}

// The address of ours that `host` would see us from (the Pi may be on
// several networks). "Connecting" a UDP socket only picks a route; nothing
// is sent.
function localAddressFor(host) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    const done = (address) => {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
      resolve(address);
    };
    socket.once("error", () => done(null));
    try {
      socket.connect(9, String(host).replace(/:\d+$/, ""), () => {
        let address = null;
        try {
          address = socket.address().address;
        } catch {
          // No route.
        }
        done(address && !address.startsWith("127.") ? address : null);
      });
    } catch {
      done(null);
    }
  });
}

// True when `hostname` names this computer: localhost, or a name such as
// pi.local that resolves to one of our own addresses. A TV can't open
// either (many TVs don't look up .local names).
async function isOwnName(hostname) {
  const name = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (name === "localhost" || name === "::1" || /^127\./.test(name)) return true;
  if (/^[\d.]+$/.test(name) || name.includes(":")) return false; // an IP address
  try {
    const { address } = await dns.promises.lookup(name);
    if (address === "::1" || address.startsWith("127.")) return true;
    return Object.values(os.networkInterfaces())
      .flat()
      .some((entry) => entry.address === address);
  } catch {
    return false;
  }
}

module.exports = { http, wake, normalizeMac, macFromArp, localAddressFor, isOwnName };
