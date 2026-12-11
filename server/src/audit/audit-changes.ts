/**
 * What an audit entry may record about the change itself.
 *
 * Audit entries answered who / when / which route / what status — never *what changed*. "Admin patched the
 * space at 14:02" does not tell you whether they renamed it or turned strict linkage off, which is exactly
 * the question an audit log exists to answer.
 *
 * ── Why this is an ALLOWLIST, and never a redaction denylist ─────────────────────────────────────────────
 *
 * Several audited routes handle secrets directly: token create/regenerate/update, webhook create/update
 * (target URLs and signing secrets), and the media-config routes (vision / STT / NLI / assist API keys).
 * Audit entries are queryable by any admin and retained for `audit.retentionDays`.
 *
 * Diffing a whole request body and stripping known-secret names inverts the failure in the worst possible
 * direction: forget one field and a live API key is written into a retained, queryable store, where it will
 * sit until retention expires and nothing will report it. Naming the fields that MAY be recorded fails the
 * other way — forget one and the entry simply lacks it, which is visible, harmless and fixable.
 *
 * So: an operation with no entry here records **nothing**. A route added later is silent by default rather
 * than leaky by default, which is the only safe direction for a default to point.
 *
 * ── Scalars only ─────────────────────────────────────────────────────────────────────────────────────────
 *
 * Recorded values must be scalar or absent. Allowing an object would mean a single allowlisted parent name
 * silently shipping every child it happens to gain later — the same forget-one-field failure, reintroduced
 * through nesting.
 */

import { AUDIT_SCHEMA_SUMMARY } from './audit-schema-summary.js';
import { BRAIN_COLLECTIONS } from '../config/types-knowledge.js';
import type { ImportTotals } from '../sync/import-totals.js';
import type { AuditChange } from './audit-change.js';

/** A single recorded field change: the shape lives in `audit-change.ts`, which both audit modules read; re-exported for this module's readers. */
export type { AuditChange };

/** The fields of an import's totals (`importTotals`), which its own row and a queued import's completion row both carry: each a key of {@link ImportTotals}. */
const IMPORT_TOTAL_LIST = ['inserted', 'updated', 'refused', 'deletedOnRestore', 'due', 'snapshotsLanded', 'snapshotsRefused', 'unreadArraysTotal'] as const satisfies readonly (keyof ImportTotals)[];

/** The keys of {@link ImportTotals} the list leaves out: none, or the assignment below fails the type check, so a new total cannot miss the allowlist. */
type UnlistedImportTotal = Exclude<keyof ImportTotals, (typeof IMPORT_TOTAL_LIST)[number]>;
const IMPORT_TOTAL_FIELDS: [UnlistedImportTotal] extends [never] ? typeof IMPORT_TOTAL_LIST : { unlisted: UnlistedImportTotal } = IMPORT_TOTAL_LIST;
/** The schema step's fields of an RDF import's audit rows (Q-955), the one list of the `rdf.import` row and of the completion row of an act nobody waits for. */
const RDF_IMPORT_SCHEMA_FIELDS = [
  'schemaWritten', 'schemaFingerprintBefore', 'schemaFingerprintAfter', 'schemaTypesAdded', 'schemaTypesChanged',
  // Q-755: the sources the schema was read from and how many terms the inference took (counts and source names, never a name of the file).
  'schemaFrom', 'schemaInferred',
] as const;

/**
 * Fields each operation may record, by `operation` name from `audit/middleware.ts`.
 *
 * **Add a field only after checking it cannot carry a credential**, including indirectly — a webhook URL
 * can embed one in userinfo or a query string, which is why webhook routes are absent rather than
 * partially listed. Deliberately omitted for now: token.regenerate (the secret is the value), webhook.*, and any model/provider
 * config that sits next to an API key. token.create lists only the peer binding, never the secret.
 */
