import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Switch,
  TextField,
  useMediaQuery,
} from "@mui/material";
import {
  CloseRounded,
  DeleteOutlineRounded,
  EditRounded,
  RadarRounded,
  VideocamRounded,
} from "@mui/icons-material";
import { useServer } from "../context/ServerContext";
import { camerasApi, ptzCheck, snapshotURL } from "./api";
import PtzPad from "./PtzPad";
import "../Components/remote/tvControls.css";
import "./cameras.css";
import "../clips/clips.css";

const noAutofill = { autoCapitalize: "off", autoCorrect: "off", spellCheck: false };

// What the camera's test found, in a sentence.
function testSummary(result) {
  const size = result.width && result.height ? `${result.width}×${result.height}` : "";
  const fps = result.fps ? `${result.fps} fps` : "";
  const what = [result.codec?.toUpperCase(), size, fps].filter(Boolean).join(" · ");
  return result.direct
    ? { tone: "success", text: `Working: ${what}. Passed straight on to the TVs.` }
    : {
        tone: "warning",
        text: `Working: ${what}. This isn't H.264, so the Pi has to re-encode it, which is heavy. Switch the camera to H.264 in its own settings if you can.`,
      };
}

function LoginFields({ value, onChange, keepHint }) {
  return (
    <>
      <TextField
        size="small"
        label="Camera user name"
        value={value.username}
        onChange={(event) => onChange({ ...value, username: event.target.value })}
        slotProps={{ htmlInput: { ...noAutofill, autoComplete: "off" } }}
      />
      <TextField
        size="small"
        type="password"
        label="Camera password"
        helperText={keepHint ? "Leave empty to keep the saved one." : undefined}
        value={value.password}
        onChange={(event) => onChange({ ...value, password: event.target.value })}
        slotProps={{ htmlInput: { autoComplete: "new-password" } }}
      />
    </>
  );
}

// What keeping a camera on the Pi is for and what it costs, in a sentence.
// `recorder` is the camera's recorder status once it is known.
function recordingHint(camera, recorder) {
  const minutes = camera.recordMinutes || 10;
  const what = `Keeps this camera's last ${minutes} minutes on the Pi, so a clip can be saved even when no TV was showing it.`;
  // Measured once there is enough to go by; a usual camera until then.
  const measured = recorder?.seconds >= 10 ? (recorder.bytes / recorder.seconds) * 60 : null;
  const perMinute = Math.max(1, Math.round((measured ?? 30 * 1024 * 1024) / (1024 * 1024)));
  const cost = measured
    ? `about ${perMinute} MB of disk per minute for this camera (${perMinute * minutes} MB in all)`
    : `about ${perMinute} MB of disk per minute for a usual camera (${perMinute * minutes} MB in all)`;
  return `${what} It costs a second connection to the camera and ${cost}.`;
}

