/**
 * In-app Send needs at least one line. A customer phone is not required:
 * Send shares a PDF and does not text the customer.
 */
export function canSend(itemCount: number): boolean {
  return itemCount >= 1;
}
