import { describe, expect, it } from 'vitest';
import { discount, subtotal } from './cart';

describe('cart', () => {
  it('adds up the items', () => {
    expect(subtotal([{ name: 'tea', price: 300, quantity: 2 }])).toBe(600);
  });

  it('is zero when empty', () => {
    expect(subtotal([])).toBe(0);
  });

  it('takes a discount off', () => {
    expect(discount(1000, 10)).toBe(900);
  });
});