export const AUDIT_CHANGE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  // Space settings a reader would actually want explained after the fact.
  // `stampSkew.warnMinutes` (Q-217): `0` switches the stamp check off, and "an admin patched the space" would not say that happened.
  // The dotted path keeps this scalars-only: the property NAMES beside it are not recorded.
  // `unknownWriteFields` (Q-320): the setting that makes writes which succeeded start failing is an admin's act and has to leave a trace.
  // Its snapshot is built through `unknownWriteFieldsMode` (`spaces/meta-update.ts`), so the value here is always `warn` or `refuse`.
  // Q-748: the RDF base and its epoch, so a solo rebase (every address the space gave out) is recorded from and to; `enabled` beside them.
  'space.update': ['label', 'purpose', 'validationMode', 'strictLinkage', 'dupeRulesOnInsert', 'dupeMergeSurvivor', 'stampSkew.warnMinutes', 'unknownWriteFields',
    'rdf.enabled', 'rdf.base', 'rdf.vocab', 'rdf.baseEpoch'],
  'space.rename': ['id'],
  // Token metadata ONLY, and only what this route can actually change: `PATCH /api/tokens/:id` edits the name, rights, second-factor exemption, request quota and expiry.
  // Never `hash` or `prefix`; `token.regenerate` is absent entirely, because the interesting value there IS the secret.
  // `rights` joined `name` when PATCH gained the ability to edit the matrix. Without it a rights change —
  // the single most security-relevant edit this route can make — would be applied and leave no trace in the
  // audit log, while a rename beside it did.
  // `mfa` and `rateLimitPerMinute` too: the route snapshots both on both sides, and dropped here an exemption or a quota change
  // was an audit row with no change in it. `expiresAt` since PATCH edits it (Q-122): an ISO instant or `null`, never a credential.
  'token.update': ['name', 'rights', 'mfa', 'rateLimitPerMinute', 'expiresAt'],
  // A mint records ONE field, never the secret: the peer the token was bound to (Q-243), set by the route through `req.auditChangesExplicit`.
  'token.create': ['peerInstanceId'],
  // Media levels and extraction mode: the settings that decide what gets processed and what leaves the
  // instance. The provider blocks in the same payload carry API keys and are NOT listed.
  'config.media.update': ['levels.images', 'levels.audio', 'levels.video', 'levels.text', 'documentProcessing.mode'],
  // Network settings a `PATCH /api/networks/:id` can actually change — and only those three. The network
  // record also holds `inviteKeyHash` and each member's `tokenHash`; naming fields rather than diffing the
  // record is what keeps them out. `requireSignedVotes` is the reason this entry is worth having: turning
  // it off silently weakens vote verification for the whole network, and "an admin patched the network"
  // does not tell you that happened.
  'network.update': ['label', 'syncSchedule', 'requireSignedVotes'],
  // The space list before and after `POST /api/networks/:id/spaces` — ids only; the act hands over nothing wider.
  'network.space.add': ['spaces'],
  // Accepting or dismissing a space the network proposed (S-9): what it carries, what still waits, what was declined.
  'network.space.pending': ['spaces', 'pendingSpaces', 'dismissedSpaces'],
  // Backup schedule and retention. `offsite.destPath` is a container filesystem path (mounted volume),
  // not a URL, so it cannot carry credentials in userinfo the way a webhook target can.
  'data.backup_config.update': ['schedule', 'retention.keepLocal', 'offsite.destPath', 'offsite.retention.keepCount'],
  // ── Brain record edits ─────────────────────────────────────────────────────────────────────────
  //
  // These carry USER CONTENT — a fact's old text, an entity's old description — which is why they
  // were an owner decision rather than another slice, and why their `changes` expire on a much shorter
  // clock than the entry (see `change-retention.ts`, default 14 days).
  //
  // `properties` is deliberately absent from every one of them. It is a free-form bag whose keys the
  // user chooses, so it is the one field on a record that could hold a pasted credential, and the
  // allowlist cannot vet names it has never seen. Same reasoning that keeps webhook routes out.
  //
  // The `link*` names are the one group here that is NOT a field on the stored record. 5.0 moved a
  // record's connections into link records, so the route folds the before/after link sets into its
  // snapshots — see `linkAuditSnapshots`. Named as the caller writes them, because that is what an
  // operator reading the entry would go and change.
  'fact.update': ['fact', 'description', 'type', 'tags', 'linkEntities'],
  'entity.update': ['name', 'type', 'description', 'tags'],
  'edge.update': ['label', 'from', 'to', 'weight', 'type', 'validFrom', 'validUntil'],
  'chrono.update': ['title', 'description', 'type', 'status', 'startsAt', 'endsAt', 'tags', 'linkEntities', 'linkFacts'],
  // A file links to all THREE other kinds, and losing track of what a file was linked to is exactly
  // the kind of change nobody notices until a traversal comes back empty.
  'file.meta.update': ['description', 'tags', 'linkEntities', 'linkFacts', 'linkChronos'],
  // What a file delete deleted: `directory` for a tree, nothing for a single file. The path is already on the entry; a delete has no
  // value to compare, and a tree going is what an operator reading the log needs to tell from one file.
  'file.delete': ['kind'],
  // A merge is a deletion wearing an edit's clothes: the absorbed entity ceases to exist. The entry
  // already carries the survivor's id and the path carries the absorbed one, so the only fact that
  // becomes UNRECOVERABLE is the absorbed entity's name — an id alone means nothing once the record it
  // pointed at is gone. Recorded as name → null, which reads as "this entity no longer exists".
  'entity.merge': ['absorbedName'],
  // A library entry is `$ref`-ed by any number of spaces, so what it declares is what all of them
  // validate against. Scalars only here — the `schema` object itself is summarised as property-key
  // NAMES by `audit-schema-summary.ts`, because a property's schema can carry example values.
  'schema_library.update': ['knowledgeType', 'typeName', 'published', 'schemaGroup'],
  // Maintenance mode blocks writes instance-wide. One boolean, and the direction is the whole story:
  // an entry saying only "an admin hit the maintenance route" cannot distinguish starting an outage
  // from ending one.
  'data.maintenance.toggle': ['active'],
  // A resolve of a fork records what it kept and what it discarded: `keep: 'parent'` throws the fork's content away for good and this entry is the
  // only place it survives (`brain/forks.ts`, `forkResolveAuditEntry`). Handed over whole by the act, named here so the one door every explicit list goes
  // through (`explicitChanges`) keeps it.
  'fork.resolve': ['kind', 'keep', 'parentId', 'forkId', 'resolvedElsewhere', 'kept', 'discarded'],
  // How many records of each kind an export handed out, and `complete: false` when the client went away before the body ended (the counts are
  // then what had been written). Counts only: nothing of what the export held. `schemaSnapshots` counts the schema versions it carried and
  // `schemaSnapshotsOmitted` the ones too large for an importer, which it left out.
  'space.export': [...BRAIN_COLLECTIONS, 'complete', 'schemaSnapshots', 'schemaSnapshotsOmitted'],
  // The same for the export of the audit log, which has no counts to give: it records only whether the client took all of it.
  'audit.export': ['complete'],
  // Q-750, Q-751: what an RDF export carried, never the data: the scope it covered (the members the caller read, joined), the format, the
  // counts, the values left out and the records they belong to, whether file statements were withheld, and where the page started and ends.
  'rdf.export': ['format', 'edgeDetails', 'members', 'records', 'complete', 'skippedValues', 'skippedNamed', 'fileTriplesWithheld', 'after', 'nextAfter'],
  // Q-757: what a SPARQL query did, never its text: the form, the text's length in bytes, the members read, the records read, the rows (or
  // statements) answered and the outcome; `complete: false` when the client went away first.
  'brain.sparql_query': ['form', 'length', 'members', 'recordsRead', 'rows', 'outcome', 'complete'],
  // Q-761: what a SPARQL Update landed, never its text: the text's length, the records inserted, converged and deleted (0 when refused),
  // `recordsChanged`, the attempts it took and the outcome (`landed`, or the code it was answered with).
  'brain.sparql_update': ['form', 'length', 'inserted', 'converged', 'deleted', 'recordsChanged', 'attempts', 'outcome', 'complete'],
  // Q-758: a Linked Data read names its kind and counts; the address is never a field.
  'ld.read': ['kind', 'statements', 'truncated'],
  'schema.rdf.export': ['format', 'fingerprint', 'leftOut'],
  // Q-754: what a schema build from an RDF file did, never a value of the file: whether it was a dry run, the format and mode, the file's
  // statements, how many were taken and not, and the types added and changed. The type, property and rule names of a build are the schema
  // summary's (`audit-schema-summary.ts`), as for every schema write; a dry run hands no schema snapshot, so it records none.
  'schema.rdf.import': ['dryRun', 'format', 'mode', 'statements', 'taken', 'notTaken', 'typesAdded', 'typesChanged'],
  // Q-753: what an RDF import did, never the data: the format, whether it was a dry run, how it ended, the file's statements and subjects,
  // the records inserted and converged (and, of those, the ones that changed nothing), the reasons answered and the statements not taken. With
  // `schema` set (Q-955), the schema step's before and after: whether it wrote, the stored schema's fingerprints, the types added and changed.
  'rdf.import': [
    'format', 'dryRun', 'status', 'quads', 'subjects', 'inserted', 'converged', 'unchanged', 'reasons', 'notTaken', ...RDF_IMPORT_SCHEMA_FIELDS,
  ],
  // What a space import landed, in totals: records stored new, records replaced, records refused, records the restore left out because this
  // instance deleted them after the backup, and records that were already past their expiry when they landed (the next sweep takes them).
  // Beside them the schema versions it kept and skipped, and how many keys of the body it did not read: counts only, never a key's name.
  'space.import': [...IMPORT_TOTAL_FIELDS],
  // A queued space act's completion row: the totals its body reports (an import's, the same as above), the only place nobody waiting is told. An RDF
  // import with `schema` set (Q-955) adds the schema step's fields, as its `rdf.import` row has them.
  'space.act_completed': [...IMPORT_TOTAL_FIELDS, ...RDF_IMPORT_SCHEMA_FIELDS],
  // The new signing key's fingerprint and never the key itself: a peer that pinned the old one compares fingerprints.
  'signing.rotate': ['fingerprint'],
  // What a TTL sweep took from a space: one change per record collection, `to` the number deleted this cycle (`field` is the collection's name).
  'ttl.expire': BRAIN_COLLECTIONS.filter(c => c !== 'links'),
  // The entity the duplicate scanner absorbed into the entry's survivor: its id, `to: null` (it no longer exists). The id alone, never its name.
  'duplicate.automerge': ['absorbed'],
  // The records the absent-bytes sweep retired (Q-337): their paths (`added`, at most the sweep's cap), how many in all, and how many past the cap.
  'file.absent_bytes.sweep': ['retiredPaths', 'removed', 'pathsNotListed'],
  // A schema conversion (Q-746, bundle-284). A start records the types it names (`added`, as `kind:type`, schema names and never a record) and how
  // many steps it carries, never the steps' text. A finished run (written by the server, no token) records the same types, the kinds of start the run
  // had (`sources`, joined: `write`, `round`, `act`) and its counts. Nothing of a record's content is a field of either.
  'schema.convert.start': ['types', 'steps'],
  'schema.convert.run': ['stamped', 'rewritten', 'unconverted', 'moved', 'edgesRestamped', 'types', 'sources', 'state'],
  // The records a conversion could not convert (Q-919): the item a dismissal named, and for the bulk one the filter it was given, the number the caller
  // said it was shown (`expect`) and the number it dismissed. Names and numbers only: an item holds field names, never a value.
  'unconverted.dismiss': ['itemId'],
  'unconverted.dismiss_shown': ['kind', 'type', 'reason', 'expect', 'dismissed'],
};

