/**
 * What a schema refusal says of any number of contradictions: the first sentences, the first failing parts, and how many there are of each (Q-1256).
 *
 * ## What it prevents
 *
 * One mistake near the top of a hierarchy contradicts at every type below it. A refusal that said all of it was far larger than the schema it refused, and
 * one that is cut without a number is taken for the whole. So the contradictions are handed over one at a time, a sentence is made only when it is shown,
 * and what is left out is counted.
 */
import { andMore, firstOf, REFUSAL_NAMES_MAX } from './names-in-a-refusal.js';

/** How many rows a refusal names, however many contradictions there are: its causes together, and its failing parts. */
export const REFUSAL_ROWS_MAX = 1_000;

/** The first `most` of the failing parts `parts`, and how many there are more of `total`: for an answer that a person reads. */
export function firstParts(parts: readonly string[], most: number, total = parts.length): string[] {
  const shown = parts.slice(0, most);
  return total > shown.length ? [...shown, andMore(total - shown.length)] : shown;
}

/** One contradiction as a refusal tells it. */
export interface RefusedRow {
  /** What of the schema fails, `entity:Cat — subTypeOf`: the kind, the type or label, and its field. Told apart, since the text is made only when it is shown. */
  readonly kind: string;
  readonly type: string;
  readonly field: string;
  /** Its sentence. Contradictions that say one sentence together follow one another and hand over the same `say`. */
  readonly say: () => string;
  /**
   * The rows of this part follow one another. A property is one: the hierarchy can give it to every type below, so its parts can be far more than the schema
   * has fields, and past {@link REFUSAL_ROWS_MAX} they are counted and not kept.
   */
  readonly inOneRun?: boolean;
}

/** The sentences and the failing parts of one refusal, filled one contradiction at a time. */
export class RefusalRows {
  private readonly shown: string[] = [];
  private sentences = 0;
  private readonly kept = new Set<string>();
  private last: RefusedRow | undefined;
  /** How many parts fail, those {@link failed} leaves out among them. */
  parts = 0;

  /** `write`: how the sentence is written, for a caller that adds something to it. */
  add(row: RefusedRow, write: () => string = row.say): void {
    const { last } = this;
    if (row.say !== last?.say) this.addSentence(write);
    if (row.field !== last?.field || row.type !== last.type || row.kind !== last.kind) this.addPart(row);
    this.last = row;
  }

  private addSentence(write: () => string): void {
    if (this.shown.length < REFUSAL_NAMES_MAX) {
      const sentence = write();
      if (this.shown.includes(sentence)) return;
      this.shown.push(sentence);
    }
    this.sentences += 1;
  }

  private addPart({ kind, type, field, inOneRun = false }: RefusedRow): void {
    if (!inOneRun || this.kept.size < REFUSAL_ROWS_MAX) {
      const part = `${kind}:${type} — ${field}`;
      if (!inOneRun && this.kept.has(part)) return;
      this.kept.add(part);
    }
    this.parts += 1;
  }

  get isEmpty(): boolean { return this.parts === 0; }

  /** The first sentences, and how many more there are. */
  get message(): string { return firstOf(this.shown, ' ', this.sentences); }

  /** The first parts, each once. */
  get failed(): string[] { return [...this.kept].slice(0, REFUSAL_ROWS_MAX); }
}
