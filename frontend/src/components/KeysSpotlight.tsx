import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { SPOTLIGHT_DISMISSED_KEY } from "../config";

const PAGE_GAP = 24;
const POINTER_HALF_WIDTH = 8;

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
    localStorage.setItem(SPOTLIGHT_DISMISSED_KEY, "1");
    onDismiss();
  };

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
      <div 
        className="fixed inset-0 z-[200] cursor-default" 
        onClick={dismiss} 
      />

      {/* highlight cut out */}
      <div
        className="fixed z-[201] rounded-[10px] pointer-events-none transition-all duration-300"
        style={{
          top: rect.top - 6,
          left: rect.left - 6,
          width: rect.width + 12,
          height: rect.height + 12,
          boxShadow: "0 0 0 9999px rgba(0,0,0,0.6)",
        }}
      >
        <div 
          className="absolute inset-0 pointer-events-auto cursor-pointer" 
          onClick={handleClickThrough} 
        />
      </div>

      {/* ring */}
      <div
        className="fixed z-[201] rounded-[10px] border-2 border-primary/50 pointer-events-none"
        style={{
          top: rect.top - 6,
          left: rect.left - 6,
          width: rect.width + 12,
          height: rect.height + 12,
        }}
      />

      {/* tool tip card */}
      <div
        className="fixed z-[202] pointer-events-auto flex flex-col animate-in fade-in slide-in-from-top-2 duration-500"
        style={{ top: rect.bottom + 16, left: cardLeft, width: cardWidth }}
      >
        {/* pointer triangle element */}
        <div
          className="w-0 h-0 border-l-[8px] border-r-[8px] border-b-[8px] border-l-transparent border-r-transparent border-b-primary relative top-[1px]"
          style={{ marginLeft: targetCenter - cardLeft - POINTER_HALF_WIDTH }}
        />
        
        {/* content */}
        <div className="bg-card border-2 border-primary/50 rounded-xl shadow-2xl p-4">
          <p className="text-xs leading-relaxed mb-4">
            You'll need an API key to start processing documents. Bring one from Anthropic, OpenAI, Gemini or OpenRouter.
          </p>
          <div className="flex justify-end gap-2">
            <button
              onClick={dismiss}
              className="text-xs font-medium text-muted-foreground hover:text-foreground px-3 py-1.5 rounded-md transition-colors"
            >
              Skip
            </button>
            <button
              onClick={handleClickThrough}
              className="text-xs font-medium bg-primary text-primary-foreground hover:brightness-110 px-3 py-1.5 rounded-md transition-colors shadow-sm"
            >
              Add key
            </button>
          </div>
        </div>
      </div>
    </>,
    document.body
  );
}
