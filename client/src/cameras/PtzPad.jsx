import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AddRounded,
  HomeRounded,
  KeyboardArrowDownRounded,
  KeyboardArrowLeftRounded,
  KeyboardArrowRightRounded,
  KeyboardArrowUpRounded,
  RemoveRounded,
} from "@mui/icons-material";
import { useServer } from "../context/ServerContext";
import { ptzCheck, ptzHome, ptzMove, ptzStatus, ptzStop } from "./api";
import "./ptz.css";

// The server stops the camera 600 ms after the last request, so a held
// button has to keep asking more often than that.
const REPEAT_EVERY_MS = 300;
const SPEED_KEY = "ptz.speed";
const SPEEDS = [
  { key: "slow", label: "Slow", value: 0.2 },
  { key: "normal", label: "Normal", value: 0.5 },
  { key: "fast", label: "Fast", value: 1 },
];
const speedValue = (key) => (SPEEDS.find((speed) => speed.key === key) || SPEEDS[1]).value;

const ARROWS = [
  { key: "up", label: "Up", icon: <KeyboardArrowUpRounded /> },
  { key: "right", label: "Right", icon: <KeyboardArrowRightRounded /> },
  { key: "down", label: "Down", icon: <KeyboardArrowDownRounded /> },
  { key: "left", label: "Left", icon: <KeyboardArrowLeftRounded /> },
];
const MOVES = {
  up: { tilt: 1 },
  down: { tilt: -1 },
  left: { pan: -1 },
  right: { pan: 1 },
  in: { zoom: 1 },
  out: { zoom: -1 },
};
const KEYS = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  "+": "in",
  "=": "in",
  "-": "out",
};

function savedSpeed() {
  try {
    const saved = localStorage.getItem(SPEED_KEY);
    return SPEEDS.some((speed) => speed.key === saved) ? saved : "normal";
  } catch {
    return "normal";
  }
}

