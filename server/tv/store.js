// Saved TVs (address, pairing token, custom buttons, schedules) in
// server/data/tvs.json,
// so every phone sees the same TVs and buttons and pairings survive restarts.
const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.TVHUB_DATA_DIR || path.join(__dirname, "..", "data");
const FILE = path.join(DATA_DIR, "tvs.json");

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return {
      tvs: Array.isArray(data.tvs) ? data.tvs : [],
      buttons: data.buttons && typeof data.buttons === "object" ? data.buttons : {},
      schedules: Array.isArray(data.schedules) ? data.schedules : [],
    };
  } catch (error) {
    if (error.code !== "ENOENT") console.warn(`TVs: couldn't read ${FILE}:`, error.message);
    return { tvs: [], buttons: {}, schedules: [] };
  }
}

let writing = Promise.resolve();

// Writes go one at a time, through a temp file, so a crash mid-write can't
// leave half a file behind.
function save(data) {
  const text = JSON.stringify(data, null, 2);
  const written = writing.then(async () => {
    await fs.promises.mkdir(DATA_DIR, { recursive: true });
    const temp = `${FILE}.tmp`;
    await fs.promises.writeFile(temp, text, { mode: 0o600 });
    await fs.promises.rename(temp, FILE);
  });
  // The next write waits for this one whether or not it worked.
  writing = written.catch(() => {});
  // The caller hears about a failure (a full disk, mostly), so nothing is
  // reported as saved that would be gone after a restart. The change itself
  // stays in use until then.
  return written.catch((error) => {
    console.error("TVs: couldn't save:", error.message);
    throw Object.assign(
      new Error(
        "That's in use now, but it couldn't be saved on the Pi (its disk may be full), so it will be undone at the next restart."
      ),
      { code: "SAVE_FAILED" }
    );
  });
}

module.exports = { load, save, FILE, DATA_DIR };
