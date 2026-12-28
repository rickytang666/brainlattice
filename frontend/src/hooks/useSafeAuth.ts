import { useAuth } from "@clerk/react";

function useSignedOut() {
  return {
    userId: null,
    isLoaded: true,
    isSignedIn: false,
  };
}

/** Clerk's useAuth, or a signed-out stand-in when there's no Clerk key, as in local development. */
export const useSafeAuth = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ? useAuth : useSignedOut;
