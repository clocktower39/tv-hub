import React from "react";
import { Link } from "react-router-dom";
import { ArrowBackRounded } from "@mui/icons-material";
import PageHeader from "../Components/PageHeader";
import { useHealth } from "../status/useHealth";
import { describeHealth, overallTone } from "../status/describeHealth";
import "./SettingsPage.css";
import "./StatusPage.css";

const TONE_WORDS = { ok: "OK", warn: "Warning", bad: "Problem", muted: "" };

function Row({ label, value, hint, tone }) {
  return (
    <li className={`sys-row sys-row--${tone}`}>
      <span className="sys-row__dot" aria-hidden="true" />
      <div className="sys-row__label">{label}</div>
      <div className="sys-row__value">
        {value}
        {/* The dot's meaning for screen readers. */}
        {TONE_WORDS[tone] && <span className="sys-sr"> ({TONE_WORDS[tone]})</span>}
      </div>
      {hint && <div className="sys-row__hint">{hint}</div>}
    </li>
  );
}

// How the Pi and everything connected to it are doing, in plain words.
// Refreshes by itself (see useHealth); reached from Settings.
function StatusPage() {
  const { data, error } = useHealth();
  const sections = data ? describeHealth(data) : [];
  // PageHeader shows "Server offline" by itself; with data, show the verdict.
  const pill = data && !error ? overallTone(sections) : undefined;

  return (
    <div className="st-page">
      <PageHeader title="System status" status={pill} />

      <main className="st-body sys-body">
        <Link to="/settings" className="sys-back">
          <ArrowBackRounded fontSize="small" />
          Settings
        </Link>

        {error && (
          <div className="sys-notice" role="alert">
            Can't reach the TV Hub server.
            {data ? " Showing the last answer; trying again every few seconds." : " Trying again every few seconds."}
          </div>
        )}
        {!data && !error && <div className="sys-notice">Checking…</div>}

        {sections.map((section) => (
          <section className="st-section" key={section.title}>
            <h2 className="st-section__heading">{section.title}</h2>
            {section.rows.length === 0 ? (
              <div className="st-card sys-empty">{section.empty}</div>
            ) : (
              <ul className={`st-card sys-list${error ? " sys-list--stale" : ""}`}>
                {section.rows.map((row, index) => (
                  // Rows keep their order, and two TVs can share a name.
                  <Row key={index} {...row} />
                ))}
              </ul>
            )}
          </section>
        ))}

        {data && !error && (
          <p className="sys-footnote">Updates every few seconds while this page is open.</p>
        )}
      </main>
    </div>
  );
}

export default StatusPage;
