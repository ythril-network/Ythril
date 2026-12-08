/**
 * The warning a write that moves a space's RDF switch answers with (Q-1069, owner 2026-12-04: switching RDF off is a warning, not a block).
 * One row of the write answer's `warnings`, beside the member-skew and unit-stamp rows, so every door that already carries `warnings` carries
 * it: ids and counts for the client to word, and the server's English as `message` for an API caller.
 *
 * ## What it prevents
 *
 * - **A user made to delete data to switch off.** Bundle-275 refused the switch-off (`422`) while relations were declared or `sameAs` /
 *   `differentFrom` edges stored. The switch applies; the row says what RDF stops reading and that nothing is deleted.
 * - **A silent switch-on.** What was written while RDF was off was checked without the fold or the identity rules; the `rdf_switched_on` row
 *   names the stored-data dry run that lists what breaks them (`against: 'current'`: the stamp mode judges a record by the version it was
 *   written under, which while off folded nothing, so it would answer "nothing breaks" for exactly these records).
 * - **A count told past the records area, or one nobody made.** `nameEdges: false` leaves `storedEdges` out of the row and its message;
 *   `counted: false` says the store did not answer, and no number is named. The same caller is sent the row whatever the store holds, and
 *   in general words ("any edges"), so neither its presence nor a sentence tells whether fixed edges exist.
 */

/** The code of the warning a switch of RDF off answers with: what RDF stops reading; nothing is deleted. */
export const RDF_SWITCHED_OFF = 'rdf_switched_off';
/** The code of the warning a switch of RDF on answers with: what was written while off was not checked; the dry run lists what breaks. */
export const RDF_SWITCHED_ON = 'rdf_switched_on';

/** What the space uses of RDF as the write leaves it. */
export interface RdfSwitchUse {
  /** The relation declarations the space runs, `kind:Type.field` (`relationDeclarationsOf`). */
  readonly declarations: readonly string[];
  /** The fixed edges stored per label, as the server counted them; absent when no count was made. */
  readonly storedEdges?: Readonly<Record<string, number>>;
  /** Whether the count was made: false when the store did not answer, so whether edges are stored is unknown. */
  readonly counted: boolean;
  /** Whether the space closes its edge labels: while RDF is off a new `sameAs` breaks the allowlist as any undeclared label does (Q6). */
  readonly edgeAllowlist?: boolean;
  /** Whether the caller may read the space's records; false leaves the count out and says the effect in general words, row or not. Absent: it may. */
  readonly nameEdges?: boolean;
}

/** Where the stored-data dry run is asked, on REST and MCP. */
export interface RdfSwitchDryRun {
  readonly method: 'POST';
  readonly path: string;
  readonly tool: 'schema_validate';
  readonly body: { readonly against: 'current' };
}

/** One `warnings` row of a write that moved the switch. */
export interface RdfSwitchWarning {
  code: typeof RDF_SWITCHED_OFF | typeof RDF_SWITCHED_ON;
  declarations: string[];
  storedEdges?: Record<string, number>;
  counted: boolean;
  edgeAllowlist?: true;
  dryRun?: RdfSwitchDryRun;
  message: string;
}

const edgesOf = (n: number, label: string): string => `${n} ${label} edge${n === 1 ? '' : 's'}`;

/**
 * The row of a write of space `spaceId` that switched RDF `direction`, or `null` when the space uses nothing of RDF (no declaration, and a
 * count that found no fixed edge). A count not made sends the row: the edges may be there.
 */
export function rdfSwitchWarning(direction: 'off' | 'on', use: RdfSwitchUse, spaceId: string): RdfSwitchWarning | null {
  const declarations = [...use.declarations].sort();
  const edges = Object.entries(use.storedEdges ?? {}).filter(([, n]) => n > 0);
  // A caller who may not read records is told the effect in general words and always (La): a row that is absent for a space with no fixed edge,
  // or a sentence that says "the edges stored", tells that edges exist, which is a read of the records.
  const blind = use.nameEdges === false;
  if (!blind && declarations.length === 0 && edges.length === 0 && use.counted) return null;
  const named = !blind && use.storedEdges !== undefined;
  const row = { declarations, ...(named ? { storedEdges: { ...use.storedEdges } } : {}), counted: use.counted };
  if (direction === 'on') {
    const path = `/api/spaces/${encodeURIComponent(spaceId)}/validate-schema`;
    return {
      code: RDF_SWITCHED_ON, ...row, dryRun: { method: 'POST', path, tool: 'schema_validate', body: { against: 'current' } },
      message: 'Records and edges written while RDF was off were not checked against its rules; the schema dry run lists any that break them '
        + `(POST ${path} or schema_validate, against "current").`,
    };
  }
  const parts: string[] = [];
  if (declarations.length > 0) parts.push(`the type relations ${declarations.join(', ')} are kept in the schema as written; nothing is inherited from them and none is checked`);
  if (blind) parts.push('any edges stored under the fixed labels are kept as ordinary edges');
  else if (!use.counted) parts.push('the edges under the fixed labels could not be counted; any stored are kept as ordinary edges');
  else if (edges.length > 0 && named) parts.push(`${edges.map(([label, n]) => edgesOf(n, label)).join(' and ')} ${edges.length === 1 && edges[0]![1] === 1 ? 'is' : 'are'} kept as ordinary edges`);
  if (use.edgeAllowlist === true) parts.push('the space has an edge allowlist, so a new edge under a fixed label breaks it as any undeclared label does');
  return {
    code: RDF_SWITCHED_OFF, ...row, ...(use.edgeAllowlist === true ? { edgeAllowlist: true as const } : {}),
    message: `RDF stops reading these while it is off; nothing is deleted: ${parts.join('; ')}.`,
  };
}
