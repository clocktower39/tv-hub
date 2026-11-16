import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  IconButton,
  ListSubheader,
  Menu,
  MenuItem,
  Slider,
  Snackbar,
  Tooltip,
} from "@mui/material";
import {
  ArrowBackRounded,
  CheckRounded,
  Forward10Rounded,
  FullscreenRounded,
  FullscreenExitRounded,
  GridViewRounded,
  LinkedCameraRounded,
  LiveTvRounded,
  PauseRounded,
  PlayArrowRounded,
  PlayCircleOutlineRounded,
  Replay10Rounded,
  SaveAltRounded,
  SettingsRemoteRounded,
  SettingsRounded,
  SkipNextRounded,
  SkipPreviousRounded,
  SlowMotionVideoRounded,
  StopCircleOutlined,
  TimerRounded,
} from "@mui/icons-material";
import { Link } from "react-router-dom";
import { io } from "socket.io-client";
import { useServer } from "../context/ServerContext";
import {
  CHANNELS,
  DEFAULT_CHANNEL,
  channelRoom,
  getIceServers,
  isChannel,
} from "../webrtc";
import { useReplayPlayer } from "../replay/useReplayPlayer";
import { channelLabel, useChannels } from "../hooks/useChannels";
import { useScreenControl } from "../screens/useScreenControl";
import {
  fetchPiCameraStatus,
  piCameraURL,
  startPiCameraStream,
} from "../picam/piCameraStream";
import { startNetCameraStream } from "../cameras/netCameraStream";
import { useCameras } from "../cameras/useCameras";
import { netCameraId, netSource } from "../cameras/api";
import MultiView from "../watch/MultiView";
import PairQr from "../watch/PairQr";
import Overlay from "../watch/Overlay";
import Telestrator from "../watch/Telestrator";
import CompareClip from "../watch/CompareClip";
import QrCode from "../lib/QrCode";
import { ClipPicker, clipFileURL, uploadClip } from "../clips";
import { usePhoneOrigin } from "../watch/usePhoneOrigin";
import { applyDrawCommand } from "../watch/drawState";
import { useOverlay } from "../watch/useOverlay";
import "../watch/watchExtras.css";
import {
  MAX_TILES,
  channelSource,
  cleanTiles,
  sourceChannel,
  sourceLabel,
} from "../watch/sources";
import { formatDelay, formatTime } from "../lib/format";
import {
  BUFFER_OPTIONS,
  DELAY_OPTIONS,
  MAX_DELAY_SECONDS,
  SPEEDS,
  speedLabel,
} from "../replay/limits";

const CONTROLS_HIDE_MS = 3000;
const SAVE_OPTIONS = [30, 60, 120];

// Short labels for the status pill; the centered message uses STATUS_LABELS.
const PILL_LABELS = {
  idle: "Stopped",
  connecting: "Connecting",
  "waiting for broadcast": "Waiting",
  reconnecting: "Reconnecting",
  watching: "● LIVE",
  "connection failed": "Failed",
  "camera stalled": "No picture",
  "no pi camera": "No camera",
  "camera error": "No picture",
  "camera removed": "No camera",
};

const STATUS_LABELS = {
  idle: "Stopped",
  connecting: "Connecting…",
  "waiting for broadcast": "Waiting for a phone to broadcast on this channel",
  reconnecting: "Reconnecting…",
  watching: "Live",
  "connection failed": "Connection failed",
  "camera stalled": "The camera stopped sending pictures. Retrying…",
  "camera error": "The camera isn't sending video. Retrying…",
  "camera removed": "This camera was removed from TV Hub. Pick something else to show.",
  "no pi camera":
    "This TV Hub has no Pi camera (rpicam-vid isn't installed on the Pi).",
};

// How often to re-check the Pi camera while it isn't showing (to pick up
// its error message) and while it is.
const PICAM_STATUS_FAST_MS = 3000;
const PICAM_STATUS_SLOW_MS = 30_000;


function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function clipFilename() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `replay-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate()
  )}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.webm`;
}

// What the TV shows: a phone's broadcast, the Pi's own camera module, an
// MJPEG IP camera set in Settings, or a saved network camera
// ("net:<camera id>"). Remembered per device.
const SOURCES = ["phone", "picam", "camera"];
const isSource = (value) => SOURCES.includes(value) || Boolean(netCameraId(value));

function readSource() {
  try {
    const saved = localStorage.getItem("watch.source");
    return isSource(saved) ? saved : "phone";
  } catch {
    return "phone";
  }
}

// Multi-view: the sources shown side by side (fewer than two = off).
function readTiles() {
  try {
    return cleanTiles(JSON.parse(localStorage.getItem("watch.tiles") || "[]"));
  } catch {
    return [];
  }
}

function readChannel() {
  try {
    const saved = localStorage.getItem("watch.channel");
    return isChannel(saved) ? saved : DEFAULT_CHANNEL;
  } catch {
    return DEFAULT_CHANNEL;
  }
}

