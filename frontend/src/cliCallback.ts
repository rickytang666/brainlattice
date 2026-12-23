// must match the address `login` listens on in cli/src/commands/auth.ts
const CALLBACK_ORIGIN = "http://127.0.0.1:4135";
const CALLBACK_PATH = "/callback";

// the address comes from the link, so accepting any other one would send the login token to whoever wrote the link
export function parseCliCallback(redirectUri: string): URL | null {
  try {
    const url = new URL(redirectUri);
    return url.origin === CALLBACK_ORIGIN && url.pathname === CALLBACK_PATH ? url : null;
  } catch {
    return null;
  }
}