function SavedCamera({ camera, onChanged }) {
  const { apiBase } = useServer();
  const [mode, setMode] = useState(null); // null | "edit" | "remove"
  const [form, setForm] = useState({ name: camera.name, url: "", username: "", password: "" });
  const [error, setError] = useState("");
  const [test, setTest] = useState(null); // null | "running" | { tone, text }
  const [shot, setShot] = useState({ version: 0, failed: false });
  const path = `/${encodeURIComponent(camera.id)}`;
  // Can it pan / tilt / zoom: null | "running" | { ptz, message } | { error }
  const [movement, setMovement] = useState(null);

  const checkMovement = async () => {
    if (movement && movement !== "running") return setMovement(null);
    setMovement("running");
    try {
      return setMovement(await ptzCheck(apiBase, camera.id));
    } catch (problem) {
      return setMovement({ error: problem.message });
    }
  };

  const [recordBusy, setRecordBusy] = useState(false);
  const [recorderStatus, setRecorderStatus] = useState(null);
  const recorder = camera.recording ? recorderStatus : null;

  // While the camera is kept on the Pi: how that is going (how much disk it
  // really uses, or why it isn't working).
  useEffect(() => {
    if (!camera.recording) return undefined;
    let stale = false;
    const check = () =>
      camerasApi(apiBase, `${path}/status`).then(
        (status) => {
          if (!stale) setRecorderStatus(status.recorder ?? null);
        },
        () => {}
      );
    const first = setTimeout(check, 0);
    const again = setInterval(check, 10_000);
    return () => {
      stale = true;
      clearTimeout(first);
      clearInterval(again);
    };
  }, [apiBase, path, camera.recording]);

  const setRecording = async (on) => {
    setError("");
    setRecordBusy(true);
    try {
      await camerasApi(apiBase, path, { method: "PATCH", body: { record: on } });
      setRecorderStatus(null);
      onChanged();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setRecordBusy(false);
    }
  };

  const runTest = async () => {
    setTest("running");
    try {
      setTest(testSummary(await camerasApi(apiBase, `${path}/test`, { method: "POST" })));
      setShot((current) => ({ version: current.version + 1, failed: false }));
    } catch (problem) {
      setTest({ tone: "error", text: problem.message });
    }
  };

  const act = async (fn) => {
    setError("");
    try {
      await fn();
      onChanged();
      setMode(null);
    } catch (problem) {
      setError(problem.message);
    }
  };

  const save = () =>
    act(async () => {
      const body = { name: form.name };
      if (form.url.trim()) body.url = form.url.trim();
      if (form.username.trim()) {
        body.username = form.username.trim();
        body.password = form.password;
      }
      await camerasApi(apiBase, path, { method: "PATCH", body });
      setTest(null);
      setMovement(null);
      setShot((current) => ({ version: current.version + 1, failed: false }));
    });

  return (
    <li className="tvc-saved">
      <div className="tvc-saved__row">
        <div className="cam-thumb">
          {shot.failed ? (
            <VideocamRounded />
          ) : (
            <img
              src={snapshotURL(apiBase, camera.id, shot.version)}
              alt=""
              loading="lazy"
              onError={() => setShot((current) => ({ ...current, failed: true }))}
            />
          )}
        </div>
        <div className="tvc-saved__text">
          <div className="tvc-saved__name">{camera.name}</div>
          <div className="tvc-saved__meta">
            {camera.host}
            {camera.hasLogin ? " · login saved" : ""}
          </div>
        </div>
      </div>
      <div className="cam-actions">
        <Button size="small" onClick={runTest} disabled={test === "running"}>
          {test === "running" ? "Testing…" : "Test"}
        </Button>
        <Button size="small" onClick={checkMovement} disabled={movement === "running"}>
          {movement === "running" ? "Asking…" : "Move"}
        </Button>
        <Button
          size="small"
          startIcon={<EditRounded fontSize="small" />}
          onClick={() => setMode(mode === "edit" ? null : "edit")}
        >
          Edit
        </Button>
        <Button
          size="small"
          color="error"
          startIcon={<DeleteOutlineRounded fontSize="small" />}
          onClick={() => setMode(mode === "remove" ? null : "remove")}
        >
          Remove
        </Button>
      </div>
      <div className="cam-record">
        <div className="cam-record__text">
          <div className="cam-record__title" id={`cam-record-${camera.id}`}>
            Keep recording on the Pi
          </div>
          <p className="cam-record__hint">{recordingHint(camera, recorder)}</p>
        </div>
        <Switch
          checked={camera.recording === true}
          disabled={recordBusy}
          onChange={(event) => setRecording(event.target.checked)}
          slotProps={{ input: { "aria-labelledby": `cam-record-${camera.id}` } }}
        />
      </div>
      {recorder?.error && (
        <Alert severity="warning">Not recording right now: {recorder.error}</Alert>
      )}
      {test && test !== "running" && <Alert severity={test.tone}>{test.text}</Alert>}
      {movement && movement !== "running" && (
        <div className="cam-movement">
          {movement.ptz ? (
            <>
              <p className="tvc-hint">
                This camera can be moved. Hold a button to try it; it stops when you let go.
              </p>
              <PtzPad cameraId={camera.id} />
            </>
          ) : (
            <Alert severity={movement.error ? "error" : "info"}>
              {movement.error || movement.message || "This camera can't move."}
            </Alert>
          )}
        </div>
      )}
      {mode === "edit" && (
        <div className="tvc-saved__form">
          <TextField
            size="small"
            label="Name"
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value.slice(0, 40) })}
          />
          <TextField
            size="small"
            label="New address (optional)"
            placeholder="rtsp://…"
            value={form.url}
            onChange={(event) => setForm({ ...form, url: event.target.value })}
            slotProps={{ htmlInput: { ...noAutofill, inputMode: "url" } }}
          />
          <LoginFields value={form} onChange={setForm} keepHint={camera.hasLogin} />
          <div className="tvc-saved__form--row">
            <Button onClick={() => setMode(null)}>Cancel</Button>
            <Button variant="contained" disabled={!form.name.trim()} onClick={save}>
              Save
            </Button>
          </div>
        </div>
      )}
      {mode === "remove" && (
        <div className="tvc-saved__form tvc-saved__form--row">
          <span>Remove this camera?</span>
          <Button onClick={() => setMode(null)}>Keep</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => act(() => camerasApi(apiBase, path, { method: "DELETE" }))}
          >
            Remove
          </Button>
        </div>
      )}
      {error && <Alert severity="error">{error}</Alert>}
    </li>
  );
}

