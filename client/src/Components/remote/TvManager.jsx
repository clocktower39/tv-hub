import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  MenuItem,
  TextField,
  useMediaQuery,
} from "@mui/material";
import {
  CloseRounded,
  DeleteOutlineRounded,
  EditRounded,
  LinkRounded,
  RadarRounded,
  TvRounded,
} from "@mui/icons-material";
import { useServer } from "../../context/ServerContext";
import { TV_TYPES, tvApi, typeInfo } from "../../tvs/api";

function SavedTv({ tv, onChanged, onUse }) {
  const { apiBase } = useServer();
  const [mode, setMode] = useState(null); // null | "edit" | "remove" | "pairing"
  const [name, setName] = useState(tv.name);
  const [mac, setMac] = useState(tv.mac || "");
  const [error, setError] = useState("");
  const path = `/${encodeURIComponent(tv.id)}`;

  const act = async (fn) => {
    setError("");
    try {
      await fn();
      onChanged();
      setMode(null);
    } catch (problem) {
      setError(problem.message);
      setMode((current) => (current === "pairing" ? null : current));
    }
  };

  const pair = () => {
    setMode("pairing");
    act(() => tvApi(apiBase, `${path}/pair`, { method: "POST" }));
  };

  return (
    <li className="tvc-saved">
      <div className="tvc-saved__row">
        <TvRounded className="tvc-saved__icon" />
        <div className="tvc-saved__text">
          <div className="tvc-saved__name">{tv.name}</div>
          <div className="tvc-saved__meta">
            {tv.typeLabel} · {tv.host}
            {tv.model ? ` · ${tv.model}` : ""}
          </div>
        </div>
        <span className={`tvc-tag${tv.paired ? " tvc-tag--ok" : ""}`}>
          {tv.paired ? "Paired" : "Not paired"}
        </span>
      </div>

      {mode === "edit" && (
        <div className="tvc-saved__form">
          <TextField
            size="small"
            label="Name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 40 } }}
          />
          <TextField
            size="small"
            label="MAC address (to turn it on)"
            placeholder="aa:bb:cc:dd:ee:ff"
            value={mac}
            onChange={(event) => setMac(event.target.value)}
          />
          <div className="tvc-actions">
            <Button onClick={() => setMode(null)}>Cancel</Button>
            <Button
              variant="contained"
              onClick={() =>
                act(() => tvApi(apiBase, path, { method: "PATCH", body: { name, mac } }))
              }
            >
              Save
            </Button>
          </div>
        </div>
      )}

      {mode === "remove" && (
        <div className="tvc-saved__form">
          <span>Remove {tv.name} and its shortcut buttons?</span>
          <div className="tvc-actions">
            <Button onClick={() => setMode(null)}>Keep</Button>
            <Button
              color="error"
              variant="contained"
              onClick={() => act(() => tvApi(apiBase, path, { method: "DELETE" }))}
            >
              Remove
            </Button>
          </div>
        </div>
      )}

      {mode === "pairing" && (
        <div className="tvc-saved__form tvc-saved__form--row">
          <CircularProgress size={18} />
          <span>Allow TV Hub on the TV's pop-up…</span>
        </div>
      )}

      {error && <Alert severity="error">{error}</Alert>}

      {mode === null && (
        <div className="tvc-actions">
          {!tv.paired && (
            <Button size="small" startIcon={<LinkRounded />} onClick={pair}>
              Pair
            </Button>
          )}
          <Button size="small" onClick={() => onUse(tv.id)}>
            Use
          </Button>
          <IconButton size="small" aria-label={`Edit ${tv.name}`} onClick={() => setMode("edit")}>
            <EditRounded fontSize="small" />
          </IconButton>
          <IconButton
            size="small"
            aria-label={`Remove ${tv.name}`}
            onClick={() => setMode("remove")}
          >
            <DeleteOutlineRounded fontSize="small" />
          </IconButton>
        </div>
      )}
    </li>
  );
}

