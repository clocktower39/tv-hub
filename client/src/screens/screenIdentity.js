// A TV's identity for remote control: a stable id and the name it shows on
// screen so a phone can tell which TV it is linking to. Both live in the
// TV browser's localStorage.

const ID_KEY = "screen.id";
const NAME_KEY = "screen.name";
// No 0/O or 1/I, so the code reads cleanly from across the gym.
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomCode(length) {
  const values = crypto.getRandomValues(new Uint32Array(length));
  return [...values].map((v) => CODE_LETTERS[v % CODE_LETTERS.length]).join("");
}

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Without storage the TV gets a new id after a reload; phones re-link.
  }
}

export function loadScreenIdentity() {
  let id = read(ID_KEY);
  if (!id) {
    id = randomCode(12);
    write(ID_KEY, id);
  }
  let name = read(NAME_KEY);
  if (!name) {
    name = `TV ${randomCode(3)}`;
    write(NAME_KEY, name);
  }
  return { id, name };
}

export function saveScreenName(name) {
  write(NAME_KEY, name);
}