/** Scalars only — anything else is dropped rather than stringified. */
function scalarOrDrop(v: unknown): string | number | boolean | null | undefined {
  if (v === null) return null;
  const t = typeof v;
  if (t === 'string' || t === 'number' || t === 'boolean') return v as string | number | boolean;
  return undefined;   // objects, arrays, functions, undefined — never recorded
}

/**
 * Fields whose value is a LIST, recorded as added/removed rather than dropped.
 *
 * `scalarOrDrop` discards arrays, which is right for the general case — allowing an object or array
 * through would let one allowlisted parent name silently ship every child it gains later. But it means
 * `tags` and the link sets record NOTHING, and that failure is invisible: the entry appears, the field
 * is simply missing from `changes`, and an audit reader concludes the tags were untouched.
 *
 * So list handling is opt-in per field and deliberately narrow:
 *   - the field must be named here AND in the operation's allowlist;
 *   - every member must be a primitive. One object in the array and the whole field is dropped, which
 *     is the same fail-closed direction as everywhere else in this module.
 *
 * Recording added/removed rather than the whole before/after list keeps the entry proportional to the
 * change. Re-tagging one fact should not copy forty tags into the audit log twice.
 */
const LIST_FIELDS: ReadonlySet<string> = new Set(['tags', 'linkEntities', 'linkFacts', 'linkChronos', 'retiredPaths', 'types']);

