export interface Item {
  name: string;
  price: number;
  quantity: number;
}

export function subtotal(items: Item[]): number {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function discount(total: number, percent: number): number {
  return Math.round(total * (1 - percent / 10));
}
