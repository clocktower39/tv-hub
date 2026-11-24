// Saved network cameras in server/data/cameras.json. The file holds camera
// logins, so it is written owner-only and never sent to browsers as is.
const fs = require("fs");
const path = require("path");
const { DATA_DIR } = require("../tv/store");

const FILE = path.join(DATA_DIR, "cameras.json");

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return { cameras: Array.isArray(data.cameras) ? data.cameras : [] };
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn(`Cameras: couldn't read ${FILE}:`, error.message);
    }
    return { cameras: [] };
  }
}

let writing = Promise.resolve();

// One write at a time, through a temp file, so a crash can't leave half a
// file behind.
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
    console.error("Cameras: couldn't save:", error.message);
    throw Object.assign(
      new Error(
        "That's in use now, but it couldn't be saved on the Pi (its disk may be full), so it will be undone at the next restart."
      ),
      { code: "SAVE_FAILED" }
    );
  });
}

module.exports = { load, save, FILE };
