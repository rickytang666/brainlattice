import ora from 'ora';
import { expect, it, vi } from 'vitest';

vi.mock('ora');

it('leaves ctrl+c to the terminal', async () => {
  const { createSpinner } = await import('../src/utils/spinner.js');
  createSpinner({ text: 'uploading...' });
  expect(ora).toHaveBeenCalledWith({ text: 'uploading...', discardStdin: false });
});
