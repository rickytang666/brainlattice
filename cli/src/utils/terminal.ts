import { errorMessage } from './errors.js';
import { endWith, warn } from './ui.js';

// what shells report for a program ended by ctrl+c
export const CANCELLED_EXIT_CODE = 130;

// requests that change something on the server are never cut off, so stopping can wait for one
const SLOW_STOP_MS = 300;
const SLOW_STOP_MESSAGE =
  'Stopping once the server answers. Press Ctrl+C again to quit now, though it may still finish the request.';

/** thrown when ctrl+c ends a command; the message tells the user what is still running */
export class Stopped extends Error {}

export class PromptCancelled extends Error {}

export const canPrompt = (): boolean => Boolean(process.stdin.isTTY && process.stdout.isTTY);

export const isPromptCancelled = (error: unknown): boolean => error instanceof PromptCancelled;

export function reportCancelled(message: string): void {
  endWith('stopped', message);
  process.exitCode = CANCELLED_EXIT_CODE;
}

export function reportError(error: unknown): void {
  if (error instanceof Stopped) {
    reportCancelled(error.message);
    return;
  }
  if (isPromptCancelled(error)) {
    reportCancelled('Cancelled.');
    return;
  }
  endWith('failed', errorMessage(error));
  process.exitCode = 1;
}

/** runs `work` with a signal that ctrl+c aborts, so the interactive shell survives it */
export async function stoppable<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let slowStopNotice: NodeJS.Timeout | undefined;
  // not `once`: the spinner's exit hook kills the process when it finds no other listener left
  const onCtrlC = () => {
    if (controller.signal.aborted) process.exit(CANCELLED_EXIT_CODE);
    controller.abort();
    slowStopNotice = setTimeout(() => warn(SLOW_STOP_MESSAGE), SLOW_STOP_MS);
  };
  process.on('SIGINT', onCtrlC);
  try {
    return await explainStop(controller.signal, 'Cancelled.', () => work(controller.signal));
  } finally {
    clearTimeout(slowStopNotice);
    process.off('SIGINT', onCtrlC);
  }
}

/** turns whatever error an aborted `work` fails with into `Stopped(message)`; the innermost message wins */
export async function explainStop<T>(signal: AbortSignal, message: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (signal.aborted && !(error instanceof Stopped)) throw new Stopped(message);
    throw error;
  }
}
