import { faultOrNoAnswer, missingPropertyKeys, type RefusalSource } from '../../core/refusal-text';
import type { PropertyEdit } from './retype-flow';

type Value = string | number | boolean;
type Props = Record<string, Value>;

/** What one save says about the properties: the part of its body, and what the person did to them for the retype flow. */
export interface PropertySave {
  body: { properties?: Props };
  edit: PropertyEdit;
}

/** The properties the person took out or emptied before `save`. */
const removedBy = (save: PropertySave): string[] => [...save.edit.stored].filter(key => !Object.hasOwn(save.edit.kept, key));

/**
 * What a form knows of its record's properties (Q-1209).
 *
 * An update merges `properties` key by key, so a key that is not sent keeps what is stored, also a value somebody stored after the form was
 * filled. A form therefore sends only what the person changed, and it judges that by what it was filled with or stored itself, never by a
 * value that an answer brings: the form does not show that one. In the same way only a property the form knows can be missing from it because
 * the person took it out (Q-1197).
 */
export class KnownProperties {
  private stored: ReadonlyMap<string, Value>;
  /**
   * What saves without an answer sent (a lost connection, a server error): it may be stored. `undefined` stands for a property they removed,
   * and for one that a refusal said the record misses.
   */
  private unanswered: ReadonlyMap<string, Value | undefined> = new Map();

  constructor(properties: Props | undefined = {}) {
    this.stored = new Map(Object.entries(properties));
  }

  keys(): string[] {
    return [...new Set([...this.stored.keys(), ...this.unanswered.keys()])];
  }

  /** A property the record has, or may have: a change of type must not take it for an untouched start value. */
  has(key: string): boolean {
    return this.stored.has(key) || this.unanswered.has(key);
  }

  /**
   * The value the record is known by, `undefined` when it has none. An empty one of an unanswered save does not hide the stored value: when
   * the save did not arrive the value still stands, and the person has emptied it.
   */
  get(key: string): Value | undefined {
    const sent = this.unanswered.get(key);
    return sent === undefined || (sent === '' && this.stored.has(key)) ? this.stored.get(key) : sent;
  }

  /**
   * The values of `form` that a save has to send: new ones, changed ones, and each that an unanswered save sent or removed. That save may be
   * stored, so a value the person has set back since has to be sent as well.
   */
  changed(form: Props): Props {
    return Object.fromEntries(Object.entries(form).filter(([key, value]) =>
      !this.stored.has(key) || this.unanswered.has(key) || this.stored.get(key) !== value));
  }

  /**
   * `record` answered `save`: what the form showed is known now, without what the save removed. A property the record no longer has stays known:
   * somebody removed it elsewhere, or the person did with a change of type, and one that counts as new would be sent, and so come back.
   */
  answered(record: { properties?: Props }, save: PropertySave): void {
    const removed = new Set(removedBy(save));
    const known = new Map<string, Value>();
    for (const key of this.keys()) {
      const value = this.get(key);
      if (value !== undefined && (!removed.has(key) || Object.hasOwn(record.properties ?? {}, key))) known.set(key, value);
    }
    for (const [key, value] of Object.entries(save.body.properties ?? {})) known.set(key, value);
    this.stored = known;
    this.unanswered = new Map();
  }

  /** The known properties that `record` no longer has, with the values the form showed. They are forgotten, so the form must not show them on. */
  forgetGone(record: { properties?: Props }): Props {
    const has = record.properties;
    if (!has) return {};
    const gone = [...this.stored].filter(([key]) => !Object.hasOwn(has, key));
    const left = new Map(this.stored);
    for (const [key] of gone) left.delete(key);
    this.stored = left;
    return Object.fromEntries(gone);
  }

  /**
   * `save` ended in `err`. A refusal says that nothing was stored, and it can say that the record misses a property the form shows: that one
   * was removed elsewhere, so the next save sends it. Without an answer, or after a fault of the server, the save may have been stored.
   */
  failed(err: unknown, save: PropertySave): void {
    const lost = faultOrNoAnswer((err as RefusalSource | null)?.status);
    const without = lost ? [...removedBy(save), ...(save.edit.confirmed ?? [])] : missingPropertyKeys(err).filter(key => this.stored.has(key));
    this.unanswered = new Map<string, Value | undefined>([
      ...this.unanswered, ...without.map(key => [key, undefined] as const), ...(lost ? Object.entries(save.body.properties ?? {}) : []),
    ]);
  }
}
