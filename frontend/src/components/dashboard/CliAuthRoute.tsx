import { useUser, useAuth, SignIn } from "@clerk/react";
import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { IconCircleCheck } from "@tabler/icons-react";
import { parseCliCallback } from "../../cliCallback";
import { ErrorMessage, LoadingMessage } from "../Message";

const CLI_JWT_TEMPLATE = "cli";
const PAGE = "flex h-full w-full flex-col items-center justify-center gap-3 px-4 pt-[60px] text-center";
const HEADING = "font-serif text-[34px] font-medium leading-[40px] tracking-[-0.022em] text-balance";

// a reload can only help when the same link might work a second time
interface Failure {
  message: string;
  canRetry: boolean;
}

export default function CliAuthRoute() {
  const { user, isLoaded } = useUser();
  const { getToken } = useAuth();
  const { pathname, search } = useLocation();
  const [searchParams] = useSearchParams();
  const redirectUri = searchParams.get("redirect_uri");
  
  const [status, setStatus] = useState<"processing" | "success" | "error">("processing");
  const [failure, setFailure] = useState<Failure | null>(null);

  useEffect(() => {
    async function handoffToCli() {
      if (!isLoaded || !user) return;
      const fail = (message: string, canRetry = false) => {
        setStatus("error");
        setFailure({ message, canRetry });
      };
      if (!redirectUri) {
        return fail("This page needs a link from the CLI. Run 'brainlattice login' in your terminal and use the page it opens.");
      }

      const callbackUrl = parseCliCallback(redirectUri);
      if (!callbackUrl) {
        return fail("This link didn't come from the BrainLattice CLI. Run 'brainlattice login' and use the page it opens.");
      }

      // clerk's default token lives 60s, too short to store; the cli template in the Clerk dashboard extends it
      const token = await getToken({ template: CLI_JWT_TEMPLATE }).catch(() => null);
      if (!token) return fail("Couldn't create a login for the CLI. Try again in a moment.", true);

      callbackUrl.searchParams.set("user_id", user.id);
      callbackUrl.searchParams.set("token", token);

      // ping the cli in the background
      const res = await fetch(callbackUrl.toString()).catch(() => null);
      if (!res) {
        return fail(
          "Couldn't reach your terminal. If 'brainlattice login' is still running, try again. If not, run it again and use the page it opens.",
          true,
        );
      }
      if (!res.ok) {
        return fail("Your terminal didn't accept this login. Close this tab and use the newest one that 'brainlattice login' opened.");
      }
      setStatus("success");
    }

    handoffToCli();
  }, [isLoaded, user, redirectUri, getToken]);

  if (!isLoaded) {
    return (
      <div className={PAGE}>
        <LoadingMessage>Loading sign-in</LoadingMessage>
      </div>
    );
  }

  // if user is not logged in, show the clerk sign in box 
  if (!user) {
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

  return (
    <div className={PAGE}>
      {status === "processing" && (
        <>
          <h1 className={HEADING}>Linking your terminal</h1>
          <LoadingMessage>Sending your login to the terminal</LoadingMessage>
        </>
      )}

      {status === "success" && (
        <>
          <IconCircleCheck className="h-7 w-7 text-primary" stroke={1.75} />
          <h1 className={HEADING}>Your terminal is linked</h1>
          <p className="text-muted-foreground">You can close this tab and go back to your terminal.</p>
        </>
      )}

      {status === "error" && failure && (
        <>
          <h1 className={HEADING}>Couldn't link your terminal</h1>
          <ErrorMessage
            className="max-w-[520px]"
            action={failure.canRetry ? "Try again" : undefined}
            onAction={() => window.location.reload()}
          >
            {failure.message}
          </ErrorMessage>
        </>
      )}
    </div>
  );
}
