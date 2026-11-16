import React, { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Snackbar,
  TextField,
} from "@mui/material";
import {
  ArrowBackRounded,
  CloseRounded,
  DeleteOutlineRounded,
  DownloadRounded,
  EditRounded,
  ExpandMoreRounded,
  IosShareRounded,
  PlayArrowRounded,
  QrCode2Rounded,
  VideocamRounded,
} from "@mui/icons-material";
import PageHeader from "../Components/PageHeader";
import QrCode from "../lib/QrCode";
import { useServer } from "../context/ServerContext";
import { useCameras } from "../cameras/useCameras";
import CameraManager from "../cameras/CameraManager";
import { clipFileURL, clipPageURL, clipsApi, saveCameraClip } from "./api";
import { useClips } from "./useClips";
import { useNow } from "./useNow";
import { clipDetails, formatBytes } from "./describe";
import "../pages/SettingsPage.css";
import "../pages/StatusPage.css";
import "../Components/remote/tvControls.css";
import "./clips.css";

const CAMERA_LENGTHS = [15, 30, 60];

// "Save the last 30 s" for every camera the Pi keeps recording.
function CameraSaver({ cameras, onSaved, onManage }) {
  const { apiBase } = useServer();
  const [busy, setBusy] = useState(null); // { id, seconds } while saving
  const [error, setError] = useState("");
  const recording = (cameras ?? []).filter((camera) => camera.recording);

  const save = async (camera, seconds) => {
    setError("");
    setBusy({ id: camera.id, seconds });
    try {
      onSaved(await saveCameraClip(apiBase, camera.id, seconds));
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="st-section" aria-labelledby="clips-cameras">
      <h2 className="st-section__heading" id="clips-cameras">
        Save from a camera
      </h2>
      <div className="st-card">
        {recording.map((camera) => (
          <div className="clip-cam" key={camera.id}>
            <div className="clip-cam__name">
              <VideocamRounded fontSize="small" aria-hidden="true" />
              <span>{camera.name}</span>
            </div>
            <div className="clip-cam__buttons" role="group" aria-label={`Save from ${camera.name}`}>
              {CAMERA_LENGTHS.map((seconds) => {
                const saving = busy?.id === camera.id && busy.seconds === seconds;
                return (
                  <Button
                    key={seconds}
                    variant="outlined"
                    disabled={Boolean(busy)}
                    onClick={() => save(camera, seconds)}
                    startIcon={saving ? <CircularProgress size={14} color="inherit" /> : null}
                  >
                    {saving ? "Saving…" : `Last ${seconds} s`}
                  </Button>
                );
              })}
            </div>
          </div>
        ))}
        <div className="clip-cam clip-cam--hint">
          <p className="tvc-hint">
            {cameras === null
              ? "Looking for cameras…"
              : recording.length
                ? "Saves what the camera just saw, even if no TV was showing it."
                : "No camera is being kept on the Pi. Turn on “Keep recording on the Pi” for a camera, then what it just saw can be saved here."}
          </p>
          <Button size="small" onClick={onManage}>
            Cameras
          </Button>
        </div>
      </div>
      {error && (
        <Alert severity="error" className="clip-alert" onClose={() => setError("")}>
          {error}
        </Alert>
      )}
    </section>
  );
}

// One clip: a row that opens into the player and its buttons.
function ClipItem({ clip, open, now, onToggle, onShare, onQr, onNotice, onDeleted }) {
  const { apiBase } = useServer();
  const [mode, setMode] = useState(null); // null | "rename" | "delete"
  const [name, setName] = useState(clip.name);
  const [error, setError] = useState("");
  const [unplayable, setUnplayable] = useState(false);
  const item = useRef(null);
  const path = `/${encodeURIComponent(clip.id)}`;

  // Opened from a link or just saved, or its rename/delete question came
  // up: bring it into view.
  useEffect(() => {
    if (open) item.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, mode]);

  const act = async (fn, done) => {
    setError("");
    try {
      await fn();
      setMode(null);
      onNotice(done);
    } catch (problem) {
      setError(problem.message);
    }
  };

  return (
    <li className={`clip${open ? " clip--open" : ""}`} ref={item}>
      <button type="button" className="clip__head" aria-expanded={open} onClick={onToggle}>
        <span className="clip__play" aria-hidden="true">
          <PlayArrowRounded />
        </span>
        <span className="clip__text">
          <span className="clip__name">{clip.name}</span>
          <span className="clip__meta">{clipDetails(clip, now)}</span>
        </span>
        <ExpandMoreRounded className="clip__chevron" aria-hidden="true" />
      </button>

      {open && (
        <div className="clip__body">
          {/* preload="metadata": only the clip being opened is fetched. */}
          <video
            className="clip__video"
            src={clipFileURL(apiBase, clip.id)}
            controls
            playsInline
            autoPlay
            preload="metadata"
            onError={() => setUnplayable(true)}
          />
          {unplayable && (
            <Alert severity="warning">
              This phone can&apos;t play this clip here (some cameras record H.265, which not
              every browser plays). Download it to watch it in another app.
            </Alert>
          )}
          <div className="clip__actions">
            <Button
              component="a"
              href={clipFileURL(apiBase, clip.id, { download: true })}
              download
              startIcon={<DownloadRounded />}
            >
              Download
            </Button>
            <Button startIcon={<IosShareRounded />} onClick={() => onShare(clip)}>
              Share
            </Button>
            <Button startIcon={<QrCode2Rounded />} onClick={() => onQr(clip)}>
              QR code
            </Button>
            <Button
              startIcon={<EditRounded />}
              onClick={() => {
                setName(clip.name);
                setMode(mode === "rename" ? null : "rename");
              }}
            >
              Rename
            </Button>
            <Button
              color="error"
              startIcon={<DeleteOutlineRounded />}
              onClick={() => setMode(mode === "delete" ? null : "delete")}
            >
              Delete
            </Button>
          </div>

          {mode === "rename" && (
            <form
              className="clip__form"
              onSubmit={(event) => {
                event.preventDefault();
                act(
                  () => clipsApi(apiBase, path, { method: "PATCH", body: { name: name.trim() } }),
                  "Renamed."
                );
              }}
            >
              <TextField
                size="small"
                label="Name"
                autoFocus
                fullWidth
                value={name}
                onChange={(event) => setName(event.target.value.slice(0, 80))}
              />
              <Button onClick={() => setMode(null)}>Cancel</Button>
              <Button type="submit" variant="contained" disabled={!name.trim()}>
                Save
              </Button>
            </form>
          )}
          {mode === "delete" && (
            <div className="clip__form">
              <span className="clip__ask">Delete this clip from the Pi?</span>
              <Button onClick={() => setMode(null)}>Keep</Button>
              <Button
                color="error"
                variant="contained"
                onClick={() =>
                  act(async () => {
                    await clipsApi(apiBase, path, { method: "DELETE" });
                    onDeleted();
                  }, "Clip deleted.")
                }
              >
                Delete
              </Button>
            </div>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </div>
      )}
    </li>
  );
}

// A QR code for the clip's link, for an athlete to scan off the coach's
// phone. The link itself is shown too, for when it can't be copied.
function QrDialog({ clip, onClose }) {
  const link = clipPageURL(clip.id);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle className="tvc-dialog-title">
        Scan to watch
        <IconButton aria-label="Close" onClick={onClose}>
          <CloseRounded />
        </IconButton>
      </DialogTitle>
      <DialogContent className="clip-qr">
        <QrCode text={link} size={240} label={`QR code for the clip ${clip.name}`} />
        <div className="clip-qr__name">{clip.name}</div>
        <p className="tvc-hint">
          Point a phone&apos;s camera at the code. The phone has to be on the same Wi-Fi as TV
          Hub. From there the clip can be watched and downloaded.
        </p>
        <code className="clip-qr__link">{link}</code>
      </DialogContent>
    </Dialog>
  );
}

// The clips kept on the Pi: play, download, share, rename and delete them,
// and save a new one from a camera. Reached from Settings; /clips?clip=<id>
// opens straight on one clip, playing.
function ClipsPage() {
  const { clips, usedBytes, maxBytes, error } = useClips();
  const cameras = useCameras();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const linkedId = params.get("clip");
  const [qrClip, setQrClip] = useState(null);
  const [notice, setNotice] = useState("");
  const [managing, setManaging] = useState(false);

  // The open clip lives in the address, so the page can be reloaded,
  // bookmarked or sent to someone as it is.
  const open = (id) => setParams(id ? { clip: id } : {}, { replace: true });

  const copyLink = async (clip) => {
    try {
      await navigator.clipboard.writeText(clipPageURL(clip.id));
      setNotice("Link copied.");
    } catch {
      // No clipboard here: show the link (and its QR code) instead.
      setQrClip(clip);
    }
  };

  const share = async (clip) => {
    if (!navigator.share) {
      copyLink(clip);
      return;
    }
    try {
      await navigator.share({ title: clip.name, url: clipPageURL(clip.id) });
    } catch (problem) {
      // AbortError: the share sheet was closed, which isn't a failure.
      if (problem.name !== "AbortError") copyLink(clip);
    }
  };

  const saved = (clip) => {
    open(clip.id);
    const made = clip.removed.length
      ? `Saved. The ${clip.removed.length === 1 ? "oldest clip was" : `${clip.removed.length} oldest clips were`} deleted to make room.`
      : "Saved.";
    setNotice(clip.note ? `${made} ${clip.note}` : made);
  };

  const missing = clips !== null && !error && linkedId && !clips.some((clip) => clip.id === linkedId);
  const saver = (
    <CameraSaver cameras={cameras.cameras} onSaved={saved} onManage={() => setManaging(true)} />
  );
  const saveFirst = (cameras.cameras ?? []).some((camera) => camera.recording);
  const full = maxBytes > 0 ? Math.min(100, (usedBytes / maxBytes) * 100) : 0;

  return (
    <div className="st-page">
      <PageHeader title="Clips" />

      <main className="st-body sys-body">
        <Link to="/settings" className="sys-back">
          <ArrowBackRounded fontSize="small" />
          Settings
        </Link>

        {error && (
          <div className="sys-notice" role="alert">
            {error}
          </div>
        )}
        {missing && (
          <div className="sys-notice" role="alert">
            That clip isn&apos;t on the Pi any more. It was deleted, or made room for newer ones.
          </div>
        )}

        {/* Saving comes first once a camera is set up for it; until then
            the hint about it waits below the clips. */}
        {saveFirst && saver}

        <section className="st-section" aria-labelledby="clips-saved">
          <h2 className="st-section__heading" id="clips-saved">
            Saved clips
          </h2>
          {clips === null ? (
            <div className="st-card sys-empty">Loading…</div>
          ) : clips.length === 0 ? (
            <div className="st-card sys-empty">
              Nothing saved yet. Clips saved from a replay or from a camera are kept here, on the
              Pi, for every phone to watch.
            </div>
          ) : (
            <ul className="st-card clip-list">
              {clips.map((clip) => (
                <ClipItem
                  key={clip.id}
                  clip={clip}
                  open={clip.id === linkedId}
                  now={now}
                  onToggle={() => open(clip.id === linkedId ? null : clip.id)}
                  onShare={share}
                  onQr={setQrClip}
                  onNotice={setNotice}
                  onDeleted={() => open(null)}
                />
              ))}
            </ul>
          )}
          {clips !== null && maxBytes > 0 && (
            <div className="clip-storage">
              <LinearProgress
                variant="determinate"
                value={full}
                aria-label="Space used by clips"
              />
              <p>
                {formatBytes(usedBytes)} of {formatBytes(maxBytes)} used. When it&apos;s full,
                the oldest clips are deleted to make room, so download the ones worth keeping.
              </p>
            </div>
          )}
        </section>

        {!saveFirst && saver}
      </main>

      {managing && (
        <CameraManager
          cameras={cameras.cameras ?? []}
          ffmpeg={cameras.ffmpeg}
          onChanged={cameras.reload}
          onClose={() => setManaging(false)}
        />
      )}
      {qrClip && <QrDialog clip={qrClip} onClose={() => setQrClip(null)} />}
      <Snackbar
        open={Boolean(notice)}
        message={notice}
        autoHideDuration={4000}
        onClose={() => setNotice("")}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        className="st-snackbar"
      />
    </div>
  );
}

export default ClipsPage;
