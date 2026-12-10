/** How long a dialogue line stays up: long enough to read, never long enough to cover the next one. */
export const dialogueDurationMs = (text: string): number => Math.min(7000, 2500 + 45 * text.length);
