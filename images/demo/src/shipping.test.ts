import { expect, it } from 'vitest';
import { shipping } from './shipping';

it('is free from 5000', () => {
  expect(shipping(5000)).toBe(0);
});

it('costs 500 below that', () => {
  expect(shipping(4999)).toBe(500);
});