// Finds TVs on the network, adds them, and pairs, renames or removes saved
// ones. Saved TVs live on the server, so every phone sees them.
function TvManager({ targets, onClose, onChanged, onUse }) {
  const { apiBase } = useServer();
  const fullScreen = useMediaQuery("(max-width: 599px)");
  const [scan, setScan] = useState({ running: false, found: null, error: "" });
  const [manual, setManual] = useState({ type: "samsung", host: "", name: "" });
  const [adding, setAdding] = useState(null);
  const [error, setError] = useState("");
  const saved = targets.filter((target) => target.type !== "cec");

  const runScan = useCallback(() => {
    setScan({ running: true, found: null, error: "" });
    tvApi(apiBase, "/discover", { method: "POST" })
      .then(({ found }) => setScan({ running: false, found, error: "" }))
      .catch((problem) => setScan({ running: false, found: null, error: problem.message }));
  }, [apiBase]);

  // Scans once on open.
  useEffect(() => {
    const id = setTimeout(runScan, 0);
    return () => clearTimeout(id);
  }, [runScan]);

  const add = async (device) => {
    setError("");
    setAdding(device.host);
    try {
      await tvApi(apiBase, "", { method: "POST", body: device });
      onChanged();
      setScan((current) => ({
        ...current,
        found: current.found?.map((entry) =>
          entry.host === device.host ? { ...entry, added: true } : entry
        ),
      }));
      if (device === manual) setManual({ ...manual, host: "", name: "" });
    } catch (problem) {
      setError(problem.message);
    } finally {
      setAdding(null);
    }
  };

  return (
    <Dialog open onClose={onClose} fullScreen={fullScreen} fullWidth maxWidth="sm">
      <DialogTitle className="tvc-dialog-title">
        Smart TVs
        <IconButton aria-label="Close" onClick={onClose}>
          <CloseRounded />
        </IconButton>
      </DialogTitle>
      <DialogContent className="tvc-manager">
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
              No TVs answered. Check the TV is on and on the same network as the
              Pi (TVs on a guest network can't be seen), or add it by address below.
            </p>
          )}
          <ul className="tvc-found">
            {scan.found?.map((device) => (
              <li key={device.host} className="tvc-found__item">
                <div className="tvc-saved__text">
                  <div className="tvc-saved__name">{device.name}</div>
                  <div className="tvc-saved__meta">
                    {typeInfo(device.type)?.label} · {device.host}
                    {device.model ? ` · ${device.model}` : ""}
                  </div>
                </div>
                {device.added ? (
                  <span className="tvc-tag tvc-tag--ok">Added</span>
                ) : (
                  <Button
                    size="small"
                    variant="contained"
                    disabled={adding === device.host}
                    onClick={() => add(device)}
                  >
                    Add
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className="tvc-section">
          <h3>Your TVs</h3>
          {saved.length === 0 && <p className="tvc-hint">None yet.</p>}
          <ul className="tvc-found">
            {saved.map((tv) => (
              <SavedTv key={tv.id} tv={tv} onChanged={onChanged} onUse={onUse} />
            ))}
          </ul>
        </section>

        <section className="tvc-section">
          <h3>Add by address</h3>
          <p className="tvc-hint">
            The TV's IP address is in its network settings (and in your
            router's device list). Giving it a fixed address in the router
            keeps it from changing.
          </p>
          <div className="tvc-manual">
            <TextField
              select
              size="small"
              label="Type"
              value={manual.type}
              onChange={(event) => setManual({ ...manual, type: event.target.value })}
            >
              {TV_TYPES.map((entry) => (
                <MenuItem key={entry.type} value={entry.type}>
                  {entry.label}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              size="small"
              label="IP address"
              placeholder="192.168.1.50"
              value={manual.host}
              onChange={(event) => setManual({ ...manual, host: event.target.value.trim() })}
              slotProps={{ htmlInput: { inputMode: "decimal", autoCapitalize: "off" } }}
            />
            <TextField
              size="small"
              label="Name (optional)"
              value={manual.name}
              onChange={(event) => setManual({ ...manual, name: event.target.value })}
            />
            <Button
              variant="contained"
              disabled={!manual.host || adding === manual.host}
              onClick={() => add(manual)}
            >
              Add TV
            </Button>
          </div>
          <p className="tvc-hint">{typeInfo(manual.type)?.hint}</p>
          {error && <Alert severity="error">{error}</Alert>}
        </section>
      </DialogContent>
    </Dialog>
  );
}

export default TvManager;