// Hold-to-move controls for a camera that can pan, tilt or zoom. The camera
// moves while a button (or an arrow key, with the pad focused) is held and
// stops on release. Shows nothing but a line of text for a camera that
// can't move; with `quiet`, nothing at all.
function PtzPad({ cameraId, quiet = false }) {
  const { apiBase } = useServer();
  // What the camera can do: { id, data } or { id, error } once known.
  const [status, setStatus] = useState(null);
  const [speed, setSpeed] = useState(savedSpeed);
  const [active, setActive] = useState(null); // the button being held
  const [error, setError] = useState("");
  const speedRef = useRef(speedValue(speed));
  const held = useRef(null);
  const timer = useRef(null);
  const inFlight = useRef(false);

  const load = useCallback(
    (ask) => {
      let wanted = true;
      ask(apiBase, cameraId).then(
        (data) => wanted && setStatus({ id: cameraId, data }),
        (problem) => wanted && setStatus({ id: cameraId, error: problem.message })
      );
      return () => {
        wanted = false;
      };
    },
    [apiBase, cameraId]
  );
  useEffect(() => load(ptzStatus), [load]);

  const stop = useCallback(() => {
    if (!held.current) return;
    held.current = null;
    clearInterval(timer.current);
    timer.current = null;
    setActive(null);
    // keepalive: the request still goes out if the page is closing.
    ptzStop(apiBase, cameraId, { keepalive: true }).catch((problem) => setError(problem.message));
  }, [apiBase, cameraId]);

  const start = (name) => {
    if (held.current === name) return;
    held.current = name;
    setActive(name);
    setError("");
    navigator.vibrate?.(10);
    const tick = () => {
      // Skip a turn rather than queue requests behind a slow camera.
      if (inFlight.current || held.current !== name) return;
      inFlight.current = true;
      const amount = speedRef.current;
      const move = Object.fromEntries(
        Object.entries(MOVES[name]).map(([axis, sign]) => [axis, sign * amount])
      );
      ptzMove(apiBase, cameraId, move)
        .catch((problem) => {
          setError(problem.message);
          if (held.current === name) stop();
        })
        .finally(() => {
          inFlight.current = false;
        });
    };
    clearInterval(timer.current);
    timer.current = setInterval(tick, REPEAT_EVERY_MS);
    tick();
  };

  // Never leave it moving: stop when the page loses focus, is hidden or
  // closed, and when the pad goes away.
  useEffect(() => {
    const leave = () => stop();
    const hide = () => {
      if (document.visibilityState === "hidden") stop();
    };
    window.addEventListener("blur", leave);
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hide);
      stop();
    };
  }, [stop]);

  const chooseSpeed = (key) => {
    setSpeed(key);
    speedRef.current = speedValue(key);
    try {
      localStorage.setItem(SPEED_KEY, key);
    } catch {
      // Private browsing: just not remembered.
    }
  };

  const goHome = () => {
    setError("");
    ptzHome(apiBase, cameraId).catch((problem) => setError(problem.message));
  };

  const current = status?.id === cameraId ? status : null;
  const can = current?.data;
  if (!can?.ptz) {
    if (quiet) return null;
    if (!current) return <p className="ptz-note">Asking the camera whether it can move…</p>;
    return (
      <p className="ptz-note" role="status">
        {current.error || can.message || "This camera can't move."}{" "}
        <button type="button" className="ptz-note__retry" onClick={() => {
            setStatus(null);
            load(ptzCheck);
          }}>
          Check again
        </button>
      </p>
    );
  }

  const holdProps = (name) => ({
    type: "button",
    "data-move": name,
    "data-pressed": active === name ? "" : undefined,
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Not every browser can; release is still caught below.
      }
      start(name);
    },
    onPointerUp: () => stop(),
    onPointerCancel: () => stop(),
    onLostPointerCapture: () => stop(),
    onContextMenu: (event) => event.preventDefault(),
  });

  // Arrow keys (and + / -) anywhere in the controls; Space or Enter on a
  // focused button holds that button.
  const keyMove = (event) => {
    const name =
      KEYS[event.key] ||
      (event.key === " " || event.key === "Enter" ? event.target.dataset?.move : null);
    if (!name) return null;
    return (name === "in" || name === "out" ? can.zoom : can.panTilt) ? name : null;
  };
  const onKeyDown = (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const name = keyMove(event);
    if (!name) return;
    event.preventDefault();
    if (!event.repeat) start(name);
  };
  const onKeyUp = (event) => {
    if (keyMove(event) === held.current) stop();
  };
  const onBlur = (event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) stop();
  };

  return (
    <div className="ptz">
      <div
        className="ptz__controls"
        role="group"
        aria-label="Move the camera"
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onBlur={onBlur}
      >
        {can.panTilt && (
          <div
            className="ptz__pad"
            tabIndex={0}
            role="group"
            aria-label="Pan and tilt: hold an arrow key to move"
          >
            {ARROWS.map(({ key, label, icon }) => (
              <button
                key={key}
                {...holdProps(key)}
                tabIndex={-1}
                aria-label={label}
                className={`ptz__key ptz__arrow ptz__arrow--${key}`}
              >
                {icon}
              </button>
            ))}
            {can.home ? (
              <button
                type="button"
                className="ptz__key ptz__hub ptz__hub--home"
                aria-label="Home position"
                title="Home position"
                onClick={goHome}
              >
                <HomeRounded />
              </button>
            ) : (
              <span className="ptz__hub" aria-hidden="true" />
            )}
          </div>
        )}
        {can.zoom && (
          <div className="ptz__zoom" role="group" aria-label="Zoom">
            <button {...holdProps("in")} aria-label="Zoom in" className="ptz__key">
              <AddRounded />
            </button>
            <button {...holdProps("out")} aria-label="Zoom out" className="ptz__key">
              <RemoveRounded />
            </button>
          </div>
        )}
      </div>
      <div className="ptz__speed" role="radiogroup" aria-label="Speed">
        {SPEEDS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={speed === key}
            className="ptz__speed-choice"
            onClick={() => chooseSpeed(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {error && (
        <p className="ptz__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export default PtzPad;
