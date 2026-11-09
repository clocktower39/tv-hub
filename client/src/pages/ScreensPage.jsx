import React, { useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Slider,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "@mui/material";
import {
  EditRounded,
  Forward10Rounded,
  LinkOffRounded,
  PauseRounded,
  PlayArrowRounded,
  RemoveRounded,
  AddRounded,
  Replay10Rounded,
  TvRounded,
} from "@mui/icons-material";
import PageHeader from "../Components/PageHeader";
import { useScreens } from "../screens/useScreens";
import { useChannels } from "../hooks/useChannels";
import { CHANNELS } from "../webrtc";
import "./ScreensPage.css";

const DELAY_PRESETS = [0, 5, 10, 15, 30, 60];
const BUFFER_OPTIONS = [3, 5, 10];
const MAX_DELAY_SECONDS = 300;

function formatTime(seconds) {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function formatDelay(seconds) {
  if (!seconds) return "Off";
  if (seconds < 60) return `${seconds}s`;
  return seconds % 60 ? formatTime(seconds) : `${seconds / 60} min`;
}

// One line saying what the TV is showing right now.
function describe(state) {
  if (!state || !state.status) return "Starting…";
  if (state.source === "camera") return "Showing the IP camera";
  const channel = `Channel ${state.channel}`;
  if (state.status === "idle") return `${channel} · stopped`;
  if (state.review) return `${channel} · showing the phone's Review`;
  if (state.status !== "watching") return `${channel} · waiting for a phone`;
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
function ScreenControls({ screen, send, liveChannels }) {
  const state = screen.state ?? {};
  const [scrub, setScrub] = useState(null);
  const watching = state.status === "watching";
  const canReplay = state.source !== "camera" && state.supported !== false;
  const delay = state.delaySetting ?? 0;
  const replaying = state.mode === "replay";

  const setDelay = (seconds) =>
    send("setDelay", Math.max(0, Math.min(MAX_DELAY_SECONDS, seconds)));

  return (
    <>
      <section className="sc-section" aria-labelledby="sc-channel">
        <h2 className="sc-heading" id="sc-channel">
          Channel
        </h2>
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={state.source === "camera" ? null : state.channel ?? null}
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
        <p className="sc-hint">
          A red dot means a phone is broadcasting on that channel.
        </p>
      </section>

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
              {DELAY_PRESETS.map((seconds) => (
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
        </section>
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
    </>
  );
}

function ScreensPage() {
  const { screens, connected, linkedId, linked, link, send } = useScreens();
  const channels = useChannels();
  const [picking, setPicking] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const liveChannels = new Set(
    channels.filter((entry) => entry.live).map((entry) => entry.id)
  );

  const showPicker = picking || !linked;

  return (
    <div className="sc-page">
      <PageHeader title="Screens" />
      <main className="sc-body">
        {!connected && <p className="sc-empty">Connecting to TV Hub…</p>}

        {connected && linked && !picking && (
          <div className="sc-linked">
            <span className="sc-list__icon" aria-hidden="true">
              <TvRounded />
            </span>
            <div className="sc-list__text">
              <span className="sc-list__name">{linked.name}</span>
              <span className="sc-list__hint">{describe(linked.state)}</span>
            </div>
            <IconButton aria-label="Rename this TV" onClick={() => setRenaming(true)}>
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
                link(id);
                setPicking(false);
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

        {connected && linked && !picking && (
          <ScreenControls
            key={linked.id}
            screen={linked}
            send={send}
            liveChannels={liveChannels}
          />
        )}
      </main>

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
