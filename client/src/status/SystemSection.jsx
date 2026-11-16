import React from "react";
import { Link } from "react-router-dom";
import {
  AddToHomeScreenRounded,
  ChevronRightRounded,
  MonitorHeartRounded,
} from "@mui/icons-material";
import "../pages/StatusPage.css";

// Opened from the home screen (no browser bars) rather than in a tab.
const installed = () =>
  window.matchMedia?.("(display-mode: standalone)").matches ||
  window.navigator.standalone === true;

// The "System" section of Settings: the link to the System status page and
// how to put TV Hub on the phone's home screen. Uses the st-* styles.
function SystemSection() {
  const isInstalled = installed();
  return (
    <section className="st-section" aria-labelledby="st-system">
      <h2 className="st-section__heading" id="st-system">
        System
      </h2>
      <div className="st-card">
        <Link to="/status" className="st-row sys-link">
          <span className="st-row__icon" aria-hidden="true">
            <MonitorHeartRounded />
          </span>
          <div className="st-row__text">
            <div className="st-row__title">System status</div>
            <div className="st-row__hint">
              The Pi's temperature, power and memory, and what's connected
              right now.
            </div>
          </div>
          <ChevronRightRounded className="sys-link__chevron" aria-hidden="true" />
        </Link>

        <div className="st-row">
          <span className="st-row__icon" aria-hidden="true">
            <AddToHomeScreenRounded />
          </span>
          <div className="st-row__text">
            <div className="st-row__title">
              {isInstalled ? "On your home screen" : "Add to your home screen"}
              {isInstalled && <span className="st-tag st-tag--ok">Installed</span>}
            </div>
            <div className="st-row__hint">
              {isInstalled
                ? "TV Hub is running as an app."
                : "iPhone or iPad: in Safari tap Share, then Add to Home Screen. Android: in Chrome tap ⋮, then Add to Home screen. That makes a shortcut that opens in Chrome; Chrome only installs a full app from a site with a trusted certificate, which the Pi's own isn't."}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export default SystemSection;
