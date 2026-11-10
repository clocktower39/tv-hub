import React, { useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";
import {
  DeleteOutlineRounded,
  FileDownloadRounded,
  IosShareRounded,
} from "@mui/icons-material";
import { discardRecording } from "./sessionRecorder";
import { formatDuration } from "../lib/format";

function pad(value) {
  return String(value).padStart(2, "0");
}

function formatSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

function fileName(part, index, count) {
  const date = new Date(part.startedAt);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}`;
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(
    date.getSeconds()
  )}`;
  const suffix = count > 1 ? `-part${index + 1}` : "";
  const extension = part.mimeType.includes("mp4") ? "mp4" : "webm";
  return `recording-${day}-${time}${suffix}.${extension}`;
}

function toFiles(recording) {
  const count = recording.parts.length;
  return recording.parts.map(
    (part, index) =>
      new File([part.blob], fileName(part, index, count), {
        type: part.blob.type,
      })
  );
}

function canShareFiles(files) {
  if (typeof File !== "function" || !navigator.canShare) return false;
  try {
    return navigator.canShare({ files });
  } catch {
    return false;
  }
}

function download(file) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function RecordingRow({ recording }) {
  const [files] = useState(() => toFiles(recording));
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [shared, setShared] = useState(false);
  // Indexes of parts downloaded one by one (no share sheet, or it failed).
  const [downloaded, setDownloaded] = useState(() => new Set());
  const [perPart, setPerPart] = useState(() => !canShareFiles(files));
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  const started = new Date(recording.startedAt);
  const saved = shared || downloaded.size === files.length;

  // Share opens the phone's share sheet (on iPhone: "Save Video" puts it in
  // Photos). Without it, each part gets its own button: browsers block
  // several downloads started by one tap.
  const share = async () => {
    try {
      await navigator.share({ files });
      setShared(true);
    } catch (error) {
      if (error.name !== "AbortError") setPerPart(true);
    }
  };

  const downloadPart = (index) => {
    download(files[index]);
    setDownloaded((current) => new Set(current).add(index));
  };

  return (
    <li className="rec-row">
      <div className="rec-row__text">
        <div className="rec-row__title">
          {started.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}{" "}
          · {formatDuration(recording.endedAt - recording.startedAt)}
        </div>
        <div className="rec-row__hint">
          {formatSize(bytes)}
          {files.length > 1 ? ` · ${files.length} files` : ""}
          {saved ? " · saved" : ""}
        </div>
      </div>
      <Button
        color={confirmDiscard ? "error" : "inherit"}
        startIcon={<DeleteOutlineRounded />}
        onClick={() => {
          if (confirmDiscard || saved) discardRecording(recording.id);
          else setConfirmDiscard(true);
        }}
      >
        {confirmDiscard ? "Discard?" : saved ? "Done" : "Discard"}
      </Button>
      {perPart ? (
        files.map((file, index) => (
          <Button
            key={file.name}
            variant={downloaded.has(index) ? "outlined" : "contained"}
            startIcon={<FileDownloadRounded />}
            onClick={() => downloadPart(index)}
          >
            {files.length > 1 ? `Part ${index + 1}` : "Save"}
          </Button>
        ))
      ) : (
        <Button
          variant="contained"
          startIcon={<IosShareRounded />}
          onClick={share}
        >
          Save
        </Button>
      )}
    </li>
  );
}

// Lists full-quality recordings that haven't been saved off the page yet.
function RecordingsDialog({ open, recordings, onClose }) {
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Full-quality recordings</DialogTitle>
      <DialogContent>
        <p className="rec-intro">
          Recorded on this phone at full camera quality. Save them to keep
          them. They are lost if this page is closed or reloaded.
        </p>
        <ul className="rec-list">
          {recordings.map((recording) => (
            <RecordingRow key={recording.id} recording={recording} />
          ))}
        </ul>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Later</Button>
      </DialogActions>
    </Dialog>
  );
}

export default RecordingsDialog;
