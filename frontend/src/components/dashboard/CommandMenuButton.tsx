import { createPortal } from "react-dom";
import { IconMenu2 } from "@tabler/icons-react";

// both keys work everywhere, so a wrong guess still names a working shortcut
const SHORTCUT = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";

interface CommandMenuButtonProps {
  slot: HTMLElement | null;
  onOpen: () => void;
}

export function CommandMenuButton({ slot, onOpen }: CommandMenuButtonProps) {
  return (
    slot &&
    createPortal(
      <button
        onClick={onOpen}
        aria-label="Open the command menu"
        title="Open the command menu"
        className="flex items-center justify-center gap-1.5 h-[30px] w-[30px] sm:w-auto sm:px-2 rounded-md whitespace-nowrap hover:bg-muted hover:text-foreground transition-colors"
      >
        <IconMenu2 className="w-4 h-4" stroke={1.75} />
        <span className="max-sm:hidden">{SHORTCUT}</span>
      </button>,
      slot,
    )
  );
}