/** An array of primitives, or undefined if it is not one. Nested values disqualify the whole field. */
function primitiveListOrDrop(v: unknown): (string | number | boolean)[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: (string | number | boolean)[] = [];
  for (const item of v) {
    const t = typeof item;
    if (t !== 'string' && t !== 'number' && t !== 'boolean') return undefined;
    out.push(item as string | number | boolean);
  }
  return out;
}

/** Set difference for a list field, or null when either side is not a primitive list. */
function listDelta(beforeV: unknown, afterV: unknown): { added: (string | number | boolean)[]; removed: (string | number | boolean)[] } | null {
  // An absent side is an empty list, so adding tags to a record that had none still records them.
  const b = beforeV === undefined ? [] : primitiveListOrDrop(beforeV);
  const a = afterV === undefined ? [] : primitiveListOrDrop(afterV);
  if (b === undefined || a === undefined) return null;

  const bSet = new Set(b);
  const aSet = new Set(a);
  return {
    added: a.filter(x => !bSet.has(x)),
    removed: b.filter(x => !aSet.has(x)),
  };
}

/** Read a dotted path (`levels.images`) without touching anything else on the object. */
function at(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>(
    (acc, key) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined),
    obj,
  );
}

/**
 * The changes an operation is permitted to record, comparing two snapshots.
 *
 * Reads ONLY the allowlisted paths — an unlisted field is never accessed, so it cannot be logged by
 * accident even if it sits alongside one that is listed. Returns [] for an unknown operation.
 */
