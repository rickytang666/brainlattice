import { useSession, SignIn } from "@clerk/react";
import type { SessionResource, UserResource } from "@clerk/react/types";
import { useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { IconCircleCheck } from "@tabler/icons-react";
import { parseCliCallback } from "../../cliCallback";
import { ErrorMessage, LoadingMessage } from "../Message";

const CLI_JWT_TEMPLATE = "cli";
const PAGE = "flex h-full w-full flex-col items-center justify-center gap-3 px-4 pt-[60px] text-center";
const HEADING = "font-serif text-[34px] font-medium leading-[40px] tracking-[-0.022em] text-balance outline-none";

// each click removes its button, so focus moves to the new heading, which also reads it to a screen reader
const focusOnMount = (heading: HTMLElement | null) => heading?.focus();

// trying again can only help when the same link might work a second time
interface Failure {
  message: string;
  canRetry: boolean;
}

export default function CliAuthRoute() {
  const { session, isLoaded } = useSession();
  const { pathname, search } = useLocation();
  const [searchParams] = useSearchParams();
  const callbackUrl = parseCliCallback(searchParams.get("redirect_uri") ?? "");

  if (!callbackUrl) {
    return (
      <LinkFailure
        message={
          searchParams.has("redirect_uri")
            ? "This link didn't come from the BrainLattice CLI. Run 'brainlattice login' and use the page it opens."
            : "This page needs a link from the CLI. Run 'brainlattice login' in your terminal and use the page it opens."
        }
      />
    );
  }

  if (!isLoaded) {
    return (
      <div className={PAGE}>
        <LoadingMessage>Loading sign-in</LoadingMessage>
      </div>
    );
  }

  // if user is not logged in, show the clerk sign in box
  if (!session?.user) {
    // clerk goes to the home page by default, and then the cli never hears back
    const thisPage = pathname + search;
    return (
      <div className={PAGE}>
        <h1 className={HEADING}>Sign in to link your terminal</h1>
        <p className="mb-5 text-muted-foreground">Sign in to let the BrainLattice CLI use your account.</p>
        <SignIn routing="hash" withSignUp forceRedirectUrl={thisPage} signUpForceRedirectUrl={thisPage} />
      </div>
    );
  }

  // the key drops the result of a login sent for another account
  return <LinkTerminal key={session.user.id} session={session} user={session.user} callbackUrl={callbackUrl} />;
}

interface LinkTerminalProps {
  session: SessionResource;
  user: UserResource;
  callbackUrl: URL;
}

function LinkTerminal({ session, user, callbackUrl }: LinkTerminalProps) {
  const email = user.primaryEmailAddress?.emailAddress;
  const [status, setStatus] = useState<"idle" | "sending" | "success">("idle");
  const [failure, setFailure] = useState<Failure | null>(null);

  // the login must only leave this page on a click, since any site can open this page
  async function sendLogin() {
    if (status !== "idle") return;
    setStatus("sending");
    const fail = (message: string, canRetry = false) => {
      setFailure({ message, canRetry });
      setStatus("idle");
    };

    // clerk's default token lives 60s, too short to store; the cli template in the Clerk dashboard extends it
    // not useAuth's getToken: during an account switch it can return the token of an account the page doesn't show yet
    const token = await session.getToken({ template: CLI_JWT_TEMPLATE, skipCache: true }).catch(() => null);
    if (!token) return fail("Couldn't create a login for the CLI. Try again in a moment.", true);

    const target = new URL(callbackUrl);
    target.searchParams.set("user_id", user.id);
    target.searchParams.set("token", token);

    // ping the cli in the background
    const res = await fetch(target).catch(() => null);
    if (!res) {
      return fail(
        "Couldn't reach your terminal. If 'brainlattice login' is still running, try again. If not, run it again and use the page it opens.",
        true,
      );
    }
    if (!res.ok) {
      return fail(
        "Your terminal didn't accept this login. Close this tab and use the newest one that 'brainlattice login' opened.",
      );
    }
    setStatus("success");
  }

  if (status === "sending") {
    return (
      <div className={PAGE}>
        <h1 ref={focusOnMount} tabIndex={-1} className={HEADING}>
          Linking your terminal
        </h1>
        <LoadingMessage>Sending your login to the terminal</LoadingMessage>
      </div>
    );
  }

  if (status === "success") {
    return (
      <div className={PAGE}>
        <IconCircleCheck className="h-7 w-7 text-primary" stroke={1.75} />
        <h1 ref={focusOnMount} tabIndex={-1} className={HEADING}>
          Your terminal is linked
        </h1>
        <p className="text-muted-foreground">You can close this tab and go back to your terminal.</p>
      </div>
    );
  }

  if (failure) {
    return (
      <LinkFailure
        message={failure.message}
        onRetry={failure.canRetry ? sendLogin : undefined}
        headingRef={focusOnMount}
      />
    );
  }

  return (
    <div className={PAGE}>
      <h1 className={HEADING}>Link your terminal</h1>
      <p className="mb-2 max-w-[520px] text-muted-foreground [overflow-wrap:anywhere]">
        This lets the BrainLattice CLI on this computer use your account{email && `, ${email}`}.
      </p>
      <button
        onClick={sendLogin}
        className="h-[30px] px-3 rounded-md bg-primary font-medium text-primary-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--primary)_88%,var(--foreground))]"
      >
        Link your terminal
      </button>
    </div>
  );
}

interface LinkFailureProps {
  message: string;
  onRetry?: () => void;
  headingRef?: (heading: HTMLElement | null) => void;
}

function LinkFailure({ message, onRetry, headingRef }: LinkFailureProps) {
  return (
    <div className={PAGE}>
      <h1 ref={headingRef} tabIndex={-1} className={HEADING}>
        Couldn't link your terminal
      </h1>
      <ErrorMessage className="max-w-[520px]" action={onRetry && "Try again"} onAction={onRetry}>
        {message}
      </ErrorMessage>
    </div>
  );
}
