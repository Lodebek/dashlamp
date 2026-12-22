/** Joins class names, skipping falsy values. Components avoid conflicting utilities by design. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
