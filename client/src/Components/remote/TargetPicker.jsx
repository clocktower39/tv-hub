import React from "react";
import { Drawer } from "@mui/material";
import {
  AddRounded,
  CableRounded,
  CheckRounded,
  TvRounded,
} from "@mui/icons-material";

export function TargetIcon({ type }) {
  return type === "cec" ? (
    <CableRounded fontSize="small" />
  ) : (
    <TvRounded fontSize="small" />
  );
}

// Bottom sheet: which TV the remote controls.
function TargetPicker({ open, targets, selectedId, onSelect, onManage, onClose }) {
  return (
    <Drawer
      anchor="bottom"
      open={open}
      onClose={onClose}
      slotProps={{ paper: { className: "tvc-sheet" } }}
    >
      <div className="tvc-sheet__grip" aria-hidden="true" />
      <h2 className="tvc-sheet__title">Control which TV?</h2>
      <ul className="tvc-pick">
        {targets.map((target) => (
          <li key={target.id}>
            <button
              type="button"
              className={`tvc-pick__item${
                target.id === selectedId ? " tvc-pick__item--on" : ""
              }`}
              onClick={() => onSelect(target.id)}
            >
              <span className="tvc-pick__icon">
                <TargetIcon type={target.type} />
              </span>
              <span className="tvc-pick__text">
                <span className="tvc-pick__name">{target.name}</span>
                <span className="tvc-pick__meta">
                  {target.typeLabel}
                  {target.host ? ` · ${target.host}` : ""}
                  {target.type !== "cec" && !target.paired ? " · not paired" : ""}
                </span>
              </span>
              {target.id === selectedId && <CheckRounded className="tvc-pick__check" />}
            </button>
          </li>
        ))}
        <li>
          <button type="button" className="tvc-pick__item tvc-pick__item--add" onClick={onManage}>
            <span className="tvc-pick__icon">
              <AddRounded fontSize="small" />
            </span>
            <span className="tvc-pick__text">
              <span className="tvc-pick__name">Add or manage smart TVs</span>
              <span className="tvc-pick__meta">Samsung, LG, Roku, Android / Google TV</span>
            </span>
          </button>
        </li>
      </ul>
    </Drawer>
  );
}

export default TargetPicker;
