/** A fact's name is its whole text, and a file's can be as long as its system allows: a message shows this much of it. */
const NAME_MAX_CHARS = 80;

/**
 * What happened to one thing, said where that thing is not on screen: the message begins with its name. A long name is cut, so that the
 * reason after it stays readable.
 */
export function namedMessage(name: string, text: string): string {
  return `${name.length > NAME_MAX_CHARS ? `${name.slice(0, NAME_MAX_CHARS)}…` : name}: ${text}`;
}
