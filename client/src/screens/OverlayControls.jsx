import React, { useState } from "react";
import {
  Button,
  IconButton,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "@mui/material";
import {
  AddRounded,
  PauseRounded,
  PlayArrowRounded,
  RemoveRounded,
  RestartAltRounded,
} from "@mui/icons-material";
import { formatClock } from "../watch/overlayState";

const PRESETS = [60, 90, 150, 300];

// A team name that's sent when the field is left (or Enter is pressed), so
// the TV doesn't redraw on every letter.
function NameField({ label, name, onSave }) {
  const [draft, setDraft] = useState(null);
  const commit = () => {
    if (draft !== null && draft.trim() && draft.trim() !== name) onSave(draft.trim());
    setDraft(null);
  };
  return (
    <TextField
      size="small"
      label={label}
      value={draft ?? name}
      onChange={(event) => setDraft(event.target.value.slice(0, 16))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.target.blur();
      }}
    />
  );
}

function ScoreSide({ side, team, send }) {
  const add = (delta) => send("overlay", { action: "scoreAdd", side, delta });
  return (
    <div className="sc-score__side">
      <NameField
        label={side === "left" ? "Left name" : "Right name"}
        name={team.name}
        onSave={(name) => send("overlay", { action: "scoreName", side, name })}
      />
      <div className="sc-score__row">
        <IconButton aria-label={`${team.name}: one less`} onClick={() => add(-1)}>
          <RemoveRounded />
        </IconButton>
        <span className="sc-score__points" aria-live="polite">
          {team.points}
        </span>
        <IconButton
          className="sc-score__plus"
          aria-label={`${team.name}: one more`}
          onClick={() => add(1)}
        >
          <AddRounded />
        </IconButton>
      </div>
    </div>
  );
}

// The linked TV's timer and scoreboard (see watch/overlayState.js).
function OverlayControls({ overlay, send }) {
  if (!overlay) return null;
  const { timer, score } = overlay;
  const setSeconds = (seconds) => send("overlay", { action: "timerSeconds", seconds });

  return (
    <>
      <section className="sc-section" aria-labelledby="sc-timer">
        <h2 className="sc-heading" id="sc-timer">
          Timer
          {timer.mode !== "off" && (
            <span className="sc-heading__value">
              {timer.done ? "Time!" : formatClock(timer.reading)}
            </span>
          )}
        </h2>
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={timer.mode}
          onChange={(_, mode) => mode && send("overlay", { action: "timerMode", mode })}
          aria-label="Timer on the TV"
        >
          <ToggleButton value="off">Off</ToggleButton>
          <ToggleButton value="down">Countdown</ToggleButton>
          <ToggleButton value="up">Stopwatch</ToggleButton>
        </ToggleButtonGroup>
        {timer.mode === "down" && (
          <div className="sc-timer__length">
            <IconButton aria-label="15 seconds shorter" onClick={() => setSeconds(timer.seconds - 15)}>
              <RemoveRounded />
            </IconButton>
            <ToggleButtonGroup
              exclusive
              fullWidth
              value={PRESETS.includes(timer.seconds) ? timer.seconds : null}
              onChange={(_, seconds) => seconds && setSeconds(seconds)}
              aria-label="Countdown length"
            >
              {PRESETS.map((seconds) => (
                <ToggleButton key={seconds} value={seconds}>
                  {formatClock(seconds)}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
            <IconButton aria-label="15 seconds longer" onClick={() => setSeconds(timer.seconds + 15)}>
              <AddRounded />
            </IconButton>
          </div>
        )}
        {timer.mode !== "off" && (
          <div className="sc-timer__run">
            <Button
              variant="contained"
              size="large"
              startIcon={timer.running ? <PauseRounded /> : <PlayArrowRounded />}
              onClick={() => send("overlay", { action: timer.running ? "timerPause" : "timerStart" })}
            >
              {timer.running ? "Pause" : "Start"}
            </Button>
            <Button
              size="large"
              startIcon={<RestartAltRounded />}
              onClick={() => send("overlay", { action: "timerReset" })}
            >
              Reset
            </Button>
          </div>
        )}
      </section>

      <section className="sc-section" aria-labelledby="sc-score">
        <h2 className="sc-heading" id="sc-score">
          Scoreboard
          <Switch
            className="sc-heading__switch"
            checked={score.on}
            onChange={(event) => send("overlay", { action: "scoreOn", on: event.target.checked })}
            slotProps={{ input: { "aria-label": "Show the scoreboard on the TV" } }}
          />
        </h2>
        {score.on && (
          <>
            <div className="sc-score">
              <ScoreSide side="left" team={score.left} send={send} />
              <ScoreSide side="right" team={score.right} send={send} />
            </div>
            <Button onClick={() => send("overlay", { action: "scoreReset" })}>
              Back to 0 – 0
            </Button>
          </>
        )}
      </section>
    </>
  );
}

export default OverlayControls;
