import { Link, useLocation } from "react-router-dom";
import { Show, SignInButton, UserButton } from "@clerk/react";
import { IconBrandGithub, IconSettings, IconKey } from "@tabler/icons-react";
import { ThemeToggle } from "../ThemeToggle";
import { Logo } from "../Logo";

interface NavbarProps {
  onOpenConfig: () => void;
  hasKey: boolean;
  // a page fills these elements with its own crumb and menu button
  crumbSlotRef: (slot: HTMLDivElement | null) => void;
  menuSlotRef: (slot: HTMLDivElement | null) => void;
}

export function Navbar({ onOpenConfig, hasKey, crumbSlotRef, menuSlotRef }: NavbarProps) {
  const location = useLocation();
  const isLanding = location.pathname === "/";

  return (
    <div
      className={`absolute top-0 left-0 right-0 z-50 h-[60px] px-6 flex items-center justify-between gap-4 ${
        isLanding ? "" : "bg-background border-b border-border"
      }`}
    >
      <div className="group flex items-center gap-4 min-w-0 flex-1">
        <Link
          to="/"
          // a link to the page you're on doesn't scroll by itself
          onClick={() => window.scrollTo(0, 0)}
          aria-label="BrainLattice"
          className="flex items-center gap-2 shrink-0 text-base font-semibold"
        >
          <Logo className="w-[22px] h-[22px] text-logo" />
          <span className="max-sm:group-has-[[data-crumb]]:hidden">BrainLattice</span>
        </Link>
        <div ref={crumbSlotRef} className="flex min-w-0 flex-1" />
      </div>

      <div className="flex items-center gap-1.5 shrink-0 text-muted-foreground">
        <a
          href="https://github.com/rickytang666/brainlattice"
          target="_blank"
          rel="noopener noreferrer"
          className="hidden md:flex items-center gap-[7px] mr-1.5 py-[5px] pl-2.5 pr-[13px] rounded-full border border-border hover:bg-muted hover:text-foreground transition-colors"
        >
          <IconBrandGithub className="w-[18px] h-[18px]" stroke={1.75} />
          Star on GitHub
        </a>

        {/* contents, so the row has no extra gap while this is empty */}
        <div ref={menuSlotRef} className="contents" />
        <ThemeToggle />

        <button
          data-spotlight="key-button"
          onClick={onOpenConfig}
          className="flex items-center justify-center w-[30px] h-[30px] rounded-md hover:bg-muted hover:text-foreground transition-colors"
          title={hasKey ? "API key set" : "Add your API key"}
        >
          {hasKey ? (
            <IconSettings className="w-4 h-4" stroke={1.75} />
          ) : (
            <IconKey className="w-4 h-4" stroke={1.75} />
          )}
        </button>

        {import.meta.env.VITE_CLERK_PUBLISHABLE_KEY && (
          <div className="flex items-center ml-2">
            <Show when="signed-out">
              <SignInButton mode="modal">
                <button className="h-[30px] px-3 rounded-full border border-border font-medium text-foreground hover:bg-muted transition-colors">
                  Sign in
                </button>
              </SignInButton>
            </Show>
            <Show when="signed-in">
              <UserButton appearance={{ elements: { avatarBox: "w-[26px] h-[26px] rounded-full" } }} />
            </Show>
          </div>
        )}
      </div>
    </div>
  );
}
