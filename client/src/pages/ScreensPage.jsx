import React, { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Slider,
  Snackbar,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "@mui/material";
import {
  EditRounded,
  PlayCircleOutlineRounded,
  Forward10Rounded,
  LinkOffRounded,
  PauseRounded,
  PlayArrowRounded,
  RemoveRounded,
  AddRounded,
  Replay10Rounded,
  TvRounded,
  VideocamRounded,
  DrawRounded,
  SkipNextRounded,
  SkipPreviousRounded,
} from "@mui/icons-material";
import PageHeader from "../Components/PageHeader";
import { useScreens } from "../screens/useScreens";
import { useChannels } from "../hooks/useChannels";
import { CHANNELS } from "../webrtc";
import { formatDelay, formatTime } from "../lib/format";
import {
  BUFFER_OPTIONS,
  DELAY_OPTIONS,
  MAX_DELAY_SECONDS,
  SPEEDS,
  speedLabel,
} from "../replay/limits";
import OverlayControls from "../screens/OverlayControls";
import DrawPad from "../screens/DrawPad";
import { ClipPicker } from "../clips";
import CameraManager from "../cameras/CameraManager";
import PtzPad from "../cameras/PtzPad";
import { useCameras } from "../cameras/useCameras";
import { netCameraId, netSource } from "../cameras/api";
import { MAX_TILES, channelSource, sourceLabel } from "../watch/sources";
import "./ScreensPage.css";
import "../cameras/cameras.css";

const PAIR_ERRORS = {
  "wrong-code": "That's not the code on this TV. Check the top-right corner.",
  locked: "Too many tries from this phone. Wait a few minutes and try again.",
  "no-answer": "The TV didn't answer. Is its Watch screen still open?",
};

// One line saying what the TV is showing right now.
function describe(state) {
  if (!state || !state.status) return "Starting…";
  if (state.tiles?.length >= 2) return `Multi-view · ${state.tiles.length} pictures, live`;
  if (state.source === "camera") return "Showing the IP camera";
  const fromCamera = state.source === "picam" || Boolean(netCameraId(state.source));
  let channel = `Channel ${state.channel}`;
  if (state.source === "picam") channel = "Pi camera";
  else if (fromCamera) channel = state.sourceName || "Camera";
  if (state.status === "idle") return `${channel} · stopped`;
  if (state.review) return `${channel} · showing the phone's Review`;
  if (state.status !== "watching") {
    return fromCamera
      ? `${channel} · starting`
      : `${channel} · waiting for a phone`;
  }
  if (state.mode === "replay" && state.delayActive) {
    if (state.delayBuilding) {
      return `${channel} · delay starts in ${Math.max(
        0,
        state.delaySetting - state.buffered
      )}s`;
    }
    return `${channel} · ${formatDelay(state.delaySetting)} behind live`;
  }
  if (state.mode === "replay") {
    return `${channel} · replay −${formatTime(state.behind)}${
      state.paused ? " (paused)" : ""
    }`;
  }
  return `${channel} · live`;
}

function ScreenPicker({ screens, linkedId, onPick }) {
  if (screens === null) {
    return <p className="sc-empty">Looking for TVs…</p>;
  }
  if (screens.length === 0) {
    return (
      <p className="sc-empty">
        No TVs found. Open <b>Watch</b> on the Pi&apos;s screen (or any TV
        browser) and it shows up here.
      </p>
    );
  }
  return (
    <ul className="sc-list">
      {screens.map((screen) => (
        <li key={screen.id}>
          <button
            type="button"
            className={`sc-list__item${
              screen.id === linkedId ? " sc-list__item--linked" : ""
            }`}
            onClick={() => onPick(screen.id)}
          >
            <span className="sc-list__icon" aria-hidden="true">
              <TvRounded />
            </span>
            <span className="sc-list__text">
              <span className="sc-list__name">{screen.name}</span>
              <span className="sc-list__hint">{describe(screen.state)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// Enter the code shown on the TV, once per phone and TV.
function PairDialog({ screen, onPair, onClose }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (code.length !== 4 || busy) return;
    setBusy(true);
    setError("");
    const result = await onPair(screen.id, code);
    setBusy(false);
    if (result.ok) onClose(true);
    else setError(PAIR_ERRORS[result.reason] ?? PAIR_ERRORS["no-answer"]);
  };

  return (
    <Dialog open onClose={() => onClose(false)} fullWidth maxWidth="xs">
      <DialogTitle>Pair with {screen.name}</DialogTitle>
      <DialogContent>
        <p className="sc-dialog-text">
          Enter the 4-digit code shown in the top-right corner of the TV.
        </p>
        <TextField
          autoFocus
          fullWidth
          margin="dense"
          label="Code"
          value={code}
          error={Boolean(error)}
          helperText={error || " "}
          slotProps={{
            htmlInput: {
              inputMode: "numeric",
              pattern: "[0-9]*",
              maxLength: 4,
              autoComplete: "one-time-code",
            },
          }}
          onChange={(event) =>
            setCode(event.target.value.replace(/\D/g, "").slice(0, 4))
          }
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={() => onClose(false)}>Cancel</Button>
        <Button
          variant="contained"
          disabled={code.length !== 4 || busy}
          onClick={submit}
        >
          Pair
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function RenameDialog({ open, name, onClose, onSave }) {
  const [value, setValue] = useState(name);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="xs"
    >
      <DialogTitle>Rename this TV</DialogTitle>
      <DialogContent>
        <TextField
          autoFocus
          fullWidth
          margin="dense"
          label="Name"
          placeholder="e.g. Floor TV"
          value={value}
          onChange={(event) => setValue(event.target.value.slice(0, 40))}
          onKeyDown={(event) => {
            if (event.key === "Enter" && value.trim()) onSave(value.trim());
          }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          disabled={!value.trim()}
          onClick={() => onSave(value.trim())}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// Controls for the linked TV: channel, delay and replay.
function ScreenControls({ screen, send, liveChannels, cameras }) {
  const state = screen.state ?? {};
  const [scrub, setScrub] = useState(null);
  const [pickingClip, setPickingClip] = useState(false);
  const watching = state.status === "watching";
  const tiles = state.tiles ?? [];
  const multi = tiles.length >= 2;
  const canReplay =
    state.source !== "camera" && state.supported !== false && !multi;
  // Everything the TV could put in a multi-view tile.
  const tileChoices = [
    ...CHANNELS.map(channelSource),
    ...(state.picamAvailable ? ["picam"] : []),
    ...cameras.map((camera) => netSource(camera.id)),
  ];
  const toggleTile = (key) =>
    send(
      "setTiles",
      tiles.includes(key) ? tiles.filter((entry) => entry !== key) : [...tiles, key]
    );
  const delay = state.delaySetting ?? 0;
  const replaying = state.mode === "replay";

  const setDelay = (seconds) =>
    send("setDelay", Math.max(0, Math.min(MAX_DELAY_SECONDS, seconds)));

  return (
    <>
      {state.status === "idle" && (
        <Button
          variant="contained"
          size="large"
          startIcon={<PlayCircleOutlineRounded />}
          onClick={() => send("start")}
        >
          Start watching on the TV
        </Button>
      )}

      <section className="sc-section" aria-labelledby="sc-channel">
        <h2 className="sc-heading" id="sc-channel">
          Show
        </h2>
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={
            multi || (state.source && state.source !== "phone")
              ? null
              : state.channel ?? null
          }
          onChange={(_, next) => next && send("setChannel", next)}
        >
          {CHANNELS.map((id) => (
            <ToggleButton key={id} value={id} className="sc-channel">
              {id}
              <span
                className={`sc-channel__dot${
                  liveChannels.has(id) ? " sc-channel__dot--live" : ""
                }`}
                aria-label={liveChannels.has(id) ? "live" : undefined}
              />
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        {(state.picamAvailable || state.cameraAvailable) && (
          <ToggleButtonGroup
            exclusive
            fullWidth
            value={multi || state.source === "phone" ? null : state.source ?? null}
            onChange={(_, next) => next && send("setSource", next)}
          >
            {state.picamAvailable && (
              <ToggleButton value="picam">Pi camera</ToggleButton>
            )}
            {state.cameraAvailable && (
              <ToggleButton value="camera">IP camera</ToggleButton>
            )}
          </ToggleButtonGroup>
        )}
        {cameras.length > 0 && (
          <div className="cam-choices" role="group" aria-label="Cameras">
            {cameras.map((camera) => (
              <ToggleButton
                key={camera.id}
                value={camera.id}
                selected={!multi && state.source === netSource(camera.id)}
                onChange={() => send("setSource", netSource(camera.id))}
              >
                <VideocamRounded fontSize="small" />
                <span>{camera.name}</span>
              </ToggleButton>
            ))}
          </div>
        )}
        <p className="sc-hint">
          Numbers are phone channels; a red dot means a phone is broadcasting
          on it.
        </p>
      </section>

      {/* Pan, tilt and zoom, when the TV is showing a camera that can move
          (the pad shows nothing for one that can't). */}
      {!multi && netCameraId(state.source) && (
        <PtzPad
          key={netCameraId(state.source)}
          cameraId={netCameraId(state.source)}
          quiet
        />
      )}

      {tileChoices.length >= 2 && (
        <section className="sc-section" aria-labelledby="sc-multi">
          <h2 className="sc-heading" id="sc-multi">
            Multi-view{" "}
            <span className="sc-heading__value">
              {multi ? `${tiles.length} pictures` : "Off"}
            </span>
          </h2>
          <div className="cam-choices" role="group" aria-label="Pictures to show side by side">
            {tileChoices.map((key) => (
              <ToggleButton
                key={key}
                value={key}
                selected={tiles.includes(key)}
                disabled={!tiles.includes(key) && tiles.length >= MAX_TILES}
                onChange={() => toggleTile(key)}
              >
                <span>{sourceLabel(key, cameras)}</span>
              </ToggleButton>
            ))}
          </div>
          <p className="sc-hint">
            {multi
              ? "Live only. Delay and replay come back with one picture."
              : `Pick 2 to ${MAX_TILES} to show them side by side on the TV.`}
          </p>
          {tiles.length > 0 && (
            <Button onClick={() => send("setTiles", [])}>Back to one picture</Button>
          )}
        </section>
      )}

      {canReplay && (
        <section className="sc-section" aria-labelledby="sc-delay">
          <h2 className="sc-heading" id="sc-delay">
            Delay <span className="sc-heading__value">{formatDelay(delay)}</span>
          </h2>
          <div className="sc-delay">
            <IconButton
              aria-label="5 seconds less delay"
              onClick={() => setDelay(delay - 5)}
              disabled={delay <= 0}
            >
              <RemoveRounded />
            </IconButton>
            <div className="sc-delay__presets">
              {DELAY_OPTIONS.map((seconds) => (
                <button
                  key={seconds}
                  type="button"
                  className={`sc-chip${
                    seconds === delay ? " sc-chip--active" : ""
                  }`}
                  onClick={() => setDelay(seconds)}
                >
                  {formatDelay(seconds)}
                </button>
              ))}
            </div>
            <IconButton
              aria-label="5 seconds more delay"
              onClick={() => setDelay(delay + 5)}
              disabled={delay >= MAX_DELAY_SECONDS}
            >
              <AddRounded />
            </IconButton>
          </div>
          <p className="sc-hint">
            The TV shows the broadcast this far behind live, so athletes can
            watch their routine right after they finish it.
          </p>
        </section>
      )}

      {canReplay && state.hasReplay && (
        <section className="sc-section" aria-labelledby="sc-replay">
          <h2 className="sc-heading" id="sc-replay">
            Replay{" "}
            <span className="sc-heading__value">
              {replaying ? `−${formatTime(state.behind)}` : "Live"}
            </span>
          </h2>
          <div className="sc-timeline">
            <span className="sc-time">−{formatTime(state.buffered)}</span>
            <Slider
              size="small"
              min={-state.buffered}
              max={0}
              step={1}
              value={scrub ?? -(replaying ? state.behind : 0)}
              onChange={(_, value) => setScrub(value)}
              onChangeCommitted={(_, value) => {
                setScrub(null);
                send("seekBehind", -value);
              }}
              valueLabelDisplay="auto"
              valueLabelFormat={(value) => `−${formatTime(-value)}`}
              aria-label="Replay position"
            />
            <span className="sc-time">Live</span>
          </div>
          <div className="sc-transport">
            <IconButton
              aria-label="Back 10 seconds"
              onClick={() => send("seekBy", -10)}
            >
              <Replay10Rounded />
            </IconButton>
            <IconButton
              className="sc-transport__play"
              aria-label={state.paused ? "Play" : "Pause"}
              onClick={() => send("togglePlay")}
            >
              {state.paused ? <PlayArrowRounded /> : <PauseRounded />}
            </IconButton>
            <IconButton
              aria-label="Forward 10 seconds"
              onClick={() => send("seekBy", 10)}
              disabled={!replaying}
            >
              <Forward10Rounded />
            </IconButton>
            <Button
              variant={replaying ? "contained" : "outlined"}
              color="error"
              onClick={() => send("goLive")}
              disabled={!replaying || !watching}
            >
              ● Live
            </Button>
          </div>
          <div className="sc-replay__speed">
            <IconButton
              aria-label="Back one frame"
              onClick={() => send("stepFrame", -1)}
            >
              <SkipPreviousRounded />
            </IconButton>
            <ToggleButtonGroup
              exclusive
              size="small"
              value={state.speed ?? 1}
              onChange={(_, next) => next && send("setSpeed", next)}
              aria-label="Replay speed"
            >
              {SPEEDS.map((rate) => (
                <ToggleButton key={rate} value={rate}>
                  {rate === 1 ? "Full speed" : `Slow ${speedLabel(rate)}`}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
            <IconButton
              aria-label="Forward one frame"
              onClick={() => send("stepFrame", 1)}
            >
              <SkipNextRounded />
            </IconButton>
          </div>
        </section>
      )}

      {canReplay && state.hasReplay && (
        <section className="sc-section" aria-labelledby="sc-clips">
          <h2 className="sc-heading" id="sc-clips">
            Clips
          </h2>
          <ToggleButtonGroup fullWidth size="small" aria-label="Save a clip from the TV">
            {[15, 30, 60].map((seconds) => (
              <ToggleButton
                key={seconds}
                value={seconds}
                disabled={state.buffered < 5}
                onClick={() => send("saveClip", seconds)}
              >
                Save last {seconds} s
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          {state.compare ? (
            <div className="sc-timer__run">
              <Button
                variant="contained"
                onClick={() => send("compare", { action: "toggle" })}
              >
                {state.compare.paused ? "Play the clip" : "Pause the clip"}
              </Button>
              <Button onClick={() => send("compare", { action: "restart" })}>Restart</Button>
              <Button onClick={() => send("compare", { action: "close" })}>Close</Button>
            </div>
          ) : (
            <Button variant="outlined" onClick={() => setPickingClip(true)}>
              Compare with a saved clip
            </Button>
          )}
          <p className="sc-hint">
            Saved clips are under <Link to="/clips">Settings → Saved clips</Link>, to watch,
            download and share.
          </p>
          <ClipPicker
            open={pickingClip}
            title="Show beside the TV's picture"
            onClose={() => setPickingClip(false)}
            onPick={(clip) => {
              setPickingClip(false);
              send("compare", { action: "open", id: clip.id, name: clip.name });
            }}
          />
        </section>
      )}

      {watching && !multi && state.source !== "camera" && (
        <Button
          variant="outlined"
          startIcon={<DrawRounded />}
          onClick={() => send("drawOpen")}
        >
          {state.drawing ? "Keep drawing on the picture" : "Draw on the picture"}
        </Button>
      )}

      {canReplay && (
        <section className="sc-section" aria-labelledby="sc-buffer">
          <h2 className="sc-heading" id="sc-buffer">
            TV keeps the last
          </h2>
          <ToggleButtonGroup
            exclusive
            fullWidth
            size="small"
            value={state.bufferMinutes ?? null}
            onChange={(_, next) => next && send("setBuffer", next)}
          >
            {BUFFER_OPTIONS.map((minutes) => (
              <ToggleButton key={minutes} value={minutes}>
                {minutes} min
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </section>
      )}
      <OverlayControls overlay={state.overlay} send={send} />
    </>
  );
}

function ScreensPage() {
  const {
    screens,
    connected,
    linkedId,
    linked,
    link,
    pair,
    isPaired,
    send,
    snapshot,
    clearSnapshot,
  } = useScreens();
  const channels = useChannels();
  const cameraList = useCameras();
  const cameras = cameraList.cameras ?? [];
  const [managingCameras, setManagingCameras] = useState(false);
  const [picking, setPicking] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // The TV being paired with, when the phone has no token for it yet.
  const [pairing, setPairing] = useState(null);
  const liveChannels = new Set(
    channels.filter((entry) => entry.live).map((entry) => entry.id)
  );

  // Arrived by scanning a TV's QR code (/screens?pair=<id>&code=<code>):
  // pair with that TV straight away, then drop the code from the address.
  const [params, setParams] = useSearchParams();
  const scanId = params.get("pair");
  const scanCode = params.get("code");
  const scanTarget = scanId ? screens?.find((screen) => screen.id === scanId) : null;
  const [scanError, setScanError] = useState("");
  const scanAttemptRef = useRef(null); // { key, result } for the scan in the address
  useEffect(() => {
    if (!scanId || !connected) {
      // A dropped connection may have lost the request: ask again after it.
      scanAttemptRef.current = null;
      return undefined;
    }
    if (screens === null) return undefined;
    let cancelled = false;
    const finish = (message) => {
      if (cancelled) return;
      setScanError(message);
      setParams({}, { replace: true });
    };
    if (!scanTarget) {
      // The list arrives a moment after connecting; give the TV a chance.
      const timer = setTimeout(
        () => finish("That TV isn't on right now. Pick one below."),
        4000
      );
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }
    // One request per scan: this effect runs again whenever a TV reports
    // its state, and must not ask the TV again each time.
    const scanKey = `${scanId}|${scanCode || ""}`;
    if (scanAttemptRef.current?.key !== scanKey) {
      scanAttemptRef.current = {
        key: scanKey,
        result: isPaired(scanId)
          ? Promise.resolve({ ok: true })
          : pair(scanId, scanCode || ""),
      };
    }
    scanAttemptRef.current.result.then((result) => {
      // Only kept while it is in flight, so a later scan asks the TV again.
      if (scanAttemptRef.current?.key === scanKey) scanAttemptRef.current = null;
      if (cancelled) return;
      if (result.ok) {
        link(scanId);
        setPicking(false);
        finish("");
      } else {
        finish(
          result.reason === "wrong-code"
            ? "That QR code is out of date. Scan the TV again, or enter its code."
            : PAIR_ERRORS[result.reason] ?? PAIR_ERRORS["no-answer"]
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [scanId, scanCode, scanTarget, connected, screens, isPaired, link, pair, setParams]);

  const showPicker = picking || !linked;

  return (
    <div className="sc-page">
      <PageHeader title="Screens" />
      <main className="sc-body">
        {!connected && <p className="sc-empty">Connecting to TV Hub…</p>}
        {connected && scanId && <p className="sc-empty">Pairing with the TV…</p>}
        {scanError && <p className="sc-empty">{scanError}</p>}

        {connected && linked && !picking && (
          <div className="sc-linked">
            <span className="sc-list__icon" aria-hidden="true">
              <TvRounded />
            </span>
            <div className="sc-list__text">
              <span className="sc-list__name">{linked.name}</span>
              <span className="sc-list__hint">{describe(linked.state)}</span>
            </div>
            <IconButton
              aria-label="Rename this TV"
              onClick={() => setRenaming(true)}
              disabled={!isPaired(linked.id)}
            >
              <EditRounded />
            </IconButton>
            <IconButton
              aria-label="Control a different TV"
              onClick={() => setPicking(true)}
            >
              <LinkOffRounded />
            </IconButton>
          </div>
        )}

        {connected && showPicker && (
          <section className="sc-section" aria-labelledby="sc-pick">
            <h2 className="sc-heading" id="sc-pick">
              {linkedId && !linked && !picking
                ? "Your TV is offline. Pick one:"
                : "Pick the TV to control"}
            </h2>
            <ScreenPicker
              screens={screens}
              linkedId={linkedId}
              onPick={(id) => {
                if (isPaired(id)) {
                  link(id);
                  setPicking(false);
                } else {
                  setPairing(screens.find((screen) => screen.id === id));
                }
              }}
            />
            <p className="sc-hint">
              Each TV shows its name in the top-right corner of the Watch
              screen.
            </p>
            {picking && linked && (
              <Button onClick={() => setPicking(false)}>Cancel</Button>
            )}
          </section>
        )}

        {connected && linked && !picking && !isPaired(linked.id) && (
          <div className="sc-empty">
            This phone isn&apos;t paired with {linked.name} any more (the TV
            made a new code).{" "}
            <Button onClick={() => setPairing(linked)}>Pair again</Button>
          </div>
        )}

        {connected && linked && !picking && isPaired(linked.id) && (
          <ScreenControls
            key={linked.id}
            screen={linked}
            send={send}
            liveChannels={liveChannels}
            cameras={cameras}
          />
        )}

        {connected && (
          <section className="sc-section" aria-labelledby="sc-cameras">
            <h2 className="sc-heading" id="sc-cameras">
              Cameras
            </h2>
            <div className="cam-manage">
              <p className="sc-hint">
                {cameras.length === 0
                  ? "Show a network (RTSP) camera on any TV, with the same delay and replay."
                  : `${cameras.length} saved. Any TV can show them.`}
              </p>
              <Button
                variant="outlined"
                startIcon={<VideocamRounded />}
                onClick={() => setManagingCameras(true)}
              >
                {cameras.length === 0 ? "Add" : "Manage"}
              </Button>
            </div>
          </section>
        )}
      </main>

      {snapshot && snapshot.screenId === linkedId && snapshot.image && (
        <DrawPad snapshot={snapshot} send={send} onClose={clearSnapshot} />
      )}
      <Snackbar
        open={Boolean(snapshot?.error)}
        message={snapshot?.error}
        autoHideDuration={4000}
        onClose={clearSnapshot}
      />

      {managingCameras && (
        <CameraManager
          cameras={cameras}
          ffmpeg={cameraList.ffmpeg}
          onChanged={cameraList.reload}
          onClose={() => setManagingCameras(false)}
        />
      )}

      {pairing && (
        <PairDialog
          screen={pairing}
          onPair={pair}
          onClose={(paired) => {
            if (paired) {
              link(pairing.id);
              setPicking(false);
            }
            setPairing(null);
          }}
        />
      )}

      {/* Mounted only while open, so it starts from the current name. */}
      {linked && renaming && (
        <RenameDialog
          open
          name={linked.name}
          onClose={() => setRenaming(false)}
          onSave={(name) => {
            send("rename", name);
            setRenaming(false);
          }}
        />
      )}
    </div>
  );
}

export default ScreensPage;
