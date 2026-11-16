import React, { useEffect, useRef } from "react";

// A saved clip playing on a loop in the second half of the screen, next to
// the TV's own picture. `paused` and `restart` (a counter: each change
// starts the clip over) come from the TV's controls or a phone.
function CompareClip({ src, name, paused, restart, onError }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (paused) video.pause();
    else video.play().catch(() => {});
  }, [paused, src]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || restart === 0) return;
    video.currentTime = 0;
  }, [restart]);

  return (
    <div className="watch-compare">
      <video
        ref={videoRef}
        className="watch-compare__video"
        src={src}
        autoPlay
        loop
        muted
        playsInline
        onError={onError}
      />
      <span className="watch-compare__label">CLIP · {name}</span>
    </div>
  );
}

export default CompareClip;
