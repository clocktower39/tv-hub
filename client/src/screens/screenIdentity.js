// A TV's identity for remote control, kept in the TV browser's localStorage:
//
//   id      stable id phones link to
//   key     secret the TV registers with, so no other device can take its id
//   name    shown on the TV and in the phones' list
//   code    pairing code shown on the TV; a phone must enter it once
//   tokens  phones that entered the code (each holds one of these)

const STORAGE_KEY = "screen.identity";
const LEGACY_ID_KEY = "screen.id";
const LEGACY_NAME_KEY = "screen.name";
const MAX_TOKENS = 20;
// No 0/O or 1/I, so names read cleanly from across the gym.
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomString(length, alphabet = LETTERS) {
  const values = crypto.getRandomValues(new Uint32Array(length));
  return [...values].map((v) => alphabet[v % alphabet.length]).join("");
}

export const newPairingCode = () => randomString(4, "0123456789");

function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && typeof saved === "object") return saved;
  } catch {
    // Fall through to a fresh identity.
  }
  try {
    return {
      id: localStorage.getItem(LEGACY_ID_KEY),
      name: localStorage.getItem(LEGACY_NAME_KEY),
    };
  } catch {
    return {};
  }
}

export function saveScreenIdentity(identity) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // Without storage the TV gets a new identity after a reload; phones
    // pair again.
  }
}

export function loadScreenIdentity() {
  const saved = read();
  const identity = {
    id: typeof saved.id === "string" && saved.id ? saved.id : randomString(12),
    key: typeof saved.key === "string" && saved.key ? saved.key : randomString(24),
    name:
      typeof saved.name === "string" && saved.name
        ? saved.name
        : `TV ${randomString(3)}`,
    code: /^\d{4}$/.test(saved.code) ? saved.code : newPairingCode(),
    tokens: Array.isArray(saved.tokens)
      ? saved.tokens.filter((token) => typeof token === "string")
      : [],
  };
  saveScreenIdentity(identity);
  return identity;
}

export function addToken(identity, token) {
  return {
    ...identity,
    tokens: [...identity.tokens, token].slice(-MAX_TOKENS),
  };
}
