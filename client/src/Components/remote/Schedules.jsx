import React, { useState } from "react";
import {
  Alert,
  Button,
  IconButton,
  MenuItem,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "@mui/material";
import { DeleteOutlineRounded, ScheduleRounded } from "@mui/icons-material";
import { useTvSchedules } from "../../tvs/useTvs";

// Days as the server counts them (0 = Sunday), shown Monday first.
const DAYS = [
  { day: 1, short: "Mon", letter: "M" },
  { day: 2, short: "Tue", letter: "T" },
  { day: 3, short: "Wed", letter: "W" },
  { day: 4, short: "Thu", letter: "T" },
  { day: 5, short: "Fri", letter: "F" },
  { day: 6, short: "Sat", letter: "S" },
  { day: 0, short: "Sun", letter: "S" },
];
const dayName = (day) => DAYS.find((entry) => entry.day === day)?.short ?? "";

function daysText(days) {
  const has = (list) => list.length === days.length && list.every((day) => days.includes(day));
  if (days.length === 7) return "Every day";
  if (has([1, 2, 3, 4, 5])) return "Weekdays";
  if (has([0, 6])) return "Weekends";
  return DAYS.filter((entry) => days.includes(entry.day))
    .map((entry) => entry.short)
    .join(", ");
}

function gapText(ms) {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  if (minutes < 90) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}

function lastRunText(lastRun) {
  const when = new Date(lastRun.at).toLocaleString([], {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return lastRun.ok ? `Last run ${when}: worked` : `Last run ${when}: failed (${lastRun.error})`;
}

// What the Pi thinks the time is. Schedules follow the Pi's clock, and a
// Pi on its own hotspot has no internet to set it (and no clock battery).
function PiClock({ clock, skew }) {
  if (!clock) return null;
  const phone = new Date(clock.now);
  const phoneTime = `${String(phone.getHours()).padStart(2, "0")}:${String(
    phone.getMinutes()
  ).padStart(2, "0")}`;
  const wrong = Math.abs(skew) > 90_000;
  return (
    <>
      <p className="tvc-hint">
        Runs on the Pi, by the Pi's clock, which says{" "}
        <strong>
          {dayName(clock.day)} {clock.time}
        </strong>
        {clock.zone ? ` (${clock.zone})` : ""}. A Pi without internet, such as on
        its own hotspot, can have the wrong time.
      </p>
      {wrong && (
        <Alert severity="warning">
          The Pi's clock is about {gapText(skew)} {skew > 0 ? "ahead of" : "behind"} this
          phone's, so schedules will run at the wrong time until the Pi's clock is set.
        </Alert>
      )}
      {!wrong && phoneTime !== clock.time && (
        <Alert severity="info">
          The Pi is set to another time zone than this phone. Times below are the Pi's.
        </Alert>
      )}
    </>
  );
}

// Timed runs of this TV's saved buttons, e.g. "Morning news" at 07:30 on
// weekdays. Each change is saved straight away.
function Schedules({ target, buttons }) {
  const { schedules, clock, skew, save } = useTvSchedules(target.id);
  const [adding, setAdding] = useState(false);
  const [buttonId, setButtonId] = useState("");
  const [time, setTime] = useState("07:00");
  const [days, setDays] = useState([1, 2, 3, 4, 5]);
  const [error, setError] = useState("");
  const labels = new Map(buttons.map((button) => [button.id, button.label]));

  const store = async (next) => {
    setError("");
    try {
      await save(next);
      return true;
    } catch (problem) {
      setError(problem.message);
      return false;
    }
  };

  const add = async () => {
    if (await store([...schedules, { buttonId, time, days, enabled: true }])) {
      setAdding(false);
      setButtonId("");
    }
  };

  return (
    <section className="tvc-section">
      <h3>Schedules</h3>
      <PiClock clock={clock} skew={skew} />
      {schedules.length > 0 && (
        <ul className="tvc-found">
          {schedules.map((schedule) => (
            <li key={schedule.id} className="tvc-found__item">
              <Switch
                size="small"
                checked={schedule.enabled}
                onChange={(event) =>
                  store(
                    schedules.map((entry) =>
                      entry.id === schedule.id
                        ? { ...entry, enabled: event.target.checked }
                        : entry
                    )
                  )
                }
                slotProps={{
                  input: {
                    "aria-label": `${labels.get(schedule.buttonId) ?? "Button"} at ${schedule.time} on or off`,
                  },
                }}
              />
              <div className="tvc-saved__text">
                <span className="tvc-saved__name">
                  {schedule.time} · {labels.get(schedule.buttonId) ?? "Button"}
                </span>
                <span className="tvc-saved__meta">{daysText(schedule.days)}</span>
                {schedule.lastRun && (
                  <span
                    className={`tvc-schedule__last${
                      schedule.lastRun.ok ? "" : " tvc-schedule__last--bad"
                    }`}
                  >
                    {lastRunText(schedule.lastRun)}
                  </span>
                )}
              </div>
              <IconButton
                size="small"
                aria-label={`Delete the ${schedule.time} schedule`}
                onClick={() => store(schedules.filter((entry) => entry.id !== schedule.id))}
              >
                <DeleteOutlineRounded fontSize="small" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <div className="tvc-saved tvc-button-form">
          <TextField
            select
            size="small"
            label="Button to run"
            value={buttonId}
            onChange={(event) => setButtonId(event.target.value)}
          >
            {buttons.map((button) => (
              <MenuItem key={button.id} value={button.id}>
                {button.label}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size="small"
            type="time"
            label="Time (the Pi's clock)"
            value={time}
            onChange={(event) => setTime(event.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <ToggleButtonGroup
            className="tvc-days"
            size="small"
            value={days}
            onChange={(_, next) => setDays(next)}
            aria-label="Days"
          >
            {DAYS.map((entry) => (
              <ToggleButton key={entry.day} value={entry.day} aria-label={entry.short}>
                {entry.letter}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <div className="tvc-actions">
            <Button onClick={() => setAdding(false)}>Cancel</Button>
            <Button
              variant="contained"
              disabled={!buttonId || !/^\d\d:\d\d$/.test(time) || days.length === 0}
              onClick={add}
            >
              Add schedule
            </Button>
          </div>
        </div>
      ) : buttons.length > 0 ? (
        <div className="tvc-actions tvc-actions--start">
          <Button startIcon={<ScheduleRounded />} onClick={() => setAdding(true)}>
            New schedule
          </Button>
        </div>
      ) : (
        <p className="tvc-hint">Save a button first; then it can run at set times.</p>
      )}
      {error && <Alert severity="error">{error}</Alert>}
    </section>
  );
}

export default Schedules;
