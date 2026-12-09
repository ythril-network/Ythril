/**
 * MCP `entity_type_stats` (Q-1051): the twin of `GET /api/spaces/:id/entity-types/:type/stats`, sending the body of the same function
 * (`spaces/entity-type-stats.ts`) and refusing a stopped count with the same `503 type_stats_busy` body.
 *
 * Its own file beside `spaces.ts`, which is held at its size (`no-new-god-files`): a new tool is the concern that moves most cleanly.
 */
import type { ToolHandler, ToolContext, ToolResult, ToolSchemas } from './types.js';
import { readSpacesOfCall } from '../../spaces/read-scope.js';
import { entityTypeStatsAnswer, typeStatsRefusal, TYPE_NAME_MAX, FIELD_CAP } from '../../spaces/entity-type-stats.js';
import { ER_ENTITY_SCAN_LIMIT } from '../../brain/er-model.js';
import { toolRefusalOfAct } from '../../util/errors.js';

/** A count as the guide spells it, thousands set apart by a space: the one spelling the tool text and 04d share, pinned to the constants by `doc-cited-constants`. */
const spaced = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

export const entity_type_statsTool: ToolHandler = {
  name: 'entity_type_stats',
  description: 'How one entity type of a space is filled in: how many entities it holds, how many of them fill each field, and which entity is the newest and which was changed last, by id and name. The REST route `GET /api/spaces/:id/entity-types/:type/stats` answers the same body.\n\n'
    + 'EXACT TYPE ONLY: the entities stored under exactly `type`, never a sub-type (unlike `filter`, whose `type` reads sub-types where the schema relates them). An unchosen version of a record awaiting review is not counted. An unknown type answers `count: 0`.\n\n'
    + 'FILLED IS NOT PRESENT. A field is filled when its value is not null, \'\' or []; a space, 0, false and {} are filled. Completeness counts whether the key is there at all, so a field holding \'\' is complete and not filled.\n\n'
    + 'FIELDS: the keys the type\'s schema declares first, then the keys its records use (found in the first `fieldsSampled` records, so a key used only after them may be missing), at most ' + FIELD_CAP
    + '. Where you cannot read a space\'s schema the declared keys and the `declared` flag are left out: you are told only the keys its records use.\n\n'
    + 'BOUNDS, said and never hidden: `count`, `newest` and `lastChanged` are exact up to ' + spaced(ER_ENTITY_SCAN_LIMIT)
    + ' entities (each end is read from an index); past that `truncated.scan` is set and `count` is the cap. On a large type with many fields the fill is counted over the first `scanned` entities and `truncated.fill` says `{ scanned, of }`: read each fill as a share of `scanned`. A count the store could not finish in time is refused 503 `type_stats_busy`; ask again. Repeating the call costs nothing until an entity of the space is written.\n\n'
    + 'Through a personal view (`space: "@name"`) each member is answered on its own in `members`, never summed.',
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: {
      space: s.requiredSpace,
      type: { type: 'string', minLength: 1, maxLength: TYPE_NAME_MAX, description: 'The entity type, exactly as stored: its sub-types are not counted.' },
    },
    required: ['space', 'type'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { callSpace, args } = ctx;
    try {
      // The body REST sends, from the same function, in both halves; the caller's rights go in, and the answer decides what the schema may tell.
      const stats = await entityTypeStatsAnswer(callSpace, readSpacesOfCall(ctx, callSpace), String(args['type']), ctx.rights);
      return { content: [{ type: 'text' as const, text: JSON.stringify(stats) }], structuredContent: stats };
    } catch (err) {
      const busy = typeStatsRefusal(err);
      if (busy) throw toolRefusalOfAct(busy.status, busy.body.error, busy.body);
      throw err;
    }
  },
};
