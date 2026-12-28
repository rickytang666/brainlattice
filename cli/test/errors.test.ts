import { expect, it } from 'vitest';
import { errorMessage } from '../src/utils/errors.js';

it.each([
  ['an error', new TypeError('bad input'), 'bad input'],
  ['a plain object with a message', { message: 'offline' }, 'offline'],
  ['a string', 'offline', 'offline'],
  ['nothing', undefined, 'undefined'],
  ['null', null, 'null'],
])('reads a message from %s', (_name, thrown, message) => {
  expect(errorMessage(thrown)).toBe(message);
});
