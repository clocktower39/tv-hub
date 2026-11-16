import React, { useState } from "react";
import { CircularProgress } from "@mui/material";
import { AddRounded, EditRounded, KeyboardRounded } from "@mui/icons-material";
import { useServer } from "../../context/ServerContext";
import { tvApi } from "../../tvs/api";
import { useKeyFeedback } from "./keyFeedback";

// The row of custom buttons above the remote. Each runs its steps on the
// server (open an app, press keys, wait …), so a long sequence finishes
// even if the phone locks. TVs that take typed text get a Keyboard chip
// in front.
function Shortcuts({ target, buttons, onEdit, onKeyboard }) {
  const { apiBase } = useServer();
  const report = useKeyFeedback();
  const [running, setRunning] = useState(null);

  const run = async (button) => {
    navigator.vibrate?.(10);
    setRunning(button.id);
    try {
      await tvApi(apiBase, `/${encodeURIComponent(target.id)}/run`, {
        method: "POST",
        body: { buttonId: button.id },
      });
    } catch (error) {
      report(error.message);
    } finally {
      setRunning(null);
    }
  };

  return (
    <div className="tvc-shortcuts" role="group" aria-label="Shortcuts">
      <div className="tvc-shortcuts__scroll">
        {target.text && (
          <button
            type="button"
            className="tvc-chip tvc-chip--default"
            onClick={onKeyboard}
            aria-label="Type on the TV with this phone's keyboard"
          >
            <KeyboardRounded fontSize="inherit" />
            Keyboard
          </button>
        )}
        {buttons.map((button) => (
          <button
            key={button.id}
            type="button"
            className={`tvc-chip tvc-chip--${button.color}`}
            onClick={() => run(button)}
            disabled={running === button.id}
          >
            {running === button.id && <CircularProgress size={12} color="inherit" />}
            {button.label}
          </button>
        ))}
        <button
          type="button"
          className="tvc-chip tvc-chip--ghost"
          onClick={onEdit}
          aria-label={buttons.length ? "Edit shortcuts" : "Add a shortcut"}
        >
          {buttons.length ? <EditRounded fontSize="inherit" /> : <AddRounded fontSize="inherit" />}
          {buttons.length ? "Edit" : "Add shortcut"}
        </button>
      </div>
    </div>
  );
}

export default Shortcuts;
