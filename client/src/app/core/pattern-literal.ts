/** `text` as a pattern that matches exactly that text: every sign with a meaning in a regular expression is escaped. */
export function patternLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