export function auditChanges(operation: string, before: unknown, after: unknown): AuditChange[] {
  if (before == null || after == null) return [];

  // Nested-object changes — a space's typeSchemas, a library entry's schema — that the scalars-only rule
  // above drops entirely, and that no amount of adding names to the allowlist could ever record. They
  // are summarised as NAME sets (which types, which property keys) and never values. See
  // `audit-schema-summary.ts` for why names are the line and values are not.
  const summary = AUDIT_SCHEMA_SUMMARY[operation]?.(before, after) ?? [];

  const fields = AUDIT_CHANGE_FIELDS[operation];
  if (!fields) return summary;

  const out: AuditChange[] = [...summary];
  for (const field of fields) {
    // List fields first: they would otherwise be dropped by scalarOrDrop and record nothing at all.
    if (LIST_FIELDS.has(field.split('.').pop() ?? field)) {
      const delta = listDelta(at(before, field), at(after, field));
      if (delta && (delta.added.length || delta.removed.length)) {
        out.push({
          field,
          ...(delta.added.length ? { added: delta.added } : {}),
          ...(delta.removed.length ? { removed: delta.removed } : {}),
        });
      }
      continue;
    }

    const from = scalarOrDrop(at(before, field));
    const to = scalarOrDrop(at(after, field));
    if (from === undefined && to === undefined) continue;   // absent on both sides — nothing happened
    if (from === to) continue;                              // unchanged
    out.push({
      field,
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    });
  }
  return out;
}

