export function shipping(total: number): number {
  return total >= 5000 ? 0 : 500;
}