function WatchPage() {
  const { socketURL, cameraURL, apiBase } = useServer();
  const [sourceSetting, setSourceSetting] = useState(readSource);
  const [channel, setChannel] = useState(readChannel);
  // GET /api/picam/status: { available, running, error, ... }
  const [picam, setPicam] = useState(null);
  const isPiCam = sourceSetting === "picam";
  const netId = netCameraId(sourceSetting);
  const isNetCam = Boolean(netId);
  // Sources the server streams to us (as opposed to a phone over WebRTC).
  const isStreamCam = isPiCam || isNetCam;
  const { cameras } = useCameras();
  const netCamera = cameras?.find((camera) => camera.id === netId) ?? null;
  // The server's reason a network camera has no picture.
  const [cameraError, setCameraError] = useState(null);
  const [tiles, setTilesState] = useState(readTiles);
  const multiActive = tiles.length >= 2;
  const channels = useChannels();
  const [cameraState, setCameraState] = useState("loading"); // loaded | error
  const [status, setStatus] = useState("idle");
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [menu, setMenu] = useState(null); // { type, anchor }
  const [scrubValue, setScrubValue] = useState(null);
  const [notice, setNotice] = useState(null);
  const [saving, setSaving] = useState(false);
  // The phone is showing its Review screen here instead of the camera.
  const [phoneReview, setPhoneReview] = useState(false);
  const rootRef = useRef(null);
  const liveVideoRef = useRef(null);
  const replayVideoRef = useRef(null);
  const socketRef = useRef(null);
  const peerRef = useRef(null);
  const broadcasterIdRef = useRef(null);
  const pendingCandidatesRef = useRef([]);
  const hideTimerRef = useRef(null);
  // Set by Stop, so a channel change doesn't quietly start watching again.
  const stoppedRef = useRef(false);
  // The Pi camera pipeline while it is the source (see piCameraStream.js).
  const picamRef = useRef(null);

  const isLive = status === "watching";
  const replay = useReplayPlayer(replayVideoRef, { connected: isLive });
  const { startSession, endSession } = replay;

  // Each offer is a fresh session (the phone may have restarted), so the old
  // peer connection is discarded rather than renegotiated. The replay buffer
  // is kept so the last recording can still be reviewed and saved.
  const closePeer = () => {
    peerRef.current?.close();
    peerRef.current = null;
    broadcasterIdRef.current = null;
    pendingCandidatesRef.current = [];
    if (liveVideoRef.current) liveVideoRef.current.srcObject = null;
  };

  const teardown = () => {
    picamRef.current?.stop();
    picamRef.current = null;
    closePeer();
    socketRef.current?.disconnect();
    socketRef.current = null;
  };

  // The Pi camera or a network camera stands in for a phone broadcast: same
  // live picture, same replay buffer, no WebRTC.
  const watchCamera = () => {
    setStatus("connecting");
    setCameraError(null);
    const onStatus = (next, detail) => {
      if (picamRef.current !== camera) return;
      if (next === "live") {
        // Read again each time: a reconnect can make a new stream.
        if (liveVideoRef.current && liveVideoRef.current.srcObject !== camera.stream) {
          liveVideoRef.current.srcObject = camera.stream;
          liveVideoRef.current.play().catch(() => {});
        }
        setCameraError(null);
        setStatus("watching");
        startSession(camera.stream);
      } else if (next === "stalled") {
        setStatus("camera stalled");
      } else if (next === "unavailable") {
        setStatus(isNetCam ? "camera removed" : "no pi camera");
      } else if (next === "error") {
        setCameraError(detail || null);
        setStatus("camera error");
      } else {
        setStatus(next); // connecting | reconnecting
      }
    };
    const camera = isNetCam
      ? startNetCameraStream(apiBase, netId, { onStatus })
      : startPiCameraStream(piCameraURL(apiBase), { onStatus });
    picamRef.current = camera;
    if (liveVideoRef.current && camera.stream) {
      liveVideoRef.current.srcObject = camera.stream;
      liveVideoRef.current.play().catch(() => {});
    }
  };

  const startWatching = () => {
    stoppedRef.current = false;
    teardown();
    if (isStreamCam) {
      watchCamera();
      return;
    }
    getIceServers(apiBase);
    setStatus("connecting");

    const socket = io(socketURL, { transports: ["websocket"] });
    socketRef.current = socket;

    // The server tells the broadcaster about us whether it is already live or
    // starts later, so after joining we just wait for an offer.
    socket.on("connect", () => {
      socket.emit("webrtc:join", {
        roomId: channelRoom(channel),
        role: "watcher",
      });
      setStatus("waiting for broadcast");
    });
    socket.on("disconnect", () => {
      closePeer();
      setPhoneReview(false);
      setStatus("reconnecting");
    });

    socket.on("webrtc:broadcaster-left", () => {
      closePeer();
      setPhoneReview(false);
      setStatus("waiting for broadcast");
    });

    socket.on("webrtc:review", ({ active }) => setPhoneReview(Boolean(active)));

    socket.on("webrtc:offer", async ({ sdp, fromId }) => {
      closePeer();
      // Candidates that arrive while the relay credentials load are held in
      // pendingCandidatesRef (see the webrtc:ice handler).
      broadcasterIdRef.current = fromId;
      const iceServers = await getIceServers(apiBase);
      // A newer offer (the phone restarted) took over while we waited.
      if (broadcasterIdRef.current !== fromId || peerRef.current) return;
      const peer = new RTCPeerConnection({ iceServers });
      peerRef.current = peer;

      peer.ontrack = ({ streams }) => {
        const [stream] = streams;
        if (liveVideoRef.current) {
          liveVideoRef.current.srcObject = stream;
          liveVideoRef.current.play().catch(() => {});
        }
        startSession(stream);
      };
      peer.onicecandidate = ({ candidate }) => {
        if (candidate) {
          socket.emit("webrtc:ice", { targetId: fromId, candidate });
        }
      };
      peer.onconnectionstatechange = () => {
        if (peerRef.current !== peer) return;
        if (peer.connectionState === "connected") setStatus("watching");
        if (peer.connectionState === "failed") setStatus("connection failed");
      };

      try {
        await peer.setRemoteDescription(sdp);
        for (const candidate of pendingCandidatesRef.current) {
          await peer.addIceCandidate(candidate);
        }
        pendingCandidatesRef.current = [];
        await peer.setLocalDescription(await peer.createAnswer());
        socket.emit("webrtc:answer", {
          targetId: fromId,
          sdp: peer.localDescription,
        });
      } catch (error) {
        console.error("Failed to answer offer", error);
        if (peerRef.current === peer) setStatus("connection failed");
      }
    });

    socket.on("webrtc:ice", async ({ candidate, fromId }) => {
      const peer = peerRef.current;
      if (!candidate || fromId !== broadcasterIdRef.current) return;
      if (!peer || !peer.remoteDescription) {
        pendingCandidatesRef.current.push(candidate);
        return;
      }
      try {
        await peer.addIceCandidate(candidate);
      } catch (error) {
        console.error("Failed to add ICE candidate", error);
      }
    });
  };

  const stopWatching = () => {
    stoppedRef.current = true;
    teardown();
    setPhoneReview(false);
    endSession();
    setStatus("idle");
  };

  // Start on load so a TV in kiosk mode needs no click. teardown and
  // startWatching only touch refs, state setters and stable callbacks, so the
  // mount-time copies are safe.
  // Re-runs on a channel change too (a new channel is a new broadcast), but a
  // TV someone stopped stays stopped until they start it again.
  // Switching to or from a camera restarts it the same way.
  // Multi-view has its own players, so the main one rests meanwhile.
  const streamSource = isStreamCam ? sourceSetting : "phone";
  useEffect(() => {
    if (!stoppedRef.current && !multiActive) startWatching();
    return teardown;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socketURL, channel, streamSource, multiActive]);

  // Whether this TV Hub has a Pi camera (for the source menu), and its error
  // message when it won't start. Checked once otherwise; while it's the
  // source, every 30 s, and often while it isn't showing a picture.
  const picamWaiting = isPiCam && status !== "watching" && status !== "idle";
  useEffect(() => {
    let cancelled = false;
    const check = () =>
      fetchPiCameraStatus(apiBase).then((next) => {
        if (!cancelled) setPicam(next);
      });
    check();
    const id = isPiCam
      ? setInterval(check, picamWaiting ? PICAM_STATUS_FAST_MS : PICAM_STATUS_SLOW_MS)
      : null;
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [apiBase, isPiCam, picamWaiting]);

  // Controls fade out after a few idle seconds and come back on any activity.
  const revealControls = useCallback(() => {
    setControlsVisible(true);
    clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(
      () => setControlsVisible(false),
      CONTROLS_HIDE_MS
    );
  }, []);

  useEffect(() => {
    revealControls();
    return () => clearTimeout(hideTimerRef.current);
  }, [revealControls]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      rootRef.current?.requestFullscreen().catch(() => {});
    }
  }, []);

  const { togglePlay, seekBy, goLive, setRecordingPaused, stepFrame, setSpeed, speed } =
    replay;
  const isCamera = sourceSetting === "camera" && Boolean(cameraURL);
  // Replay covers the phone's broadcast and the Pi camera (not the IP
  // camera), and is set aside while the phone's Review screen is showing (the
  // phone controls that).
  const showingReview = phoneReview && !isCamera;
  const hasReplay =
    Boolean(replay.recorder && replay.tick) &&
    !isCamera &&
    !showingReview &&
    !multiActive;

  // Keep the review out of the replay buffer.
  useEffect(() => {
    setRecordingPaused(phoneReview);
  }, [phoneReview, setRecordingPaused]);

  const chooseChannel = (next) => {
    setMenu(null);
    if (!isChannel(next) || next === channel) return;
    // The replay buffer belongs to the old channel's broadcast.
    endSession();
    setPhoneReview(false);
    setChannel(next);
    try {
      localStorage.setItem("watch.channel", next);
    } catch {
      // The choice just will not persist.
    }
  };

  const chooseSource = (next) => {
    setMenu(null);
    if (!isSource(next) || next === sourceSetting) return;
    // The replay buffer belongs to the old source.
    if (next === "picam" || netCameraId(next) || isStreamCam) endSession();
    setSourceSetting(next);
    setCameraState("loading");
    try {
      localStorage.setItem("watch.source", next);
    } catch {
      // The choice just will not persist.
    }
  };

  // Everything multi-view can show right now.
  const tileChoices = [
    ...CHANNELS.map(channelSource),
    ...(picam?.available ? ["picam"] : []),
    ...(cameras ?? []).map((camera) => netSource(camera.id)),
  ];

  const setTiles = (next) => {
    const cleaned = cleanTiles(next);
    // Delay and replay belong to the single view's source.
    if (cleaned.length >= 2 && !multiActive) {
      endSession();
      setPhoneReview(false);
      stoppedRef.current = false;
    }
    setTilesState(cleaned);
    try {
      localStorage.setItem("watch.tiles", JSON.stringify(cleaned));
    } catch {
      // The choice just will not persist.
    }
  };

  const toggleTile = (key) => {
    if (tiles.includes(key)) setTiles(tiles.filter((entry) => entry !== key));
    else if (tiles.length < MAX_TILES) setTiles([...tiles, key]);
  };

  // Leaves multi-view to show one of its tiles on its own.
  const showSingle = (key) => {
    setTiles([]);
    const tileChannel = sourceChannel(key);
    if (tileChannel) {
      if (sourceSetting !== "phone") chooseSource("phone");
      chooseChannel(tileChannel);
    } else if (key) {
      chooseSource(key);
    }
  };

  useEffect(() => {
    const onFullscreenChange = () =>
      setIsFullscreen(Boolean(document.fullscreenElement));
    const onKeyDown = (event) => {
      revealControls();
      // Menus handle their own keys, the slider its arrow keys, and a
      // focused button already handles Space.
      if (event.target.closest?.('[role="menu"]')) return;
      const key = event.key.toLowerCase();
      const onSlider = event.target.closest?.(".MuiSlider-root");
      if (onSlider && key.startsWith("arrow")) return;
      const onButton = event.target.closest?.("button, a");

      if (key === "f") toggleFullscreen();
      if (!hasReplay) return;
      if ((key === " " && !onButton) || key === "k") {
        event.preventDefault();
        togglePlay();
      } else if (key === "arrowleft" || key === "j") {
        seekBy(-10);
      } else if (key === "arrowright") {
        seekBy(10);
      } else if (key === "l") {
        goLive();
      } else if (key === ",") {
        stepFrame(-1);
      } else if (key === ".") {
        stepFrame(1);
      } else if (key === "s") {
        setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]);
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    revealControls,
    toggleFullscreen,
    hasReplay,
    togglePlay,
    seekBy,
    goLive,
    stepFrame,
    setSpeed,
    speed,
  ]);

  const openMenu = (type) => (event) =>
    setMenu({ type, anchor: event.currentTarget });
  const closeMenu = () => setMenu(null);
  // Menus render inside the player so they still show in fullscreen.
  const menuContainer = () => rootRef.current;

  // Saves the last `seconds` of the replay to the Pi's clip library, where
  // any phone can watch, download and share it, and shows a QR code for it.
  // `here` saves it as a file on this device instead (also the fallback when
  // the Pi can't take it).
  const saveClip = async (seconds, here = false) => {
    closeMenu();
    if (saving) return;
    setSaving(true);
    try {
      const clip = await replay.save(seconds);
      if (!clip) {
        setNotice("Nothing recorded yet");
        return;
      }
      if (here) {
        downloadBlob(clip.blob, clipFilename());
        setNotice(`Saved ${formatTime(clip.seconds)} clip to this device`);
        return;
      }
      let source = channelLabel(channel);
      if (isPiCam) source = "Pi camera";
      else if (isNetCam) source = netCamera?.name ?? "Camera";
      try {
        const saved = await uploadClip(apiBase, clip.blob, {
          name: `${source} ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
          source,
          seconds: Math.round(clip.seconds),
        });
        setSavedClip({ id: saved.id, name: saved.name });
        setNotice(`Saved ${formatTime(clip.seconds)} clip to TV Hub`);
      } catch (error) {
        downloadBlob(clip.blob, clipFilename());
        setNotice(`${error.message} Saved it to this device instead.`);
      }
    } catch (error) {
      console.error("Failed to save clip", error);
      setNotice("Could not save the clip");
    } finally {
      setSaving(false);
    }
  };

  const { mode, tick, delaySetting, delayActive, bufferMinutes } = replay;
  const isReplay = mode === "replay";
  const behind = tick ? tick.end - tick.current : 0;
  const buffered = tick ? tick.end - tick.start : 0;
  const delayBuilding =
    isReplay && delayActive && tick && buffered < delaySetting;
  const paused = isReplay && tick?.paused && !delayBuilding && !tick?.stalled;

  // Lines drawn from a phone over a paused picture: { strokes, width,
  // height } with the picture's size, so they scale with it. Once the
  // picture moves again they no longer point at anything, so they go.
  const [drawing, setDrawing] = useState({ strokes: [], width: 0, height: 0 });
  if (drawing.strokes.length > 0 && hasReplay && !paused) {
    setDrawing({ ...drawing, strokes: [] });
  }

  // The clip just saved to the Pi, for the QR code shown for a while.
  const [savedClip, setSavedClip] = useState(null);
  useEffect(() => {
    if (!savedClip) return undefined;
    const timer = setTimeout(() => setSavedClip(null), 30_000);
    return () => clearTimeout(timer);
  }, [savedClip]);
  const [pickingClip, setPickingClip] = useState(false);
  // Where phones reach this app (not "localhost" on the Pi's own screen).
  const phoneOrigin = usePhoneOrigin();

  // A saved clip shown beside the picture: { id, name, paused, restart }.
  const [compare, setCompare] = useState(null);
  const comparing = Boolean(compare) && !multiActive;
  const compareCommand = (value) => {
    if (!value || typeof value !== "object") return;
    if (value.action === "open" && typeof value.id === "string" && /^[\w-]{1,64}$/.test(value.id)) {
      setCompare({
        id: value.id,
        name: String(value.name ?? "Clip").slice(0, 60),
        paused: false,
        restart: 0,
      });
    } else if (value.action === "close") {
      setCompare(null);
    } else if (value.action === "toggle") {
      setCompare((current) => current && { ...current, paused: !current.paused });
    } else if (value.action === "restart") {
      setCompare((current) => current && { ...current, paused: false, restart: current.restart + 1 });
    }
  };

  const cycleSpeed = () =>
    replay.setSpeed(SPEEDS[(SPEEDS.indexOf(replay.speed) + 1) % SPEEDS.length]);

  // A small still of what's on screen, for the phone's draw pad.
  const takeSnapshot = () => {
    const video = [replayVideoRef.current, liveVideoRef.current].find(
      (element) =>
        element &&
        element.videoWidth > 0 &&
        !element.classList.contains("watch-video--hidden")
    );
    if (!video) return null;
    const scale = Math.min(1, 640 / video.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    try {
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      return {
        image: canvas.toDataURL("image/jpeg", 0.6),
        width: video.videoWidth,
        height: video.videoHeight,
      };
    } catch {
      return null;
    }
  };

  // --- Remote control from a phone (Screens page) ------------------------
  const overlay = useOverlay();
  const screenState = {
    overlay: overlay.summary,
    compare: comparing ? { id: compare.id, name: compare.name, paused: compare.paused } : null,
    speed: replay.speed,
    drawing: drawing.strokes.length > 0,
    channel,
    status: multiActive ? "watching" : status,
    tiles,
    source: isCamera ? "camera" : isStreamCam ? sourceSetting : "phone",
    // For the phone's picker; the name too, in case this TV shows a camera
    // the phone hasn't loaded yet.
    sourceName: isNetCam ? netCamera?.name ?? "Camera" : null,
    picamAvailable: Boolean(picam?.available),
    cameraAvailable: Boolean(cameraURL),
    review: showingReview,
    supported: replay.supported,
    hasReplay,
    mode,
    delaySetting,
    delayActive,
    delayBuilding: Boolean(delayBuilding),
    paused: Boolean(paused),
    behind: Math.round(behind),
    buffered: Math.round(buffered),
    bufferMinutes,
  };

  const runCommand = (type, value, respond) => {
    revealControls();
    switch (type) {
      case "setChannel":
        if (!isChannel(String(value))) break;
        if (multiActive) setTiles([]);
        // Picking a channel means showing that broadcast, not a camera.
        if (sourceSetting !== "phone") chooseSource("phone");
        chooseChannel(String(value));
        break;
      case "setSource":
        if (
          value === "phone" ||
          (value === "camera" && cameraURL) ||
          (value === "picam" && picam?.available) ||
          cameras?.some((camera) => camera.id === netCameraId(value))
        ) {
          if (multiActive) setTiles([]);
          chooseSource(value);
        }
        break;
      case "compare":
        if (!multiActive) compareCommand(value);
        break;
      case "saveClip": {
        const seconds = Math.round(Number(value));
        if (hasReplay && seconds >= 5) saveClip(Math.min(seconds, bufferMinutes * 60));
        break;
      }
      case "setSpeed":
        if (hasReplay) replay.setSpeed(Number(value));
        break;
      case "stepFrame":
        if (hasReplay) replay.stepFrame(Number(value) < 0 ? -1 : 1);
        break;
      case "drawOpen": {
        if (multiActive || isCamera) {
          respond({ type: "snapshot", error: "Drawing needs one picture on the TV." });
          break;
        }
        // Freeze first, so the picture under the drawing holds still; the
        // still is taken a moment later, once the frozen frame is showing.
        if (hasReplay && !paused) togglePlay();
        const answer = (lastTry) => {
          const still = takeSnapshot();
          if (!still && !lastTry) {
            // A slow TV may still be bringing up the frozen frame.
            setTimeout(() => answer(true), 900);
            return;
          }
          if (!still) {
            respond({ type: "snapshot", error: "The TV has no picture to draw on yet." });
            return;
          }
          setDrawing({ strokes: [], width: still.width, height: still.height });
          respond({ type: "snapshot", ...still });
        };
        setTimeout(() => answer(false), 450);
        break;
      }
      case "draw":
        setDrawing((current) => ({
          ...current,
          strokes: applyDrawCommand(current.strokes, value),
        }));
        break;
      case "overlay":
        overlay.command(value);
        break;
      case "setTiles":
        // Only what this TV can actually show.
        setTiles(cleanTiles(value).filter((key) => tileChoices.includes(key)));
        break;
      case "setDelay": {
        const seconds = Math.round(Number(value));
        if (!replay.supported || isCamera) break;
        if (Number.isFinite(seconds) && seconds >= 0) {
          replay.chooseDelay(Math.min(seconds, MAX_DELAY_SECONDS));
        }
        break;
      }
      case "setBuffer":
        if (BUFFER_OPTIONS.includes(Number(value))) {
          replay.setBufferMinutes(Number(value));
        }
        break;
      case "goLive":
        if (hasReplay) goLive();
        break;
      case "togglePlay":
        if (hasReplay) togglePlay();
        break;
      case "seekBy": {
        const seconds = Number(value);
        if (hasReplay && Number.isFinite(seconds)) {
          seekBy(Math.max(-600, Math.min(600, seconds)));
        }
        break;
      }
      case "seekBehind": {
        const seconds = Number(value);
        if (hasReplay && tick && Number.isFinite(seconds)) {
          replay.seekTo(tick.end - Math.max(0, seconds));
        }
        break;
      }
      case "start":
        if (status === "idle") startWatching();
        break;
      case "stop":
        if (status !== "idle") stopWatching();
        break;
      default:
        break;
    }
  };

  const screen = useScreenControl(screenState, runCommand);
  const liveChannels = new Set(
    channels.filter((entry) => entry.live).map((entry) => entry.id)
  );

  let pill;
  if (showingReview) pill = "REVIEW · from phone";
  else if (isCamera) pill = cameraState === "loaded" ? "● IP CAMERA" : "IP camera";
  else if (isReplay && delayActive) pill = `DELAY ${formatDelay(delaySetting)}`;
  else if (isReplay) pill = `REPLAY −${formatTime(behind)}`;
  else pill = PILL_LABELS[status] ?? status;
  if (multiActive) pill = "MULTI-VIEW · LIVE";
  else if (isPiCam) pill = `PI CAMERA · ${pill}`;
  else if (isNetCam) pill = `${(netCamera?.name ?? "Camera").toUpperCase()} · ${pill}`;
  else if (!isCamera) pill = `CH ${channel} · ${pill}`;

  let message = null;
  if (isCamera) {
    if (cameraState === "error") {
      message = "Can't load the IP camera. Check its URL in Settings.";
    } else if (cameraState === "loading") {
      message = "Connecting to the IP camera…";
    }
  } else if (showingReview) {
    message = isLive ? null : STATUS_LABELS[status] ?? status;
  } else if (isReplay && delayActive && tick?.stalled === "no-video") {
    message = `No new video from the ${isStreamCam ? "camera" : "phone"} — waiting…`;
  } else if (isReplay && delayActive && tick?.stalled === "rebuilding") {
    message = "Rebuilding the delay…";
  } else if (delayBuilding) {
    message = `Delay starts in ${Math.ceil(delaySetting - buffered)}s`;
  } else if (isReplay && !tick) {
    message = "Waiting for video…";
  } else if (!isReplay && !isLive) {
    message = STATUS_LABELS[status] ?? status;
    if (isPiCam && status === "connecting") message = "Starting the Pi camera…";
    if (isNetCam && (status === "connecting" || status === "reconnecting")) {
      message = `Connecting to ${netCamera?.name ?? "the camera"}…`;
    }
    if (isNetCam && status === "camera error" && cameraError) {
      message = `${netCamera?.name ?? "Camera"}: ${cameraError}`;
    }
  }
  // The server's reason the Pi camera won't start (busy, not detected, …).
  if (isPiCam && !isLive && picam?.error) {
    message = `Pi camera: ${picam.error}`;
  }

  if (multiActive) message = null;

  const sourceReady = multiActive || (isCamera ? cameraState === "loaded" : isLive);
  const showControls =
    controlsVisible || Boolean(menu) || (!isCamera && paused) || !sourceReady;
  // In live mode the pill fades with the controls; any other state stays
  // on screen so nobody mistakes a replay for live.
  const pillVisible = showControls || (isReplay && !isCamera) || showingReview;
  // The phone's Review screen arrives as the live picture.
  const showLive = !multiActive && !isCamera && (showingReview || !isReplay);
  const showReplay = !multiActive && !isCamera && !showingReview && isReplay;

  return (
    <div
      ref={rootRef}
      className={`watch-screen${showControls ? "" : " watch-screen--idle"}${
        comparing ? " watch-screen--compare" : ""
      }`}
      onPointerMove={revealControls}
      onPointerDown={revealControls}
    >
      <video
        className={`watch-video${showLive ? "" : " watch-video--hidden"}`}
        ref={liveVideoRef}
        autoPlay
        muted
        playsInline
        onDoubleClick={toggleFullscreen}
      />
      <video
        className={`watch-video${showReplay ? "" : " watch-video--hidden"}`}
        ref={replayVideoRef}
        src={replay.recorder?.url}
        muted
        playsInline
        onDoubleClick={toggleFullscreen}
      />
      {multiActive && (
        <MultiView tiles={tiles} cameras={cameras} onPick={showSingle} />
      )}
      {isCamera && !multiActive && (
        <img
          key={cameraURL}
          className={`watch-video${
            cameraState === "loaded" ? "" : " watch-video--hidden"
          }`}
          src={cameraURL}
          alt="IP camera"
          onLoad={() => setCameraState("loaded")}
          onError={() => setCameraState("error")}
          onDoubleClick={toggleFullscreen}
        />
      )}

      {message && <div className="watch-message">{message}</div>}
      {comparing && (
        <CompareClip
          src={clipFileURL(apiBase, compare.id)}
          name={compare.name}
          paused={compare.paused}
          restart={compare.restart}
          onError={() => {
            setCompare(null);
            setNotice("That clip couldn't be played");
          }}
        />
      )}
      {savedClip && phoneOrigin && (
        <div className="watch-saved">
          <QrCode text={`${phoneOrigin}/clips?clip=${encodeURIComponent(savedClip.id)}`} size={120} label="QR code for the saved clip" />
          <span>
            <strong>Clip saved</strong>
            Scan to watch it on a phone
          </span>
        </div>
      )}
      <ClipPicker
        open={pickingClip}
        title="Compare with a clip"
        selectedId={compare?.id}
        onClose={() => setPickingClip(false)}
        onPick={(clip) => {
          setPickingClip(false);
          compareCommand({ action: "open", id: clip.id, name: clip.name });
        }}
      />
      <Telestrator
        strokes={drawing.strokes}
        width={drawing.width}
        height={drawing.height}
      />
      <Overlay overlay={overlay.overlay} now={overlay.now} raised={showControls} />

      <div className="watch-overlay watch-overlay--top">
        <Tooltip title="Back to remote">
          <IconButton component={Link} to="/" aria-label="Back to remote">
            <ArrowBackRounded />
          </IconButton>
        </Tooltip>
      </div>
      {/* Phones on the Screens page pick this TV by this name. */}
      <div
        className={`watch-screen-name${
          showControls || screen.remoteActive ? "" : " watch-pill--hidden"
        }${screen.remoteActive ? " watch-screen-name--remote" : ""}`}
      >
        {screen.remoteActive && <SettingsRemoteRounded fontSize="inherit" />}
        {screen.name}
        <span className="watch-screen-code">Code {screen.code}</span>
      </div>
      {/* Shown while there's no picture yet, and until a first phone pairs. */}
      <PairQr
        screenId={screen.id}
        code={screen.code}
        hidden={!(showControls && (!sourceReady || !screen.paired)) || Boolean(menu)}
      />
      <div
        className={`watch-pill${
          sourceReady && !showReplay && !showingReview ? " watch-pill--live" : ""
        }${showReplay || showingReview ? " watch-pill--replay" : ""}${
          pillVisible ? "" : " watch-pill--hidden"
        }`}
      >
        {pill}
      </div>

      <div className="watch-overlay watch-overlay--bottom">
        {hasReplay && (
          <div className="watch-timeline">
            <span className="watch-time">−{formatTime(buffered)}</span>
            <Slider
              className="watch-slider"
              size="small"
              min={tick.start}
              max={Math.max(tick.end, tick.start + 0.1)}
              step={0.1}
              value={scrubValue ?? tick.current}
              onChange={(_, value) => setScrubValue(value)}
              onChangeCommitted={(_, value) => {
                setScrubValue(null);
                replay.seekTo(value);
              }}
              valueLabelDisplay="auto"
              valueLabelFormat={(value) => `−${formatTime(tick.end - value)}`}
              aria-label="Replay position"
            />
            <span className="watch-time">
              {isReplay ? `−${formatTime(behind)}` : "LIVE"}
            </span>
          </div>
        )}

        <div className="watch-controls">
          {hasReplay && (
            <>
              <Tooltip title={paused ? "Play (Space)" : "Pause (Space)"}>
                <IconButton
                  onClick={togglePlay}
                  aria-label={paused ? "Play" : "Pause"}
                >
                  {paused ? <PlayArrowRounded /> : <PauseRounded />}
                </IconButton>
              </Tooltip>
              <Tooltip title="Back 10 seconds (←)">
                <IconButton onClick={() => seekBy(-10)} aria-label="Back 10 seconds">
                  <Replay10Rounded />
                </IconButton>
              </Tooltip>
              <Tooltip title="Forward 10 seconds (→)">
                <span>
                  <IconButton
                    onClick={() => seekBy(10)}
                    aria-label="Forward 10 seconds"
                    disabled={!isReplay}
                  >
                    <Forward10Rounded />
                  </IconButton>
                </span>
              </Tooltip>
              {paused && (
                <>
                  <Tooltip title="Back one frame (,)">
                    <IconButton onClick={() => replay.stepFrame(-1)} aria-label="Back one frame">
                      <SkipPreviousRounded />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title="Forward one frame (.)">
                    <IconButton onClick={() => replay.stepFrame(1)} aria-label="Forward one frame">
                      <SkipNextRounded />
                    </IconButton>
                  </Tooltip>
                </>
              )}
              <Tooltip title="Slow motion (S)">
                <Button
                  className={`watch-text-button${
                    replay.speed !== 1 ? " watch-text-button--on" : ""
                  }`}
                  startIcon={<SlowMotionVideoRounded />}
                  onClick={cycleSpeed}
                  aria-label={`Replay speed ${speedLabel(replay.speed)}. Change`}
                >
                  {speedLabel(replay.speed)}
                </Button>
              </Tooltip>
              <Button
                className={`watch-live-button${
                  isReplay ? "" : " watch-live-button--active"
                }`}
                onClick={goLive}
                disabled={!isReplay || !isLive}
              >
                ● Live
              </Button>
            </>
          )}

          <div className="watch-spacer" />

          {tileChoices.length >= 2 && (
            <Button
              className="watch-text-button"
              startIcon={<GridViewRounded />}
              onClick={openMenu("tiles")}
              aria-haspopup="menu"
            >
              {multiActive ? `Multi-view (${tiles.length})` : "Multi-view"}
            </Button>
          )}
          {!multiActive && !isCamera && !isStreamCam && (
            <Button
              className="watch-text-button"
              startIcon={<LiveTvRounded />}
              onClick={openMenu("channel")}
              aria-haspopup="menu"
            >
              {channelLabel(channel)}
            </Button>
          )}
          {!multiActive && (cameraURL || picam?.available || isStreamCam || cameras?.length > 0) && (
            <Button
              className="watch-text-button"
              startIcon={<LinkedCameraRounded />}
              onClick={openMenu("source")}
              aria-haspopup="menu"
            >
              {isCamera
                ? "IP camera"
                : isPiCam
                  ? "Pi camera"
                  : isNetCam
                    ? netCamera?.name ?? "Camera"
                    : "Phone"}
            </Button>
          )}
          {replay.supported && !isCamera && !multiActive && (
            <>
              <Button
                className="watch-text-button"
                startIcon={<TimerRounded />}
                onClick={openMenu("delay")}
                aria-haspopup="menu"
              >
                Delay: {formatDelay(delaySetting)}
              </Button>
              <Tooltip title="Clips: save and compare">
                <span>
                  <IconButton
                    onClick={openMenu("save")}
                    aria-label="Clips: save and compare"
                    aria-haspopup="menu"
                    disabled={saving}
                  >
                    <SaveAltRounded />
                  </IconButton>
                </span>
              </Tooltip>
            </>
          )}
          <Tooltip title="Settings">
            <IconButton
              onClick={openMenu("settings")}
              aria-label="Settings"
              aria-haspopup="menu"
            >
              <SettingsRounded />
            </IconButton>
          </Tooltip>

          {multiActive ? null : status === "idle" ? (
            <Tooltip title="Start watching">
              <IconButton onClick={startWatching} aria-label="Start watching">
                <PlayCircleOutlineRounded />
              </IconButton>
            </Tooltip>
          ) : (
            <Tooltip title="Stop watching">
              <IconButton onClick={stopWatching} aria-label="Stop watching">
                <StopCircleOutlined />
              </IconButton>
            </Tooltip>
          )}
          <Tooltip title={isFullscreen ? "Exit fullscreen (F)" : "Fullscreen (F)"}>
            <IconButton
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
            >
              {isFullscreen ? <FullscreenExitRounded /> : <FullscreenRounded />}
            </IconButton>
          </Tooltip>
        </div>
      </div>

      <Menu
        container={menuContainer}
        anchorEl={menu?.anchor}
        open={menu?.type === "source"}
        onClose={closeMenu}
      >
        <ListSubheader>Show on the TV</ListSubheader>
        <MenuItem
          selected={!isCamera && !isStreamCam}
          onClick={() => chooseSource("phone")}
        >
          Phone broadcast
        </MenuItem>
        {(picam?.available || isPiCam) && (
          <MenuItem selected={isPiCam} onClick={() => chooseSource("picam")}>
            Pi camera
          </MenuItem>
        )}
        {cameraURL && (
          <MenuItem selected={isCamera} onClick={() => chooseSource("camera")}>
            IP camera
          </MenuItem>
        )}
        {(cameras ?? []).map((camera) => (
          <MenuItem
            key={camera.id}
            selected={camera.id === netId}
            onClick={() => chooseSource(netSource(camera.id))}
          >
            {camera.name}
          </MenuItem>
        ))}
      </Menu>

      <Menu
        container={menuContainer}
        anchorEl={menu?.anchor}
        open={menu?.type === "tiles"}
        onClose={closeMenu}
      >
        <ListSubheader>Show side by side (2 to {MAX_TILES}, live only)</ListSubheader>
        {tileChoices.map((key) => (
          <MenuItem
            key={key}
            disabled={!tiles.includes(key) && tiles.length >= MAX_TILES}
            onClick={() => toggleTile(key)}
          >
            <span className="watch-menu-check">
              {tiles.includes(key) && <CheckRounded fontSize="small" />}
            </span>
            {sourceLabel(key, cameras)}
          </MenuItem>
        ))}
        {tiles.length > 0 && (
          <MenuItem
            onClick={() => {
              closeMenu();
              setTiles([]);
            }}
          >
            <span className="watch-menu-check" />
            Back to one picture
          </MenuItem>
        )}
      </Menu>

      <Menu
        container={menuContainer}
        anchorEl={menu?.anchor}
        open={menu?.type === "channel"}
        onClose={closeMenu}
      >
        <ListSubheader>Show this broadcast</ListSubheader>
        {CHANNELS.map((id) => (
          <MenuItem
            key={id}
            selected={id === channel}
            onClick={() => chooseChannel(id)}
          >
            {channelLabel(id)}
            {liveChannels.has(id) && (
              <span className="watch-menu-live">● live</span>
            )}
          </MenuItem>
        ))}
      </Menu>

      <Menu
        container={menuContainer}
        anchorEl={menu?.anchor}
        open={menu?.type === "delay"}
        onClose={closeMenu}
      >
        <ListSubheader>Show the TV behind live by</ListSubheader>
        {DELAY_OPTIONS.map((seconds) => (
          <MenuItem
            key={seconds}
            selected={seconds === delaySetting}
            onClick={() => {
              closeMenu();
              replay.chooseDelay(seconds);
            }}
          >
            {formatDelay(seconds)}
          </MenuItem>
        ))}
      </Menu>

      <Menu
        container={menuContainer}
        anchorEl={menu?.anchor}
        open={menu?.type === "save"}
        onClose={closeMenu}
      >
        <ListSubheader>Save to TV Hub&apos;s clips</ListSubheader>
        {SAVE_OPTIONS.filter((seconds) => seconds < buffered).map((seconds) => (
          <MenuItem key={seconds} onClick={() => saveClip(seconds)}>
            Last {formatTime(seconds)}
          </MenuItem>
        ))}
        <MenuItem disabled={!hasReplay} onClick={() => saveClip(bufferMinutes * 60)}>
          Everything ({formatTime(buffered)})
        </MenuItem>
        <MenuItem
          disabled={!hasReplay}
          onClick={() => saveClip(Math.min(60, bufferMinutes * 60), true)}
        >
          Last minute, as a file on this device
        </MenuItem>
        <ListSubheader>Compare</ListSubheader>
        {comparing ? (
          <MenuItem
            onClick={() => {
              closeMenu();
              setCompare(null);
            }}
          >
            Close the clip beside the picture
          </MenuItem>
        ) : (
          <MenuItem
            onClick={() => {
              closeMenu();
              setPickingClip(true);
            }}
          >
            Show a saved clip beside the picture…
          </MenuItem>
        )}
      </Menu>

      <Menu
        container={menuContainer}
        anchorEl={menu?.anchor}
        open={menu?.type === "settings"}
        onClose={closeMenu}
      >
        {replay.supported && !isCamera && [
          <ListSubheader key="buffer">Keep the last</ListSubheader>,
          ...BUFFER_OPTIONS.map((minutes) => (
            <MenuItem
              key={minutes}
              onClick={() => {
                closeMenu();
                replay.setBufferMinutes(minutes);
              }}
            >
              <span className="watch-menu-check">
                {minutes === bufferMinutes && <CheckRounded fontSize="small" />}
              </span>
              {minutes} minutes
            </MenuItem>
          )),
        ]}
        <ListSubheader>Phone remote · code {screen.code}</ListSubheader>
        <MenuItem
          onClick={() => {
            closeMenu();
            screen.resetPairing();
            setNotice("New code. Phones need to pair again.");
          }}
        >
          <span className="watch-menu-check" />
          New code (unpairs all phones)
        </MenuItem>
      </Menu>

      <Snackbar
        open={Boolean(notice)}
        message={notice}
        autoHideDuration={3000}
        onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
      />
    </div>
  );
}

export default WatchPage;
