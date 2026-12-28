import { S_BAR, S_ERROR, S_STEP_SUBMIT, unicode } from '@clack/prompts';
import chalk from 'chalk';
import ora from 'ora';
import { accent, layOut, railOnly } from './ui.js';

const FRAMES = unicode ? ['◒', '◐', '◓', '◑'] : ['•', 'o', 'O', '0'];

const canAnimate = (stream: NodeJS.WriteStream): boolean =>
  Boolean(stream.isTTY && process.env.TERM !== 'dumb' && !process.env.CI);

export function formatElapsed(startedAt: number): string {
  const seconds = Math.floor((performance.now() - startedAt) / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

async function spin<T>(stream: NodeJS.WriteStream, line: () => string, work: () => Promise<T>): Promise<T> {
  const spinner = ora({
    stream,
    // the rail's bar is part of each frame, so a message printed meanwhile lands above both
    spinner: { interval: 80, frames: FRAMES.map((frame) => [...railOnly(chalk.dim(S_BAR)), accent(frame)].join('\n')) },
    color: undefined,
    suffixText: line,
    isSilent: !canAnimate(stream),
    // ora's default swallows ctrl+c: it puts the terminal in raw mode, and outside the shell nothing reads the key
    discardStdin: false,
  }).start();
  try {
    return await work();
  } finally {
    spinner.stop();
  }
}

/** a spinner that leaves nothing behind, on stderr so it never ends up in piped output */
export const loading = <T>(text: string, work: () => Promise<T>): Promise<T> => spin(process.stderr, () => text, work);

/** shows `active` and the time it has taken while `work` runs, then leaves a finished line behind */
export async function step<T>(
  active: string,
  finished: string,
  work: (relabel: (text: string) => void) => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  let label = active;
  const line = () => `${label} ${chalk.dim(`[${formatElapsed(startedAt)}]`)}`;
  const leave = (symbol: string) => console.log(layOut(symbol, line()));
  try {
    const result = await spin(process.stdout, line, () => work((text) => (label = text)));
    label = finished;
    leave(chalk.green(S_STEP_SUBMIT));
    return result;
  } catch (error) {
    // the closing line says what went wrong, so this one stays quiet
    leave(chalk.dim(S_ERROR));
    throw error;
  }
}
