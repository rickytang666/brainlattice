import { useEffect, useRef, useState } from "react";

function hasFiles(e: DragEvent): boolean {
  return !!e.dataTransfer?.types.includes("Files");
}

// the returned stop is for the overlay's own dragleave, see the caller
export function useFileDrop(onDrop: (files: File[]) => void, showOverlay: boolean) {
  const [dragging, setDragging] = useState(false);
  const latest = useRef({ onDrop, showOverlay });

  useEffect(() => {
    latest.current = { onDrop, showOverlay };
  });

  useEffect(() => {
    const enter = (e: DragEvent) => {
      if (hasFiles(e) && latest.current.showOverlay) setDragging(true);
    };
    // without this the browser opens a dropped file in place of the site
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    // a layer above the overlay, or a drag that leaves before it is drawn, keeps the overlay's own dragleave from firing
    const leave = (e: DragEvent) => {
      const outside =
        e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight;
      if (outside) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      latest.current.onDrop([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  return { dragging, stopDragging: () => setDragging(false) };
}
