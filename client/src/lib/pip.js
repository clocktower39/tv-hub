import { useEffect, useState } from "react";

// Picture-in-picture for a <video>: the standard API (Chrome, Android,
// Edge, desktop Safari) or Safari's presentation mode (iPhone, iPad).

export function pipSupported() {
  if (typeof document === "undefined") return false;
  if (document.pictureInPictureEnabled) return true;
  const probe = document.createElement("video");
  return typeof probe.webkitSupportsPresentationMode === "function" &&
    probe.webkitSupportsPresentationMode("picture-in-picture");
}

export function isInPip(video) {
  if (!video) return false;
  if (document.pictureInPictureElement === video) return true;
  return video.webkitPresentationMode === "picture-in-picture";
}

// Resolves to whether PiP is now on. Must run from a tap.
export async function togglePip(video) {
  if (!video) return false;
  if (isInPip(video)) {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else video.webkitSetPresentationMode?.("inline");
    return false;
  }
  if (video.requestPictureInPicture && document.pictureInPictureEnabled) {
    await video.requestPictureInPicture();
    return true;
  }
  if (video.webkitSetPresentationMode) {
    video.webkitSetPresentationMode("picture-in-picture");
    return true;
  }
  return false;
}

export function closePip() {
  if (document.pictureInPictureElement) {
    document.exitPictureInPicture().catch(() => {});
  }
}

// Whether `video` is in PiP right now (follows the window's own close
// button too).
export function usePipActive(video) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!video) return undefined;
    const update = () => setActive(isInPip(video));
    video.addEventListener("enterpictureinpicture", update);
    video.addEventListener("leavepictureinpicture", update);
    video.addEventListener("webkitpresentationmodechanged", update);
    return () => {
      video.removeEventListener("enterpictureinpicture", update);
      video.removeEventListener("leavepictureinpicture", update);
      video.removeEventListener("webkitpresentationmodechanged", update);
    };
  }, [video]);
  return active && isInPip(video);
}
