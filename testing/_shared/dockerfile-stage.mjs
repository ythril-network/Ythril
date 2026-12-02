/**
 * The instructions of ONE named build stage of a Dockerfile, as a gate reads them.
 *
 * ## What it prevents
 *
 * A gate that looks for an instruction in the Dockerfile as a string is satisfied by the comment explaining it, by the same line in another
 * stage, and by a line that sits BEFORE the one it must follow. The reader here answers the question a gate actually asks: which instructions
 * does stage `<name>` run, in order, with comments gone and a `\` continuation joined into the one instruction it belongs to. A stage that is
 * not there is the caller's failure (it throws), never an empty list a gate would read as "nothing wrong".
 *
 * The stage runs from its `FROM ... AS <name>` to the next `FROM`, or the end of the file. The name match is case-insensitive, as Docker's is.
 */

/** Instructions of the stage `name`, each one a single string, comments dropped and continuations joined. */
export function stageInstructions(dockerfile, name) {
  const lines = String(dockerfile).split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^\\s*FROM\\s+\\S+\\s+AS\\s+${name}\\s*$`, 'i').test(l));
  if (start < 0) throw new Error(`no build stage named '${name}' in the Dockerfile`);
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*FROM\b/i.test(line)) break;
    body.push(line);
  }
  const out = [];
  let open = null;
  for (const line of body) {
    if (open === null && (/^\s*#/.test(line) || line.trim() === '')) continue;
    // A comment line inside a continuation is dropped, as Docker drops it.
    if (open !== null && /^\s*#/.test(line)) continue;
    const joined = (open === null ? '' : `${open} `) + line.trim();
    if (joined.endsWith('\\')) open = joined.slice(0, -1).trimEnd();
    else { out.push(joined); open = null; }
  }
  if (open !== null) out.push(open);
  return out;
}
