import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";
import { SPOTLIGHT_DISMISSED_KEY } from "../config";
import { writeStored } from "../safeStorage";

const PAGE_GAP = 24;

interface KeysSpotlightProps {
  targetSelector: string;
  onDismiss: () => void;
}

export function KeysSpotlight({ targetSelector, onDismiss }: KeysSpotlightProps) {
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    const target = document.querySelector(targetSelector);
    if (!target) return;
    let settled = false;
    const measure = () => {
      if (settled) setRect(target.getBoundingClientRect());
    };

    // the sign in button loads late and pushes the target sideways, which only its parent's size reveals
    const observer = new ResizeObserver(measure);
    observer.observe(target.parentElement ?? target);
    window.addEventListener("resize", measure);
    // wait to ensure all initial UI animations (like Navbar sliding in) complete
    const tId = window.setTimeout(() => {
      settled = true;
      measure();
    }, 1200);

    return () => {
      window.clearTimeout(tId);
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [targetSelector]);

  const dismiss = () => {
    writeStored(SPOTLIGHT_DISMISSED_KEY, "1");
    onDismiss();
  };

  const onEscape = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // an Escape typed in a field behind the hint is meant for that field
    if (e.target instanceof Element && e.target.matches("input, textarea, select, [contenteditable]")) return;
    dismiss();
  });

  // the hint is invisible until measured, so an earlier Escape is meant for something else
  const showing = rect !== null;
  useEffect(() => {
    if (!showing) return;
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [showing]);

  const handleClickThrough = (e: React.MouseEvent) => {
    e.stopPropagation();
    const el = document.querySelector(targetSelector) as HTMLElement;
    if (el) el.click();
    dismiss();
  };

  if (!rect) return null;

  // the key button sits near the right edge, so a card centered on it would run off the window
  const cardWidth = Math.min(280, window.innerWidth - 2 * PAGE_GAP);
  const targetCenter = rect.left + rect.width / 2;
  const cardLeft = Math.max(PAGE_GAP, Math.min(targetCenter - cardWidth / 2, window.innerWidth - PAGE_GAP - cardWidth));

  return createPortal(
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        className="fixed inset-0 h-full w-full z-[200] cursor-default"
        onClick={dismiss}
      />

      {/* highlight cut out */}
      <div
        className="fixed z-[201] rounded-lg pointer-events-none"
        style={{
          top: rect.top - 6,
          left: rect.left - 6,
          width: rect.width + 12,
          height: rect.height + 12,
          boxShadow: "0 0 0 9999px color-mix(in srgb, var(--background) 60%, transparent)",
        }}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className="absolute inset-0 h-full w-full pointer-events-auto cursor-pointer"
          onClick={handleClickThrough}
        />
      </div>

      {/* ring */}
      <div
        className="fixed z-[201] rounded-lg border border-primary pointer-events-none"
        style={{
          top: rect.top - 6,
          left: rect.left - 6,
          width: rect.width + 12,
          height: rect.height + 12,
        }}
      />

      {/* tool tip card */}
      <div
        className="fixed z-[202] bg-card border border-border rounded-lg p-4"
        style={{ top: rect.bottom + 14, left: cardLeft, width: cardWidth }}
      >
        <p className="mb-4">
          You'll need an API key to start processing documents. Bring one from Anthropic, OpenAI, Gemini or OpenRouter.
        </p>
        <div className="flex justify-end gap-2">
          <button
            onClick={dismiss}
            className="h-[30px] px-3 rounded-md font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            Skip
          </button>
          <button
            onClick={handleClickThrough}
            className="h-[30px] px-3 rounded-md bg-primary font-medium text-primary-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--primary)_88%,var(--foreground))]"
          >
            Add key
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
