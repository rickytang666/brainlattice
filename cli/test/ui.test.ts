import { expect, it, onTestFinished } from 'vitest';

async function fitTo(columns: number | undefined, text: string) {
  const original = process.stdout.columns;
  process.stdout.columns = columns as number;
  onTestFinished(() => {
    process.stdout.columns = original;
  });
  return (await import('../src/utils/ui.js')).fit(text);
}

it('breaks long text between words, never inside a command', async () => {
  const command = '`brainlattice export p1 --vault "/tmp/my notes/fall term"`';
  expect(await fitTo(30, `The notes are not saved yet. Run ${command} to get them.`)).toEqual([
    'The notes are not saved',
    'yet. Run',
    command,
    'to get them.',
  ]);
});

it('leaves piped text on one line', async () => {
  const text = 'word '.repeat(50).trim();
  expect(await fitTo(undefined, text)).toEqual([text]);
});
