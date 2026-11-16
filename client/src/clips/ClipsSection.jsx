import React from "react";
import { Link } from "react-router-dom";
import { ChevronRightRounded, MovieRounded } from "@mui/icons-material";
import "../pages/StatusPage.css";

// The "Clips" section of Settings: the link to the Clips page. Uses the
// st-* styles, like the System section.
function ClipsSection() {
  return (
    <section className="st-section" aria-labelledby="st-clips">
      <h2 className="st-section__heading" id="st-clips">
        Clips
      </h2>
      <div className="st-card">
        <Link to="/clips" className="st-row sys-link">
          <span className="st-row__icon" aria-hidden="true">
            <MovieRounded />
          </span>
          <div className="st-row__text">
            <div className="st-row__title">Saved clips</div>
            <div className="st-row__hint">
              Replays kept on the Pi: watch them again, download them or share them with a QR
              code.
            </div>
          </div>
          <ChevronRightRounded className="sys-link__chevron" aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}

export default ClipsSection;
