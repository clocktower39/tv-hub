import React, { useState } from "react";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  MenuItem,
  TextField,
  useMediaQuery,
} from "@mui/material";
import {
  AddRounded,
  AppsRounded,
  ArrowDownwardRounded,
  ArrowUpwardRounded,
  CloseRounded,
  DeleteOutlineRounded,
  EditRounded,
  KeyboardRounded,
  LanguageRounded,
  TimerOutlined,
} from "@mui/icons-material";
import Schedules from "./Schedules";

const COLORS = ["default", "accent", "red", "green", "blue", "yellow", "purple"];
const OTHER_APP = "__other__";

function stepText(step, keyLabels) {
  if (step.type === "app") return `Open ${step.name || step.appId}`;
  if (step.type === "key") return `Press ${keyLabels.get(step.key) || step.key}`;
  if (step.type === "url") return `Open ${step.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  return `Wait ${step.ms / 1000} s`;
}

const STEP_ICONS = {
  app: <AppsRounded fontSize="small" />,
  key: <KeyboardRounded fontSize="small" />,
  url: <LanguageRounded fontSize="small" />,
  wait: <TimerOutlined fontSize="small" />,
};

// Adds one step: an app, a web page, a key or a pause.
function StepAdder({ target, keys, apps, onAdd }) {
  const [kind, setKind] = useState(null);
  const [appId, setAppId] = useState("");
  const [otherId, setOtherId] = useState("");
  const [otherName, setOtherName] = useState("");
  const [key, setKey] = useState("");
  const [url, setUrl] = useState("");
  const [seconds, setSeconds] = useState("2");
  const usableKeys = keys.filter((entry) => target.keys.includes(entry.id));

  const reset = () => {
    setKind(null);
    setAppId("");
    setOtherId("");
    setOtherName("");
    setKey("");
    setUrl("");
  };

  const add = () => {
    if (kind === "app") {
      if (appId === OTHER_APP) {
        onAdd({ type: "app", appId: otherId.trim(), name: otherName.trim() || otherId.trim() });
      } else {
        const app = apps.find((entry) => entry.id === appId);
        onAdd({ type: "app", appId, name: app?.name || appId });
      }
    } else if (kind === "key") onAdd({ type: "key", key });
    else if (kind === "url") onAdd({ type: "url", url: url.trim() });
    else onAdd({ type: "wait", ms: Math.round(Number(seconds) * 1000) });
    reset();
  };

  if (!kind) {
    return (
      <div className="tvc-actions tvc-actions--start">
        {target.apps && (
          <Button size="small" startIcon={<AppsRounded />} onClick={() => setKind("app")}>
            Open app
          </Button>
        )}
        {target.openUrl && (
          <Button size="small" startIcon={<LanguageRounded />} onClick={() => setKind("url")}>
            Open web page
          </Button>
        )}
        <Button size="small" startIcon={<KeyboardRounded />} onClick={() => setKind("key")}>
          Press key
        </Button>
        <Button size="small" startIcon={<TimerOutlined />} onClick={() => setKind("wait")}>
          Wait
        </Button>
      </div>
    );
  }

  let ready = false;
  if (kind === "app") ready = appId === OTHER_APP ? Boolean(otherId.trim()) : Boolean(appId);
  else if (kind === "key") ready = Boolean(key);
  else if (kind === "url") ready = /^https?:\/\/\S+$/i.test(url.trim());
  else ready = Number(seconds) > 0 && Number(seconds) <= 10;

  return (
    <div className="tvc-step-form">
      {kind === "app" && (
        <>
          <TextField
            select
            size="small"
            label="App"
            value={appId}
            onChange={(event) => setAppId(event.target.value)}
          >
            {apps.map((app) => (
              <MenuItem key={app.id} value={app.id}>
                {app.name}
              </MenuItem>
            ))}
            <MenuItem value={OTHER_APP}>Other app (by ID)…</MenuItem>
          </TextField>
          {appId === OTHER_APP && (
            <>
              <TextField
                size="small"
                label="App ID"
                helperText="Samsung: the number from the app's store page; Roku: channel ID; LG: app id; Android: package name."
                value={otherId}
                onChange={(event) => setOtherId(event.target.value)}
              />
              <TextField
                size="small"
                label="App name"
                value={otherName}
                onChange={(event) => setOtherName(event.target.value)}
              />
            </>
          )}
        </>
      )}
      {kind === "key" && (
        <TextField
          select
          size="small"
          label="Key"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        >
          {usableKeys.map((entry) => (
            <MenuItem key={entry.id} value={entry.id}>
              {entry.label}
            </MenuItem>
          ))}
        </TextField>
      )}
      {kind === "url" && (
        <>
          <TextField
            size="small"
            type="url"
            label="Web address"
            placeholder="https://"
            helperText="Opens in the TV's web browser."
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 500, autoCapitalize: "none" } }}
          />
          <div className="tvc-actions tvc-actions--start">
            <Button size="small" onClick={() => setUrl(`${window.location.origin}/watch`)}>
              Use TV Hub's Watch screen
            </Button>
          </div>
        </>
      )}
      {kind === "wait" && (
        <TextField
          size="small"
          type="number"
          label="Seconds"
          value={seconds}
          onChange={(event) => setSeconds(event.target.value)}
          slotProps={{ htmlInput: { min: 0.5, max: 10, step: 0.5 } }}
        />
      )}
      <div className="tvc-actions">
        <Button size="small" onClick={reset}>
          Cancel
        </Button>
        <Button size="small" variant="contained" disabled={!ready} onClick={add}>
          Add step
        </Button>
      </div>
    </div>
  );
}

function ButtonForm({ initial, target, keys, apps, onDone, onCancel }) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [color, setColor] = useState(initial?.color ?? "default");
  const [steps, setSteps] = useState(initial?.steps ?? []);
  const keyLabels = new Map(keys.map((entry) => [entry.id, entry.label]));

  return (
    <div className="tvc-button-form">
      <TextField
        size="small"
        label="Button label"
        value={label}
        autoFocus
        onChange={(event) => setLabel(event.target.value)}
        slotProps={{ htmlInput: { maxLength: 24 } }}
      />
      <div className="tvc-colors" role="radiogroup" aria-label="Colour">
        {COLORS.map((entry) => (
          <button
            key={entry}
            type="button"
            role="radio"
            aria-checked={color === entry}
            aria-label={entry}
            className={`tvc-swatch tvc-chip--${entry}${color === entry ? " tvc-swatch--on" : ""}`}
            onClick={() => setColor(entry)}
          />
        ))}
      </div>
      <div className="tvc-steps-title">Steps (run in order)</div>
      {steps.length === 0 && <p className="tvc-hint">Add at least one step.</p>}
      <ol className="tvc-steps">
        {steps.map((step, index) => (
          <li key={index} className="tvc-steps__item">
            {STEP_ICONS[step.type]}
            <span>{stepText(step, keyLabels)}</span>
            <IconButton
              size="small"
              aria-label="Remove step"
              onClick={() => setSteps(steps.filter((_, at) => at !== index))}
            >
              <CloseRounded fontSize="small" />
            </IconButton>
          </li>
        ))}
      </ol>
      <StepAdder
        target={target}
        keys={keys}
        apps={apps}
        onAdd={(step) => {
          setSteps([...steps, step]);
          if (!label && step.type === "app") setLabel(step.name.slice(0, 24));
        }}
      />
      <div className="tvc-actions">
        <Button onClick={onCancel}>Cancel</Button>
        <Button
          variant="contained"
          disabled={!label.trim() || steps.length === 0}
          onClick={() => onDone({ ...initial, label: label.trim(), color, steps })}
        >
          {initial ? "Save button" : "Add button"}
        </Button>
      </div>
    </div>
  );
}

// Edit the shortcut row: add, change, reorder and remove buttons. Saved on
// the server, so every phone gets the same buttons for this TV.
function ShortcutEditor({ target, keys, apps, buttons, onSave, onClose }) {
  const fullScreen = useMediaQuery("(max-width: 599px)");
  const [list, setList] = useState(buttons);
  const [editing, setEditing] = useState(null); // index, "new" or null
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const keyLabels = new Map(keys.map((entry) => [entry.id, entry.label]));
  const dirty = JSON.stringify(list) !== JSON.stringify(buttons);

  const move = (index, by) => {
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    setList(next);
  };

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      await onSave(list);
      onClose();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullScreen={fullScreen} fullWidth maxWidth="sm">
      <DialogTitle className="tvc-dialog-title">
        Shortcuts · {target.name}
        <IconButton aria-label="Close" onClick={onClose}>
          <CloseRounded />
        </IconButton>
      </DialogTitle>
      <DialogContent className="tvc-manager">
        <p className="tvc-hint">
          Buttons above the remote, shared by every phone. One button can do
          several things, e.g. Power on → Wait 5 s → Open Spotify.
        </p>
        <ul className="tvc-found">
          {list.map((button, index) =>
            editing === index ? (
              <li key={button.id ?? index} className="tvc-saved">
                <ButtonForm
                  initial={button}
                  target={target}
                  keys={keys}
                  apps={apps}
                  onCancel={() => setEditing(null)}
                  onDone={(next) => {
                    setList(list.map((entry, at) => (at === index ? next : entry)));
                    setEditing(null);
                  }}
                />
              </li>
            ) : (
              <li key={button.id ?? index} className="tvc-found__item">
                <span className={`tvc-chip tvc-chip--${button.color} tvc-chip--static`}>
                  {button.label}
                </span>
                <span className="tvc-saved__meta tvc-grow">
                  {button.steps.map((step) => stepText(step, keyLabels)).join(" → ")}
                </span>
                <IconButton
                  size="small"
                  aria-label="Move up"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUpwardRounded fontSize="small" />
                </IconButton>
                <IconButton
                  size="small"
                  aria-label="Move down"
                  disabled={index === list.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDownwardRounded fontSize="small" />
                </IconButton>
                <IconButton size="small" aria-label={`Edit ${button.label}`} onClick={() => setEditing(index)}>
                  <EditRounded fontSize="small" />
                </IconButton>
                <IconButton
                  size="small"
                  aria-label={`Delete ${button.label}`}
                  onClick={() => setList(list.filter((_, at) => at !== index))}
                >
                  <DeleteOutlineRounded fontSize="small" />
                </IconButton>
              </li>
            )
          )}
        </ul>
        {editing === "new" ? (
          <div className="tvc-saved">
            <ButtonForm
              target={target}
              keys={keys}
              apps={apps}
              onCancel={() => setEditing(null)}
              onDone={(button) => {
                setList([...list, button]);
                setEditing(null);
              }}
            />
          </div>
        ) : (
          editing === null && (
            <Button startIcon={<AddRounded />} onClick={() => setEditing("new")}>
              New button
            </Button>
          )
        )}
        {error && <Alert severity="error">{error}</Alert>}
        <Schedules target={target} buttons={buttons} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          onClick={save}
          disabled={!dirty || saving || editing !== null}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default ShortcutEditor;
