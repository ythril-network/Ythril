/**
 * What schema a given token is shown — the question, answered once, for advertising AND for enforcing.
 *
 * ## Why these two functions live together
 *
 * They make the same decision from the same fact. `toolSchemasFor` narrows `space`'s ENUM to the spaces a
 * token reaches; `materialisedSchema` decides, from that same list, whether `space` is REQUIRED. Split
 * across two modules they would drift, and the drift is invisible from either side: a token shown an enum
 * of one and a `required` that still lists `space` is told to send the only value it could have meant.
 *
 * ## Why it is its own module and not part of `call-tool.ts`
 *
 * It was, and it made a cycle: `validate-args.ts` needs the materialisation to compile a validator, and
 * `call-tool.ts` needs the validator to run a call. A leaf both can import breaks it — and the cycle was
 * the honest signal that this is a third thing rather than part of either.
 */
import type { ToolSchemas } from './tools/types.js';
import { toolTakesAView } from '../auth/space-rights.js';
import { VIEW_CONSTRUCT_TOOLS } from '../config/views.js';

/**
 * The `space` schemas injected into every tool's `inputSchema`.
 *
 * Built from the spaces THIS token reaches, so the enum a caller reads is the set it may actually name.
 * Exported because `tools/list` needs the same object the validator was built from — two builders would be
 * a schema advertised that the validator does not enforce. Each id is named once, whatever the list holds: an enum
 * with a repeated value is no valid schema, and one would make every tool call fail (Q-1122).
 */
export function toolSchemasFor(accessibleSpaceIds: readonly string[]): ToolSchemas {
  const spaceEnumBase = accessibleSpaceIds.length > 0 ? { enum: [...new Set(accessibleSpaceIds)] } : {};
  return {
    requiredSpace: { type: 'string' as const, ...spaceEnumBase, description: 'Space ID to operate on. Use list_spaces to discover available spaces. OPTIONAL when your token reaches exactly one space — there is no other space the call could mean, so it is filled in for you.' },
    optionalSpace: {
      oneOf: [
        { type: 'string' as const, ...spaceEnumBase },
        { type: 'array' as const, items: { type: 'string' as const, ...spaceEnumBase }, minItems: 1 },
      ],
      description: 'Optional space. ONE name searches that space; a LIST of names searches exactly those, '
        + 'and one you cannot reach refuses the whole call rather than quietly returning less — a short '
        + 'answer and a filtered one are indistinguishable. Omit it to search every space this token can '
        + 'reach. An empty list is refused rather than read as "all".',
    },
  };
}

/**
 * A tool's schema as THIS token is shown it.
 *
 * ## Why `required` depends on the token
 *
 * `B-6`. With exactly one reachable space there is no other space a call could mean, so `space` is filled
 * in by the dispatcher — and the schema has to say so or the behaviour is undiscoverable. A tool that
 * accepts the omission while advertising `space` as required tells every caller who reads the schema to
 * send something they need not, which is the documented-but-inert defect in reverse.
 *
 * ## Why both readers call THIS
 *
 * `tools/list` advertises and `makeArgsValidator` enforces. Two materialisations would be a schema
 * advertised that the validator does not enforce — and for this change that is bad in both directions: a
 * caller told they may omit `space` and then refused, or told to send it and silently not needing to.
 */
export function materialisedSchema(
  tool: { name?: string; inputSchema: (s: ToolSchemas) => Record<string, unknown> },
  schemas: ToolSchemas,
  accessibleSpaceIds: readonly string[],
  /** The caller's own personal views (`@name`): offered to the tools that take one, and to no other (Q-531). */
  viewIds: readonly string[] = [],
  /** Among `viewIds`, the ones a SPARQL CONSTRUCT defines: offered to the tools that read one (`VIEW_CONSTRUCT_TOOLS`) and to no other (Q-762). */
  constructViewIds: readonly string[] = [],
): Record<string, unknown> {
  let schema = tool.inputSchema(schemas);
  if (viewIds.length > 0 && accessibleSpaceIds.length > 0 && tool.name !== undefined && toolTakesAView(tool.name)) {
    // A tool that does not read a SPARQL view refuses it (`view_is_construct`), so it is not offered one: the enum is what the caller may name.
    const offered = VIEW_CONSTRUCT_TOOLS.has(tool.name) ? viewIds : viewIds.filter(id => !constructViewIds.includes(id));
    if (offered.length > 0) schema = withViewsInSpaceEnum(schema, offered);
  }
  // The one-space fill counts SPACES only: a view over the one space does not make `space` required.
  if (accessibleSpaceIds.length !== 1) return schema;
  const required = schema['required'];
  if (!Array.isArray(required) || !required.includes('space')) return schema;
  // A COPY. The tool objects are module-level singletons shared by every connection, so mutating one
  // would let the first token to call it decide what every later token is shown.
  return { ...schema, required: required.filter(k => k !== 'space') };
}

/**
 * The same schema with the caller's views added to every `enum` of its `space` property: the READ enum (spaces plus views), where the
 * write enum is the spaces alone. Built from the tool's own schema as a COPY, so the shared singleton is never changed.
 */
function withViewsInSpaceEnum(schema: Record<string, unknown>, viewIds: readonly string[]): Record<string, unknown> {
  const props = schema['properties'] as Record<string, unknown> | undefined;
  const space = props?.['space'];
  if (!space || typeof space !== 'object') return schema;
  const widen = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(widen);
    if (!node || typeof node !== 'object') return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      out[k] = k === 'enum' && Array.isArray(v) ? [...v, ...viewIds.filter(id => !v.includes(id))] : widen(v);
    }
    return out;
  };
  return { ...schema, properties: { ...props, space: widen(space) } };
}
