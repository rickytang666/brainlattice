import { createInterface } from 'node:readline';
import { isCancel, PasswordPrompt, type Prompt, SelectPrompt, settings, TextPrompt } from '@clack/core';
import {
  limitOptions,
  S_BAR,
  S_BAR_END,
  S_ERROR,
  S_RADIO_ACTIVE,
  S_RADIO_INACTIVE,
  S_STEP_ACTIVE,
  S_STEP_SUBMIT,
} from '@clack/prompts';
import chalk from 'chalk';
import { cleanKey } from './llmKey.js';
import { PromptCancelled } from './terminal.js';
import { accent, fit, gutter, railOnly } from './ui.js';

// clack also cancels on esc, which in the shell would close the whole program
settings.aliases.delete('escape');

const CTRL_D = '\x04';
const MAX_CHOICES = 10;

async function ask<T>(prompt: Prompt<T>): Promise<T> {
  // ctrl+d on an empty line closes the input, and clack would then never answer
  let wasEmpty = true;
  prompt.on('key', (char) => {
    if (char === CTRL_D && wasEmpty) prompt.state = 'cancel';
    wasEmpty = !prompt.userInput;
  });
  const answer = await prompt.prompt();
  if (isCancel(answer)) throw new PromptCancelled();
  return answer as T;
}

/** clack draws the cursor in inverse text, which is invisible without color */
function withCursor({
  userInput,
  cursor,
  userInputWithCursor,
}: Pick<TextPrompt, 'userInput' | 'cursor' | 'userInputWithCursor'>): string {
  return chalk.level > 0 ? userInputWithCursor : `${userInput.slice(0, cursor)}█${userInput.slice(cursor)}`;
}

function draw({ state }: Pick<Prompt<unknown>, 'state'>, message: string, body: string[], answer: string): string {
  const header = (symbol: string) => [...railOnly(chalk.dim(S_BAR)), `${symbol}  ${message}`];
  const lines = {
    submit: () => [...header(chalk.green(S_STEP_SUBMIT)), ...fit(answer).map((line) => gutter() + chalk.dim(line))],
    cancel: () => header(chalk.dim(S_ERROR)),
    open: () => [
      ...header(accent(S_STEP_ACTIVE)),
      ...body.map((line) => gutter(accent) + line),
      ...railOnly(accent(S_BAR_END)),
    ],
  };
  return lines[state === 'submit' || state === 'cancel' ? state : 'open']().join('\n');
}

const drawHint = (hint: string): string[] => fit(hint).map((line) => chalk.dim(line));

const drawChoice = (label: string, isActive: boolean): string =>
  isActive ? `${accent(S_RADIO_ACTIVE)} ${label}` : chalk.dim(`${S_RADIO_INACTIVE} ${label}`);

export interface Choice<T> {
  label: string;
  hint?: string;
  value: T;
}

export function choose<T>(message: string, choices: Choice<T>[], initialValue?: T): Promise<T> {
  return ask<T>(
    new SelectPrompt<Choice<T>>({
      options: choices,
      initialValue,
      render() {
        const lines = limitOptions({
          cursor: this.cursor,
          options: choices,
          maxItems: MAX_CHOICES,
          columnPadding: 3,
          style: ({ label, hint }, isActive) => drawChoice(label, isActive) + (hint ? chalk.dim(`  ${hint}`) : ''),
        });
        return draw(this, message, lines, choices[this.cursor].label);
      },
    }),
  );
}

/** clack's own yes or no prompt answers on a single key press, too easy to hit by accident */
export const confirm = (message: string): Promise<boolean> =>
  choose(
    message,
    [
      { label: 'Yes', value: true },
      { label: 'No', value: false },
    ],
    false,
  );

export function enterText(
  message: string,
  { example, current }: { example: string; current?: string },
): Promise<string> {
  return ask<string>(
    new TextPrompt({
      defaultValue: current,
      render() {
        const hint = current ? `${current} (press enter to keep it)` : example;
        return draw(this, message, this.userInput ? [withCursor(this)] : drawHint(hint), this.value || 'None');
      },
    }),
  );
}

/** shows how many characters were entered, never the key itself */
export function enterKey(
  message: string,
  { hint, emptyAnswer }: { hint: string; emptyAnswer: string },
): Promise<string> {
  return ask<string>(
    new PasswordPrompt({
      render() {
        const { length } = cleanKey(this.userInput);
        const count = `[${length} character${length === 1 ? '' : 's'} pasted]`;
        return draw(this, message, length > 0 ? [count] : drawHint(hint), length > 0 ? count : emptyAnswer);
      },
    }),
  );
}

let pipedLines: AsyncIterator<string> | undefined;

export async function readShellLine(): Promise<string> {
  if (!process.stdin.isTTY) {
    pipedLines ??= createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    const { value, done } = await pipedLines.next();
    if (done) throw new PromptCancelled();
    return value;
  }
  return ask<string>(
    new TextPrompt({
      render() {
        const isAnswered = this.state === 'submit' || this.state === 'cancel';
        const line = isAnswered ? this.userInput : withCursor(this);
        return `${accent.bold('brainlattice ❯')} ${line}`;
      },
    }),
  );
}
