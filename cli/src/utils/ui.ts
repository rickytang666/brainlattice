import { stripVTControlCharacters } from 'node:util';
import { S_BAR, S_BAR_END, S_BAR_START, S_ERROR, S_STEP_SUBMIT, S_WARN } from '@clack/prompts';
import chalk from 'chalk';

// chalk doesn't read NO_COLOR itself
if (process.env.NO_COLOR) chalk.level = 0;

export const accent = chalk.hex('#07b7d6');

const INDENT = '   ';

let isRailOpen = false;

/** what goes before each line under a symbol: the rail's bar, or blank space when no rail is open */
export const gutter = (color: (text: string) => string = chalk.dim): string =>
  isRailOpen ? `${color(S_BAR)}  ` : INDENT;

export const railOnly = (...lines: string[]): string[] => (isRailOpen ? lines : []);

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** a server message placed after a comma */
export const midSentence = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** breaks text into lines that fit beside a symbol, never inside `backticks`, so a command can still be copied */
export function fit(text: string): string[] {
  // piped output has no width
  const width = (process.stdout.columns || Infinity) - INDENT.length;
  const lines = [''];
  for (const word of text.match(/(?:`[^`]*`|\S)+/g) ?? []) {
    const line = lines[lines.length - 1];
    const longer = line ? `${line} ${word}` : word;
    if (line && stripVTControlCharacters(longer).length > width) lines.push(word);
    else lines[lines.length - 1] = longer;
  }
  return lines;
}

/** `text` beside `symbol`, joined to the rail when one is open */
export function layOut(symbol: string, text: string, isLast = false): string {
  const [first, ...others] = text.split('\n').flatMap(fit);
  const indent = isLast ? INDENT : gutter();
  return [...railOnly(chalk.dim(S_BAR)), `${symbol}  ${first}`, ...others.map((line) => indent + line)].join('\n');
}

export function openRail(title: string): void {
  console.log(`${chalk.dim(S_BAR_START)}  ${chalk.bold(title)}`);
  isRailOpen = true;
}

export function closeRail(text: string, path?: string): void {
  console.log(layOut(chalk.dim(S_BAR_END), text, true));
  if (path) console.log(INDENT + chalk.dim(path));
  isRailOpen = false;
}

export const done = (text: string): void => console.log(layOut(chalk.green(S_STEP_SUBMIT), text));

/** an answer the command already had, shown like one given in a prompt */
export const answered = (question: string, answer: string): void => done(`${question}\n${chalk.dim(answer)}`);

export const warn = (text: string): void => console.error(layOut(chalk.yellow(S_WARN), sentence(text)));

/** the last line of a command that failed or was stopped, which also closes an open rail */
export function endWith(outcome: 'failed' | 'stopped', text: string): void {
  const color = outcome === 'failed' ? chalk.red : chalk.yellow;
  const symbol = outcome === 'failed' ? S_ERROR : S_WARN;
  console.error(
    isRailOpen ? layOut(chalk.dim(S_BAR_END), color(sentence(text)), true) : layOut(color(symbol), sentence(text)),
  );
  isRailOpen = false;
}
