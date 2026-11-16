// Client side of the optional admin PIN (server/admin.js).
//
// The server protects the routes that change the setup. A phone enters the
// PIN once, gets a token, and sends it as the X-Admin-Token header:
//
//   adminFetch(url, options)   fetch() that adds the token and, when the
//                              server answers 401 { code: "ADMIN" }, asks for
//                              the PIN (AdminPinDialog) and tries once more.
//
// The token is kept in localStorage rather than sessionStorage: phones close
// tabs and home-screen apps all the time, and asking for the PIN again after
// every one of those would be worse than the risk. The token is random, only
// works on this server, and the server forgets it after 12 hours, on a
// restart, on "Lock this phone" and whenever the PIN changes.

const listeners = new Set();
let state = { prompt: null, version: 0 };
let promptHosts = 0; // mounted AdminPinDialogs
let pending = null; // { base, promise, resolve } while the dialog is open

function change(patch) {
  state = { ...state, ...patch, version: state.version + 1 };
  listeners.forEach((listener) => listener());
}

// For useSyncExternalStore. The snapshot changes when the prompt opens or
// closes and whenever a token is saved or dropped.
export function subscribeAdmin(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const adminSnapshot = () => state;

// Every server route is under /api/, so what comes before it is the server
// ("" for the server this page came from).
const baseOf = (url) => {
  const index = String(url).indexOf("/api/");
  return index < 0 ? "" : String(url).slice(0, index);
};
const storageKey = (base) => `adminToken:${base}`;

export function getAdminToken(base = "") {
  try {
    return localStorage.getItem(storageKey(base)) || null;
  } catch {
    return null;
  }
}

export function setAdminToken(base = "", token) {
  try {
    if (token) localStorage.setItem(storageKey(base), token);
    else localStorage.removeItem(storageKey(base));
  } catch {
    // Private mode: the PIN is asked for again after a reload.
  }
  change({});
}

function withToken(base, headers) {
  const result = new Headers(headers);
  const token = getAdminToken(base);
  if (token) result.set("X-Admin-Token", token);
  return result;
}

// Calls /api/admin… and resolves to the JSON body, or throws an Error with
// the server's message (written for people) and .code ("WRONG_PIN",
// "LOCKED", "BAD_PIN", …).
export async function adminApi(base, path = "", body) {
  let response;
  try {
    response = await fetch(`${base}/api/admin${path}`, {
      method: body ? "POST" : "GET",
      cache: "no-store",
      headers: withToken(base, body ? { "Content-Type": "application/json" } : undefined),
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error("Can't reach the TV Hub server."), { code: "SERVER" });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(
      new Error(data.error || `The server answered ${response.status}.`),
      { code: data.code || null, status: response.status }
    );
  }
  return data;
}

export const validPin = (pin) => /^\d{4,8}$/.test(pin);

// Trades the PIN for a token and keeps it.
export async function unlockAdmin(base, pin) {
  const { token } = await adminApi(base, "/unlock", { pin });
  setAdminToken(base, token);
}

// Sets, changes or (pin "") removes the PIN. Changing needs this phone to be
// unlocked or the current PIN.
export async function saveAdminPin(base, pin, currentPin) {
  const result = await adminApi(base, "/pin", { pin, currentPin });
  setAdminToken(base, result.token || null);
  return result;
}

export async function lockAdmin(base) {
  await adminApi(base, "/lock", {}).catch(() => {});
  setAdminToken(base, null);
}

// --- The PIN prompt ------------------------------------------------------

// AdminPinDialog calls this while it is mounted. Without one, nobody could
// answer the prompt, so adminFetch just returns the 401.
export function registerPromptHost() {
  promptHosts += 1;
  return () => {
    promptHosts -= 1;
    if (promptHosts === 0) closeAdminPrompt(false);
  };
}

// Opens the PIN dialog; resolves to true once this phone is unlocked, false
// when the user cancels. Requests that fail together share one dialog.
function requestUnlock(base) {
  if (promptHosts === 0) return Promise.resolve(false);
  if (pending) return pending.base === base ? pending.promise : Promise.resolve(false);
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  pending = { base, promise, resolve };
  change({ prompt: { base } });
  return promise;
}

export function closeAdminPrompt(unlocked) {
  if (!pending) return;
  const { resolve } = pending;
  pending = null;
  change({ prompt: null });
  resolve(Boolean(unlocked));
}

// fetch() for routes behind the server's requireAdmin. Resolves to the
// Response like fetch does; a cancelled PIN prompt gives back the 401, whose
// body ({ error, code: "ADMIN" }) says what to show. `options.body` must be
// something that can be sent twice (a string, not a stream).
export async function adminFetch(url, options = {}) {
  const base = baseOf(url);
  const send = () => {
    const token = getAdminToken(base);
    return fetch(url, { ...options, headers: withToken(base, options.headers) }).then(
      (response) => ({ response, token })
    );
  };
  const { response, token } = await send();
  if (response.status !== 401) return response;
  const body = await response.clone().json().catch(() => null);
  if (body?.code !== "ADMIN") return response;
  // The token we sent is no longer good (expired, or the server restarted).
  if (token && getAdminToken(base) === token) setAdminToken(base, null);
  // Another request may have unlocked in the meantime; else ask.
  const unlocked =
    (getAdminToken(base) && getAdminToken(base) !== token) || (await requestUnlock(base));
  if (!unlocked) return response;
  return (await send()).response;
}
