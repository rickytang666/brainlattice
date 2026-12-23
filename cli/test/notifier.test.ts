import { describe, expect, it } from 'vitest';
import { isNewer } from '../src/utils/notifier.js';

describe('isNewer', () => {
  it.each([
    ['1.1.1', '1.1.0', true],
    ['1.10.0', '1.9.0', true],
    ['1.1.0', '1.1.0', false],
    ['1.0.2', '1.1.0', false],
  ])('%s against %s is %s', (candidate, current, expected) => {
    expect(isNewer(candidate, current)).toBe(expected);
  });
});
