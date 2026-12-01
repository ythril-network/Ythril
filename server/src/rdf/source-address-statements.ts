/**
 * The source addresses a subject's `owl:sameAs` statements give its record (Q-967): which are taken, and the reason each other one is answered by.
 *
 * ## The question it answers
 *
 * *"Which of these statements may the record keep as source addresses, and why not the others?"* An address is taken unless it names a record of a space
 * here, is more than the record may keep, or would make this record a second holder; each of the others is answered by a reason of its own and left out, so no
 * validation mode makes a second holder (a strict import refuses on the reason, warn and off go on without the address). The three clashes are three
 * reasons, each saying what it is: another record holds the address (`source-address-held-by-another`), two do (`source-address-held-twice`), another
 * subject of the run stated it first (`source-address-claimed-twice`). A caller that asks for none (no `sourceAddressRefusal`) reads the predicate as one the
 * record form writes and does not take here.
 *
 * It lives beside the translation (`quads-to-ops.ts`), which hands it its ledger and context, so the policy is one function with its own docblock and not a
 * block inside the field reader.
 */
import type { ImportReasonCode } from './import-reasons.js';
import type { Quad } from './literals.js';

/** What the reader needs of the translation's context (the same members `QuadsToOpsContext` declares, spelled here so this module imports nothing of the translator). */
export interface SourceAddressContext {
  minted: ReadonlyMap<string, { id: string }>;
  held?: Pick<ReadonlyMap<string, { id: string }>, 'get'>;
  clashes?: Pick<ReadonlyMap<string, { records: readonly string[] }>, 'get'>;
  claims?: { claim(address: string, record: string): string | undefined };
  sourceAddressRefusal?: (address: string) => 'not-an-address' | 'names-a-space-record' | null;
}

/** What the reader needs of the translation's ledger: to answer a quad with a reason, or to take it. */
export interface StatementLedger {
  reason(code: ImportReasonCode, quads: readonly Quad[], keepable?: boolean, records?: readonly string[]): boolean;
  take(q: Quad): void;
}

/** What a subject's record stands at: the addresses it holds, how many more may be added, and the id its record has. */
export interface SourceStanding { stored: readonly string[]; room: number; self?: string | undefined }

/** The addresses `qs` (the subject's `owl:sameAs` statements) give its record, in statement order; every other statement is answered by a reason. */
export function readSourceAddresses(
  L: StatementLedger, qs: readonly Quad[], ctx: SourceAddressContext, sources: SourceStanding,
): string[] {
  const taken: string[] = [];
  for (const q of qs) {
    if (q.object.kind !== 'iri' || ctx.sourceAddressRefusal === undefined) {
      L.reason(q.object.kind !== 'iri' ? 'object-not-a-plain-value' : 'field-not-of-this-kind', [q]);
      continue;
    }
    const address = q.object.value;
    const refusal = ctx.sourceAddressRefusal(address);
    if (refusal !== null) {
      L.reason(refusal === 'names-a-space-record' ? 'source-address-names-a-space-record' : 'object-not-a-plain-value', [q]);
      continue;
    }
    // An address another record already holds, or another subject of this file is, would make this record a second holder: the address is not kept, and
    // the reason says which case it is (the Update's guard, `sparql-update-plan.ts`, asks the same of a change set). A record restating its own address is no second holder.
    const clash = ctx.clashes?.get(address);
    if (clash !== undefined) {
      L.reason(clash.records.length > 1 ? 'source-address-held-twice' : 'source-address-held-by-another', [q], false, clash.records);
      continue;
    }
    const other = ctx.held?.get(address) ?? ctx.minted.get(address);
    if (other !== undefined && other.id !== sources.self) {
      L.reason('source-address-held-by-another', [q], false, [other.id]);
      continue;
    }
    const isNew = !sources.stored.includes(address) && !taken.includes(address);
    if (isNew && taken.filter(a => !sources.stored.includes(a)).length >= sources.room) {
      L.reason('source-addresses-over-bound', [q]);
      continue;
    }
    // An address nobody holds yet is claimed for this record by the run: a second subject stating it is the second holder it would make.
    const rival = isNew && sources.self !== undefined ? ctx.claims?.claim(address, sources.self) : undefined;
    if (rival !== undefined) {
      L.reason('source-address-claimed-twice', [q], false, [rival, sources.self!]);
      continue;
    }
    L.take(q);
    taken.push(address);
  }
  return taken;
}
