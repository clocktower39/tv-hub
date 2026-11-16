import React, { useState } from "react";
import { Alert, Button } from "@mui/material";
import { LockOpenRounded, LockRounded } from "@mui/icons-material";
import { useServer } from "../context/ServerContext";
import { lockAdmin, saveAdminPin, unlockAdmin, validPin } from "./adminStore";
import { useAdminStatus } from "./useAdmin";
import PinField from "./PinField";
import "./admin.css";

const PROTECTS =
  "With a PIN, adding, pairing, renaming and removing smart TVs and editing remote buttons ask for it once per phone. Using the remote stays open to everyone.";

// The "Admin PIN" section of Settings: set, change or remove the PIN, and
// lock or unlock this phone. Uses the Settings page's st-* styles.
function AdminPinSection({ onNotice }) {
  const { apiBase } = useServer();
  const status = useAdminStatus();
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const pinSet = Boolean(status?.pinSet);
  const locked = pinSet && !status.unlocked;

  const act = async (work, notice) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
      setPin("");
      onNotice?.(notice);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  };

  const unlock = () => act(() => unlockAdmin(apiBase, pin), "This phone is unlocked");
  const save = () =>
    act(() => saveAdminPin(apiBase, pin), pinSet ? "Admin PIN changed" : "Admin PIN set");
  const remove = () => act(() => saveAdminPin(apiBase, ""), "Admin PIN removed");
  const lock = () => act(() => lockAdmin(apiBase), "This phone is locked");

  let title = "Checking…";
  if (status?.offline) title = "Can't reach the server";
  else if (locked) title = "On · this phone is locked";
  else if (pinSet) title = "On · this phone is unlocked";
  else if (status) title = "Off";

  return (
    <section className="st-section" aria-labelledby="st-admin">
      <h2 className="st-section__heading" id="st-admin">
        Admin PIN
      </h2>
      <div className="st-card">
        <div className="st-row">
          <span className="st-row__icon" aria-hidden="true">
            {pinSet ? <LockRounded /> : <LockOpenRounded />}
          </span>
          <div className="st-row__text">
            <div className="st-row__title">{title}</div>
            <div className="st-row__hint">
              {status && !status.offline && !pinSet
                ? `Anyone on the Wi-Fi can change the setup. ${PROTECTS}`
                : PROTECTS}
            </div>
          </div>
        </div>

        {status && !status.offline && (
          <div className="st-field">
            {locked ? (
              <PinField
                label="Current PIN"
                helperText="Enter the PIN to unlock this phone, then change or remove it here."
                value={pin}
                onChange={setPin}
                onEnter={unlock}
                disabled={busy}
              />
            ) : (
              <PinField
                label={pinSet ? "New PIN" : "PIN"}
                helperText="4 to 8 digits. Forgotten PINs can only be reset on the Pi itself."
                value={pin}
                onChange={setPin}
                onEnter={() => validPin(pin) && save()}
                disabled={busy}
              />
            )}
            {error && <Alert severity="error">{error}</Alert>}
            <div className="st-actions admin-actions">
              {locked && (
                <Button variant="contained" onClick={unlock} disabled={busy || !pin}>
                  Unlock
                </Button>
              )}
              {pinSet && !locked && (
                <>
                  <Button variant="outlined" onClick={lock} disabled={busy}>
                    Lock
                  </Button>
                  <Button variant="outlined" onClick={remove} disabled={busy}>
                    Remove
                  </Button>
                </>
              )}
              {!locked && (
                <Button
                  variant="contained"
                  onClick={save}
                  disabled={busy || !validPin(pin)}
                >
                  {pinSet ? "Change" : "Set PIN"}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export default AdminPinSection;
