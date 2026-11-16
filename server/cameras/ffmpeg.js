// Finding ffmpeg and building its arguments for a camera.
const { spawnSync } = require("child_process");

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
// For development only: lets a camera address be anything ffmpeg can read
// (a file, a UDP stream), so the pipeline can be tried without a camera.
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
const ANY_INPUT = process.env.CAMERA_ALLOW_ANY_INPUT === "1";

let available = null;
function ffmpegAvailable() {
  if (available === null) {
    const result = spawnSync(FFMPEG, ["-version"], { stdio: "ignore" });
    available = !result.error && result.status === 0;
  }
  return available;
}

const isRtsp = (url) => /^rtsps?:\/\//i.test(url);

// The address ffmpeg opens: the saved one with the login put back in.
function inputUrl(camera, { sub = false } = {}) {
  const address = (sub && camera.subUrl) || camera.url;
  if (!isRtsp(address) || !camera.username) return address;
  const url = new URL(address);
  url.username = camera.username;
  url.password = camera.password || "";
  return url.toString();
}

function inputArgs(camera, options) {
  const url = inputUrl(camera, options);
  return [
    "-hide_banner",
    "-loglevel", "error",
    "-nostdin",
    ...(isRtsp(url)
      ? [
          // TCP survives Wi-Fi better than UDP (no smeared pictures).
          "-rtsp_transport", "tcp",
          // Give up on a silent camera after 8 s instead of hanging.
          "-timeout", "8000000",
        ]
      : []),
    // Start showing video sooner than the 5 s ffmpeg likes to study it.
    "-analyzeduration", "1000000",
    "-probesize", "1000000",
    "-fflags", "nobuffer",
    "-flags", "low_delay",
    "-i", url,
    "-an",
  ];
}

// Arguments for ffprobe to describe the camera's video.
function probeArgs(camera, options) {
  const url = inputUrl(camera, options);
  return [
    "-v", "error",
    ...(isRtsp(url) ? ["-rtsp_transport", "tcp", "-timeout", "8000000"] : []),
    "-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,height,avg_frame_rate",
    "-of", "json",
    url,
  ];
}

// ffmpeg's messages quote the address it opened, login included. That must
// not reach the log or a phone.
const scrub = (text) => String(text).replace(/(\w+:\/\/)[^\s/@]*@/g, "$1");

// Plain-language versions of ffmpeg's usual complaints.
function explain(reason) {
  if (/401|unauthorized/i.test(reason)) {
    return "The camera refused the user name or password.";
  }
  if (/404|not found/i.test(reason)) {
    return "The camera doesn't have a stream at that address (check the part after the IP address).";
  }
  if (/refused|no route|unreachable|timed out|timeout|network is down|name or service/i.test(reason)) {
    return "Can't reach the camera. Is it on and on this network?";
  }
  if (/invalid data/i.test(reason)) {
    return "The camera answered, but not with video TV Hub understands.";
  }
  return scrub(reason);
}

module.exports = {
  FFMPEG,
  FFPROBE,
  ANY_INPUT,
  ffmpegAvailable,
  isRtsp,
  inputArgs,
  probeArgs,
  explain,
  scrub,
};
