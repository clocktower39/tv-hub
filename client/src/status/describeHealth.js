// Turns the server's /api/health snapshot into rows for the System status
// page: { label, value, hint?, tone } with tone "ok" | "warn" | "bad" |
// "muted" (nothing to judge). Kept apart from the page so the wording and
// the thresholds are in one place.

const GB = 1024 ** 3;
const MB = 1024 ** 2;

export function formatBytes(bytes) {
  if (bytes >= 10 * GB) return `${Math.round(bytes / GB)} GB`;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  return `${Math.max(0, Math.round(bytes / MB))} MB`;
}

export function formatDuration(seconds) {
  if (seconds < 60) return "under a minute";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function serverRow({ server }) {
  const version = server.commit ? `${server.version} (${server.commit})` : server.version;
  return {
    label: "TV Hub server",
    value: `Up ${formatDuration(server.uptimeSeconds)}`,
    hint: `Version ${version} · Node ${server.node}`,
    tone: "ok",
  };
}

function temperatureRow({ system }) {
  const row = { label: "Temperature" };
  if (system.tempC == null) {
    return { ...row, value: "Unknown", hint: "This computer has no temperature sensor to read.", tone: "muted" };
  }
  const value = `${Math.round(system.tempC)} °C`;
  if (system.tempC >= 80) {
    return { ...row, value, hint: "Too hot: the Pi is slowing itself down. Give it air or a fan.", tone: "bad" };
  }
  if (system.tempC >= 70) {
    return { ...row, value, hint: "Getting hot. It slows down at 80 °C, so give it some air.", tone: "warn" };
  }
  return { ...row, value, tone: "ok" };
}

function powerRow({ system }) {
  const row = { label: "Power supply" };
  const throttled = system.throttled;
  if (!throttled) {
    return { ...row, value: "Unknown", hint: "Only a Raspberry Pi can report this.", tone: "muted" };
  }
  const { now, sinceBoot } = throttled;
  if (now.underVoltage) {
    return { ...row, value: "Too weak", hint: "The Pi isn't getting enough power right now. Use the official power supply and a short cable.", tone: "bad" };
  }
  if (now.throttled || now.frequencyCapped) {
    return { ...row, value: "Slowed down", hint: "The Pi is running slower right now to protect itself (heat or power).", tone: "bad" };
  }
  if (sinceBoot.underVoltage) {
    return { ...row, value: "Dipped earlier", hint: "Power dropped too low at some point since the Pi started. A better power supply or shorter cable helps.", tone: "warn" };
  }
  if (sinceBoot.throttled || sinceBoot.frequencyCapped || now.softTempLimit || sinceBoot.softTempLimit) {
    return { ...row, value: "Slowed earlier", hint: "The Pi slowed itself down at some point since it started, usually from heat.", tone: "warn" };
  }
  return { ...row, value: "Steady", tone: "ok" };
}

function loadRow({ system }) {
  const perCpu = system.load[0] / Math.max(1, system.cpus);
  const row = { label: "Processor", value: `${Math.round(perCpu * 100)}% busy` };
  if (perCpu >= 1.5) {
    return { ...row, hint: "Overloaded: video may stutter and buttons may lag.", tone: "bad" };
  }
  if (perCpu >= 0.9) return { ...row, hint: "Working hard.", tone: "warn" };
  return { ...row, tone: "ok" };
}

function memoryRow({ system }) {
  const { totalBytes, freeBytes } = system.memory;
  const share = freeBytes / Math.max(1, totalBytes);
  const row = {
    label: "Memory",
    value: `${formatBytes(freeBytes)} free`,
    hint: `of ${formatBytes(totalBytes)}`,
  };
  if (share < 0.05) return { ...row, hint: `${row.hint}. Nearly full: restart the Pi if things misbehave.`, tone: "bad" };
  if (share < 0.12) return { ...row, hint: `${row.hint}. Running low.`, tone: "warn" };
  return { ...row, tone: "ok" };
}

function diskRow({ system }) {
  const row = { label: "Storage" };
  if (!system.disk) return { ...row, value: "Unknown", tone: "muted" };
  const { totalBytes, freeBytes } = system.disk;
  const value = `${formatBytes(freeBytes)} free`;
  const hint = `of ${formatBytes(totalBytes)}`;
  if (freeBytes < 200 * MB) {
    return { ...row, value, hint: `${hint}. Almost full: saved TVs and settings may not save.`, tone: "bad" };
  }
  if (freeBytes < GB) return { ...row, value, hint: `${hint}. Getting full.`, tone: "warn" };
  return { ...row, value, hint, tone: "ok" };
}

// The clip library (see server/clips). Filling up is normal: the oldest
// clips make room for new ones.
function clipsRow({ clips }) {
  const row = { label: "Saved clips" };
  if (!clips) return { ...row, value: "Unknown", tone: "muted" };
  return {
    ...row,
    value: plural(clips.count, "clip"),
    hint: `${formatBytes(clips.usedBytes)} of ${formatBytes(clips.maxBytes)}`,
    tone: clips.count ? "ok" : "muted",
  };
}

function cecRow({ cec }) {
  const row = { label: "TV on the Pi's HDMI" };
  if (cec.mode === "ready") return { ...row, value: "Connected", tone: "ok" };
  if (cec.mode === "starting") {
    return { ...row, value: "Connecting…", hint: "If this stays, check the HDMI cable and that the TV has HDMI-CEC turned on.", tone: "warn" };
  }
  return { ...row, value: "Off", hint: "Test mode: key presses are only logged.", tone: "muted" };
}

function piCameraRow({ piCamera }) {
  const row = { label: "Pi camera" };
  if (!piCamera.available) {
    return { ...row, value: "Not set up", hint: "No camera tool (rpicam-vid) on this computer.", tone: "muted" };
  }
  if (piCamera.error) return { ...row, value: "Problem", hint: piCamera.error, tone: "bad" };
  if (piCamera.running) {
    return {
      ...row,
      value: "Streaming",
      hint: `${plural(piCamera.viewers, "screen")} watching · ${Math.round(piCamera.fps)} frames a second`,
      tone: "ok",
    };
  }
  return { ...row, value: "Ready", hint: "Starts when a screen shows it.", tone: "ok" };
}

function channelRow(channel) {
  const row = { label: `Channel ${channel.id}` };
  const watching = `${plural(channel.watchers, "screen")} watching`;
  if (!channel.live) {
    return {
      ...row,
      value: "Off air",
      hint: channel.watchers > 0 ? `${plural(channel.watchers, "screen")} waiting for a phone` : undefined,
      tone: "muted",
    };
  }
  return {
    ...row,
    value: channel.review ? "Showing a Review" : "Live",
    hint: watching,
    tone: "ok",
  };
}

function screenRow(screen) {
  const row = { label: screen.name || "TV" };
  let showing = `Channel ${screen.channel ?? "?"}`;
  if (screen.source === "picam") showing = "Pi camera";
  if (screen.source === "camera") showing = "IP camera";
  if (screen.source?.startsWith("net:")) showing = screen.sourceName || "Camera";
  if (screen.status === "idle") return { ...row, value: "Stopped", hint: showing, tone: "muted" };
  if (screen.status !== "watching") {
    return { ...row, value: "Waiting", hint: `${showing} · no picture yet`, tone: "warn" };
  }
  let detail = "live";
  if (screen.review) detail = "the phone's Review";
  else if (screen.delayActive && screen.delaySetting) detail = `${Math.round(screen.delaySetting)} s behind live`;
  else if (screen.mode === "replay") detail = "replay";
  return { ...row, value: "Showing", hint: `${showing} · ${detail}`, tone: "ok" };
}

function cameraRow(camera) {
  const row = { label: camera.name, hint: camera.host };
  if (camera.error) return { ...row, value: "Problem", hint: camera.error, tone: "bad" };
  // Set while the camera is kept recording on the Pi.
  const recorder = camera.recorder;
  if (recorder?.error) return { ...row, value: "Not recording", hint: recorder.error, tone: "warn" };
  const kept = recorder ? ` · last ${formatDuration(recorder.seconds)} kept on the Pi` : "";
  if (camera.running) {
    return {
      ...row,
      value: "Streaming",
      hint: `${camera.host} · ${plural(camera.viewers, "screen")} watching${kept}`,
      tone: "ok",
    };
  }
  if (recorder) return { ...row, value: "Recording", hint: `${camera.host}${kept}`, tone: "ok" };
  return { ...row, value: "Idle", hint: `${camera.host} · starts when a TV shows it`, tone: "muted" };
}

function tvRow(tv, now) {
  const row = { label: tv.name, hint: `${tv.typeLabel} · ${tv.host}` };
  if (!tv.paired) {
    return { ...row, value: "Not paired", hint: `${row.hint} · pair it from the Remote tab`, tone: "warn" };
  }
  if (!tv.status) {
    // Checking would mean contacting the TV; this page only reports.
    return { ...row, value: "Not checked", hint: `${row.hint} · open it on the Remote tab to check`, tone: "muted" };
  }
  const age = Math.max(0, Math.round((now - tv.status.checkedAt) / 1000));
  const checked = age < 15 ? "checked just now" : `checked ${formatDuration(age)} ago`;
  const hint = `${row.hint} · ${checked}`;
  if (!tv.status.online) return { ...row, value: "Not reachable", hint: `${hint} · off, or on another network`, tone: "warn" };
  if (tv.status.power === "standby" || tv.status.power === "off") {
    return { ...row, value: "Standby", hint, tone: "ok" };
  }
  return { ...row, value: "On", hint, tone: "ok" };
}

// Sections of rows, in the order the page shows them. An empty list gets a
// sentence (`empty`) instead of rows.
export function describeHealth(data) {
  return [
    {
      title: "Raspberry Pi",
      rows: [serverRow, temperatureRow, powerRow, loadRow, memoryRow, diskRow, clipsRow].map((row) =>
        row(data)
      ),
    },
    { title: "Connected to the Pi", rows: [cecRow(data), piCameraRow(data)] },
    { title: "Channels", rows: data.channels.map(channelRow) },
    {
      title: "Screens",
      rows: data.screens.map(screenRow),
      empty: "No TV has the Watch page open.",
    },
    {
      title: "Cameras",
      rows: (data.cameras ?? []).map(cameraRow),
      empty: "No network cameras added. Add one from the Screens tab.",
    },
    {
      title: "Smart TVs",
      rows: data.tvs.map((tv) => tvRow(tv, data.at)),
      empty: "No smart TVs added. Add one from the Remote tab.",
    },
  ];
}

// The worst tone on the page, for the pill in the header.
export function overallTone(sections) {
  const tones = sections.flatMap((section) => section.rows.map((row) => row.tone));
  if (tones.includes("bad")) return { label: "Problem found", tone: "bad" };
  if (tones.includes("warn")) return { label: "Needs a look", tone: "warn" };
  return { label: "All good", tone: "ok" };
}