// A camera the scan found: it needs the camera's login before TV Hub can
// ask it for its stream address.
function FoundCamera({ device, onAdded }) {
  const { apiBase } = useServer();
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState({ username: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const add = async () => {
    setBusy(true);
    setError("");
    try {
      await camerasApi(apiBase, "", {
        method: "POST",
        body: { service: device.service, name: device.name, ...login },
      });
      onAdded(device.host);
      setOpen(false);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="tvc-saved">
      <div className="tvc-saved__row">
        <VideocamRounded className="tvc-saved__icon" />
        <div className="tvc-saved__text">
          <div className="tvc-saved__name">{device.name}</div>
          <div className="tvc-saved__meta">
            {device.host}
            {device.model ? ` · ${device.model}` : ""}
          </div>
        </div>
        {device.added ? (
          <span className="tvc-tag tvc-tag--ok">Added</span>
        ) : (
          <Button size="small" variant="contained" onClick={() => setOpen(!open)}>
            Add
          </Button>
        )}
      </div>
      {open && !device.added && (
        <div className="tvc-saved__form">
          <LoginFields value={login} onChange={setLogin} />
          <div className="tvc-saved__form--row">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="contained" disabled={busy} onClick={add}>
              {busy ? "Asking the camera…" : "Add camera"}
            </Button>
          </div>
          {error && <Alert severity="error">{error}</Alert>}
        </div>
      )}
    </li>
  );
}

// Add, test and remove network cameras. `cameras` and `ffmpeg` come from
// useCameras(), which refreshes by itself when anything changes.
function CameraManager({ cameras, ffmpeg, onChanged, onClose }) {
  const { apiBase } = useServer();
  const fullScreen = useMediaQuery("(max-width: 599px)");
  const [scan, setScan] = useState({ running: false, found: null, error: "" });
  const [manual, setManual] = useState({ name: "", url: "", username: "", password: "" });
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const runScan = useCallback(() => {
    setScan({ running: true, found: null, error: "" });
    camerasApi(apiBase, "/discover", { method: "POST" })
      .then(({ found }) => setScan({ running: false, found, error: "" }))
      .catch((problem) => setScan({ running: false, found: null, error: problem.message }));
  }, [apiBase]);

  // Scans once on open.
  useEffect(() => {
    const id = setTimeout(runScan, 0);
    return () => clearTimeout(id);
  }, [runScan]);

  const addManual = async () => {
    setError("");
    setAdding(true);
    try {
      await camerasApi(apiBase, "", {
        method: "POST",
        body: {
          name: manual.name.trim(),
          url: manual.url.trim(),
          username: manual.username.trim(),
          password: manual.password,
        },
      });
      onChanged();
      setManual({ name: "", url: "", username: "", password: "" });
    } catch (problem) {
      setError(problem.message);
    } finally {
      setAdding(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullScreen={fullScreen} fullWidth maxWidth="sm">
      <DialogTitle className="tvc-dialog-title">
        Cameras
        <IconButton aria-label="Close" onClick={onClose}>
          <CloseRounded />
        </IconButton>
      </DialogTitle>
      <DialogContent className="tvc-manager">
        {!ffmpeg && (
          <Alert severity="warning">
            The Pi needs ffmpeg to show cameras. On the Pi, run{" "}
            <code>sudo apt install -y ffmpeg</code> and restart TV Hub.
          </Alert>
        )}

        <section className="tvc-section">
          <h3>Your cameras</h3>
          {cameras.length === 0 && <p className="tvc-hint">None yet.</p>}
          <ul className="tvc-found">
            {cameras.map((camera) => (
              <SavedCamera key={camera.id} camera={camera} onChanged={onChanged} />
            ))}
          </ul>
        </section>

        <section className="tvc-section">
          <div className="tvc-section__head">
            <h3>On this network</h3>
            <Button
              size="small"
              startIcon={scan.running ? <CircularProgress size={14} /> : <RadarRounded />}
              onClick={runScan}
              disabled={scan.running}
            >
              {scan.running ? "Looking…" : "Scan again"}
            </Button>
          </div>
          {scan.error && <Alert severity="error">{scan.error}</Alert>}
          {scan.found?.length === 0 && (
            <p className="tvc-hint">
              No cameras answered. Some need ONVIF turned on in their own
              settings before they can be found; any camera can be added by
              its address below.
            </p>
          )}
          <ul className="tvc-found">
            {scan.found?.map((device) => (
              <FoundCamera
                key={device.host}
                device={device}
                onAdded={(host) => {
                  onChanged();
                  setScan((current) => ({
                    ...current,
                    found: current.found?.map((entry) =>
                      entry.host === host ? { ...entry, added: true } : entry
                    ),
                  }));
                }}
              />
            ))}
          </ul>
        </section>

        <section className="tvc-section">
          <h3>Add by address</h3>
          <p className="tvc-hint">
            The camera&apos;s RTSP address is in its manual or app, and looks
            like <code>rtsp://192.168.1.50:554/stream1</code>. The part after
            the IP address differs by brand.
          </p>
          <div className="tvc-manual">
            <TextField
              size="small"
              label="Name"
              placeholder="e.g. Mat 1"
              value={manual.name}
              onChange={(event) => setManual({ ...manual, name: event.target.value.slice(0, 40) })}
            />
            <TextField
              size="small"
              label="RTSP address"
              placeholder="rtsp://192.168.1.50:554/stream1"
              value={manual.url}
              onChange={(event) => setManual({ ...manual, url: event.target.value })}
              slotProps={{ htmlInput: { ...noAutofill, inputMode: "url" } }}
            />
            <LoginFields value={manual} onChange={setManual} />
            <Button
              variant="contained"
              disabled={!manual.url.trim() || adding}
              onClick={addManual}
            >
              Add camera
            </Button>
          </div>
          {error && <Alert severity="error">{error}</Alert>}
        </section>
      </DialogContent>
    </Dialog>
  );
}

export default CameraManager;
