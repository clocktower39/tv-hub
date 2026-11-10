// The remote's key names. They are the HDMI-CEC key names the remote page
// has always sent, so the same buttons work over CEC and over a smart TV's
// network remote; each driver maps them to its own codes. A key a driver
// doesn't map is reported as unsupported for that TV.
const KEYS = [
  { id: "power-toggle-function", label: "Power" },
  { id: "power-on", label: "Power on" },
  { id: "power-off", label: "Power off" },
  { id: "input-select", label: "Input / source" },
  { id: "setup-menu", label: "TV settings" },
  { id: "root-menu", label: "Home" },
  { id: "exit", label: "Back" },
  { id: "contents-menu", label: "Menu / options" },
  { id: "up", label: "Up" },
  { id: "down", label: "Down" },
  { id: "left", label: "Left" },
  { id: "right", label: "Right" },
  { id: "select", label: "OK" },
  { id: "volume-up", label: "Volume up" },
  { id: "volume-down", label: "Volume down" },
  { id: "mute", label: "Mute" },
  { id: "play", label: "Play" },
  { id: "pause", label: "Pause" },
  { id: "rewind", label: "Rewind" },
  { id: "fast-forward", label: "Fast forward" },
  { id: "backward", label: "Previous" },
  { id: "forward", label: "Next" },
  { id: "channel-up", label: "Channel up" },
  { id: "channel-down", label: "Channel down" },
  { id: "info", label: "Info" },
  ...Array.from({ length: 10 }, (_, n) => ({ id: `${n}`, label: `${n}` })),
];

const KEY_IDS = new Set(KEYS.map((key) => key.id));

function unsupportedKey(id) {
  const label = KEYS.find((key) => key.id === id)?.label || id;
  return Object.assign(new Error(`This TV has no "${label}" key.`), {
    code: "UNSUPPORTED",
  });
}

module.exports = { KEYS, KEY_IDS, unsupportedKey };
