import React, { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  CloseFullscreenRounded,
  OpenInFullRounded,
  PictureInPictureAltRounded,
  StopRounded,
} from "@mui/icons-material";
import { useBroadcast } from "./liveStatus";
import { pipSupported, togglePip, usePipActive, closePip } from "../lib/pip";
import "./BroadcastMini.css";

const SIDE_KEY = "broadcast.miniSide";
const SMALL_KEY = "broadcast.miniSmall";

function readSmall() {
  try {
    return localStorage.getItem(SMALL_KEY) === "1";
  } catch {
    return false;
  }
}

function readSide() {
  try {
    return localStorage.getItem(SIDE_KEY) === "left" ? "left" : "right";
  } catch {
    return "right";
  }
}

// While broadcasting and on another tab: a small live preview above the
// nav bar. Tap to go back, PiP to float it over other apps, stop to end.
// Drag it sideways to move it to the other corner.
function BroadcastMini() {
  const { live, stream, label, stop } = useBroadcast();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const videoRef = useRef(null);
  const [video, setVideo] = useState(null); // for PiP status
  const attachVideo = useCallback((element) => {
    videoRef.current = element;
    setVideo(element);
  }, []);
  const [confirmStop, setConfirmStop] = useState(false);
  const [side, setSide] = useState(readSide);
  // Shrunk to a small bubble, so it doesn't cover the remote's keys.
  const [small, setSmall] = useState(readSmall);
  const dragRef = useRef(null);
  const pipActive = usePipActive(video);
  const hidden =
    !live || pathname.startsWith("/broadcast") || pathname.startsWith("/watch");

  useEffect(() => {
    const element = videoRef.current;
    if (element && element.srcObject !== stream) element.srcObject = stream;
  }, [video, stream]);

  // Leaving the broadcast ends PiP too.
  useEffect(() => {
    if (!live) closePip();
  }, [live]);

  useEffect(() => {
    if (!confirmStop) return undefined;
    const timer = setTimeout(() => setConfirmStop(false), 3000);
    return () => clearTimeout(timer);
  }, [confirmStop]);

  if (!live) return null;

  const moveTo = (next) => {
    setSide(next);
    try {
      localStorage.setItem(SIDE_KEY, next);
    } catch {
      // Not remembered.
    }
  };

  const toggleSmall = () => {
    const next = !small;
    setSmall(next);
    try {
      localStorage.setItem(SMALL_KEY, next ? "1" : "0");
    } catch {
      // Not remembered.
    }
  };

  const onPointerDown = (event) => {
    dragRef.current = { x: event.clientX, moved: false };
  };
  const onPointerUp = (event) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    const dx = event.clientX - drag.x;
    if (Math.abs(dx) > 40) {
      moveTo(dx < 0 ? "left" : "right");
      return;
    }
    if (small) toggleSmall();
    else navigate("/broadcast");
  };

  return (
    <div
      className={`bcmini bcmini--${side}${small ? " bcmini--small" : ""}${
        hidden ? " bcmini--hidden" : ""
      }`}
      aria-hidden={hidden || undefined}
    >
      <div
        className="bcmini__view"
        role="button"
        tabIndex={hidden ? -1 : 0}
        aria-label={small ? "Show the broadcast preview" : "Back to the broadcast"}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          dragRef.current = null;
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          if (small) toggleSmall();
          else navigate("/broadcast");
        }}
      >
        <video
          ref={attachVideo}
          className="bcmini__video"
          autoPlay
          muted
          playsInline
        />
        {pipActive && <div className="bcmini__pip-note">Playing in picture-in-picture</div>}
        <span className="bcmini__label">
          <span className="bcmini__dot" aria-hidden="true" />
          <span className="bcmini__text">{label}</span>
        </span>
        <OpenInFullRounded className="bcmini__open" fontSize="small" aria-hidden="true" />
      </div>
      <div className="bcmini__actions">
        <button
          type="button"
          className="bcmini__btn"
          aria-label="Make the preview small"
          tabIndex={hidden ? -1 : 0}
          onClick={toggleSmall}
        >
          <CloseFullscreenRounded fontSize="small" />
        </button>
        {pipSupported() && (
          <button
            type="button"
            className={`bcmini__btn${pipActive ? " bcmini__btn--on" : ""}`}
            aria-label={pipActive ? "Close picture-in-picture" : "Picture-in-picture"}
            tabIndex={hidden ? -1 : 0}
            onClick={() => togglePip(videoRef.current).catch(() => {})}
          >
            <PictureInPictureAltRounded fontSize="small" />
          </button>
        )}
        <button
          type="button"
          className={`bcmini__btn bcmini__btn--stop${confirmStop ? " bcmini__btn--confirm" : ""}`}
          aria-label={confirmStop ? "Tap again to stop broadcasting" : "Stop broadcasting"}
          tabIndex={hidden ? -1 : 0}
          onClick={() => {
            if (confirmStop) {
              setConfirmStop(false);
              stop?.();
            } else setConfirmStop(true);
          }}
        >
          <StopRounded fontSize="small" />
          {confirmStop && <span>Stop?</span>}
        </button>
      </div>
    </div>
  );
}

export default BroadcastMini;
