import React from "react";
import { Dialog, DialogContent, DialogTitle, IconButton, useMediaQuery } from "@mui/material";
import { CloseRounded, MovieRounded } from "@mui/icons-material";
import { useClips } from "./useClips";
import { useNow } from "./useNow";
import { clipDetails } from "./describe";
import "../Components/remote/tvControls.css";
import "./clips.css";

// The list inside the dialog; only mounted while it is open, so the clips
// are fetched then and not before.
function ClipChoices({ onPick, selectedId }) {
  const { clips, error } = useClips();
  const now = useNow();
  if (clips === null) return <p className="tvc-hint">Loading…</p>;
  if (error && clips.length === 0) return <p className="tvc-hint">{error}</p>;
  if (clips.length === 0) {
    return (
      <p className="tvc-hint">
        No clips saved on the Pi yet. They are listed on the Clips page (Settings, then Saved
        clips).
      </p>
    );
  }
  return (
    <ul className="clip-pick">
      {clips.map((clip) => (
        <li key={clip.id}>
          <button
            type="button"
            className={`clip-pick__item${clip.id === selectedId ? " clip-pick__item--on" : ""}`}
            aria-pressed={clip.id === selectedId}
            onClick={() => onPick(clip)}
          >
            <MovieRounded className="clip-pick__icon" aria-hidden="true" />
            <span className="clip-pick__text">
              <span className="clip-pick__name">{clip.name}</span>
              <span className="clip-pick__meta">{clipDetails(clip, now)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// A dialog listing the clips kept on the Pi, newest first.
//
//   open        whether it shows
//   onPick      called with the chosen clip ({ id, name, source, createdAt,
//               seconds, bytes, type }); play it with clipFileURL(apiBase,
//               clip.id). The caller closes the dialog.
//   onClose     called when it is dismissed without a choice
//   title       the heading (default "Choose a clip")
//   selectedId  the clip to show as the current choice, if any
function ClipPicker({ open, onPick, onClose, title = "Choose a clip", selectedId = null }) {
  const fullScreen = useMediaQuery("(max-width: 599px)");
  return (
    <Dialog open={open} onClose={onClose} fullScreen={fullScreen} fullWidth maxWidth="xs">
      <DialogTitle className="tvc-dialog-title">
        {title}
        <IconButton aria-label="Close" onClick={onClose}>
          <CloseRounded />
        </IconButton>
      </DialogTitle>
      <DialogContent className="tvc-manager">
        {open && <ClipChoices onPick={onPick} selectedId={selectedId} />}
      </DialogContent>
    </Dialog>
  );
}

export default ClipPicker;