/**
 * What an accepted start of a schema conversion records (`schema.convert.start`): the types it named, as `kind:type` strings in one list change, and
 * how many steps it carried. Built from the act's own answer (`{ types: [{ kind, type }], steps: number }`), so both doors record what the act
 * accepted and neither records the steps' text. An answer that is not that shape records nothing of it.
 */
export function convertStartChanges(answer: Record<string, unknown>): AuditChange[] {
  const types = Array.isArray(answer['types'])
    ? (answer['types'] as unknown[]).flatMap(t => (t && typeof (t as { kind?: unknown }).kind === 'string' && typeof (t as { type?: unknown }).type === 'string'
      ? [`${(t as { kind: string }).kind}:${(t as { type: string }).type}`] : []))
    : [];
  return [
    ...(types.length ? [{ field: 'types', added: types }] : []),
    ...(typeof answer['steps'] === 'number' ? [{ field: 'steps', to: answer['steps'] }] : []),
  ];
}

/** What a dismissal of one unconverted item records (`unconverted.dismiss`): its id. */
export const dismissChanges = (itemId: string): AuditChange[] => [{ field: 'itemId', to: itemId }];

/**
 * What a bulk dismissal records (`unconverted.dismiss_shown`): the filter fields the caller gave, the `expect` it gave and the number dismissed. The
 * allowlist drops a value that is not a scalar, so a filter the act would have refused is not recorded; an absent filter field is no change.
 */
export function dismissShownChanges(given: Record<string, unknown>, dismissed: number): AuditChange[] {
  const out: AuditChange[] = [];
  for (const field of ['kind', 'type', 'reason', 'expect'] as const) {
    const v = scalarOrDrop(given[field]);
    if (v !== undefined) out.push({ field, to: v });
  }
  out.push({ field: 'dismissed', to: dismissed });
  return out;
}

/**
 * The operations whose entry keeps its changes when the call was refused. A refused write changed nothing, so its intended values are never
 * recorded (the entry would claim an edit that did not happen); a SPARQL query that a bound refused after it ran HAS read what its counts
 * say, so its entry says how far it got and the code it ended with (`recordsRead`, `rows`, `outcome`).
 */
const CHANGES_WHEN_REFUSED: ReadonlySet<string> = new Set(['brain.sparql_query', 'brain.sparql_update']);

/** Does the entry of `operation` that ended with `status` carry the changes the act handed over? Both doors (REST, MCP) ask this. */
export function recordsChangesAtStatus(operation: string, status: number): boolean {
  return status < 400 || CHANGES_WHEN_REFUSED.has(operation);
}

/**
 * The changes an act handed over ITSELF (a route's `req.auditChangesExplicit`, a tool's explicit list, a server act's `changes`), cut to what the
 * operation's allowlist names: the other door to the same store, so it holds the same line `auditChanges` does.
 *
 * ## What it prevents
 *
 * An act that builds its own list is not diffing snapshots, so nothing read an allowlist for it, and a free-form list went into a retained,
 * admin-queryable store as given. A field the operation does not name is dropped (its value is nowhere in what this returns), an operation with no
 * allowlist records nothing, a value that is not a scalar is dropped, and a list field is kept only when it is one of the primitive lists
 * `auditChanges` records. A change with nothing left to say is omitted.
 */
export function explicitChanges(operation: string, changes: readonly AuditChange[]): AuditChange[] {
  const fields = AUDIT_CHANGE_FIELDS[operation];
  if (!fields) return [];
  const out: AuditChange[] = [];
  for (const change of changes) {
    if (!fields.includes(change.field)) continue;
    const from = scalarOrDrop(change.from);
    const to = scalarOrDrop(change.to);
    const isList = LIST_FIELDS.has(change.field.split('.').pop() ?? change.field);
    const added = isList ? primitiveListOrDrop(change.added) : undefined;
    const removed = isList ? primitiveListOrDrop(change.removed) : undefined;
    if (from === undefined && to === undefined && !added?.length && !removed?.length) continue;
    out.push({
      field: change.field,
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      ...(added?.length ? { added } : {}),
      ...(removed?.length ? { removed } : {}),
    });
  }
  return out;
}
