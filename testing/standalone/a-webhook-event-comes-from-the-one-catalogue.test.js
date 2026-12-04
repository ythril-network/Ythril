/**
 * Every webhook event comes from ONE catalogue, and the dispatcher, the admin route, the client and the integration guide read it (Q-147).
 *
 * ## What was true before
 *
 * The event set was kept twice by hand: `ALL_WEBHOOK_EVENTS` in `server/src/webhooks/types.ts` and `WEBHOOK_EVENT_GROUPS` in
 * `client/src/app/core/webhook.types.ts`, held equal by a parity test alone, and the guide's table a third copy nothing checked. No event
 * said what group or kind it is, so a receiver could not tell "needs attention" from "for the record" without its own list.
 *
 * ## What holds now
 *
 * - `server/src/webhooks/event-catalogue.ts` holds one row per event: id, group, display name, description, kind and scope.
 * - `ALL_WEBHOOK_EVENTS` is the catalogue's ids, no more and no fewer (the client's picker is held to it by
 *   `a-webhook-event-the-client-offers-is-one-the-server-accepts.test.js`).
 * - The nine events of Q-147 are rows, each in the group and kind written below by hand (not read from the catalogue, so a row that
 *   drifts fails here rather than agreeing with itself).
 * - The dispatcher's lookup refuses an id the catalogue does not hold: it throws, never answers an empty row.
 * - The guide's "Event Types" table names every catalogue event with its group and kind, and nothing else.
 *
 * ## Seen red
 *
 * On 2d9b14d72 the catalogue module does not exist: every case fails on its import or on the guide's table, which has no group column.
 *
 * Run: node --test testing/standalone/a-webhook-event-comes-from-the-one-catalogue.test.js  (requires a prior server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripComments } from './_strip-comments.mjs';

const GROUPS = ['crud', 'data_quality', 'networks', 'testing'];
const KINDS = ['needs_attention', 'for_the_record'];
/** The nine events Q-147 adds, with the group and kind each must have: written here, never read from the subject. */
const NEW_EVENTS = {
  'sync.cycle.failed': ['networks', 'needs_attention'],
  'sync.cycle.partial': ['networks', 'needs_attention'],
  'sync.cycle.completed': ['networks', 'for_the_record'],
  'sync.file_conflict.created': ['networks', 'needs_attention'],
  'network.member.joined': ['networks', 'for_the_record'],
  'network.member.left': ['networks', 'for_the_record'],
  'network.member.ejected': ['networks', 'needs_attention'],
  'vote.round.opened': ['networks', 'needs_attention'],
  'vote.round.concluded': ['networks', 'for_the_record'],
};

let catalogue, types;
before(async () => {
  catalogue = await import('../../server/dist/webhooks/event-catalogue.js').catch(err => ({ missing: err }));
  types = await import('../../server/dist/webhooks/types.js');
});
const rows = () => {
  assert.ok(!catalogue.missing, `server/src/webhooks/event-catalogue.ts is not built: ${catalogue.missing?.message}`);
  assert.ok(Array.isArray(catalogue.WEBHOOK_EVENT_CATALOGUE), 'event-catalogue.ts exports no WEBHOOK_EVENT_CATALOGUE array');
  return catalogue.WEBHOOK_EVENT_CATALOGUE;
};

/** The string literals of `source` shaped like an event id (`a.b`, `a.b_c.d`), comments stripped first so a comment explaining one is no list. */
function eventLiterals(source) {
  return [...stripComments(source).matchAll(/(['"`])([a-z_]+(?:\.[a-z_]+)+)\1/g)].map(m => m[2]);
}

/** The guide's "Event Types" table as [id, group, kind] rows, read from the section and nowhere else. */
function guideTable() {
  const text = readFileSync('docs/integration-guide/14-duplicates-and-webhooks.md', 'utf8').replace(/\r\n/g, '\n');
  const at = text.indexOf('\n### Event Types\n');
  assert.ok(at > -1, 'the guide has no "### Event Types" section: re-point this gate');
  const end = text.indexOf('\n### ', at + 1);
  const section = text.slice(at, end < 0 ? undefined : end);
  const lines = section.split('\n').filter(l => l.startsWith('|'));
  assert.match(lines[0] ?? '', /^\|\s*Event\s*\|\s*Group\s*\|\s*Kind\s*\|/, 'the guide\'s event table has no Event | Group | Kind columns');
  return lines.slice(2).map(l => l.split('|').slice(1, 4).map(c => c.trim().replace(/^`|`$/g, '')));
}

describe('one webhook event catalogue', () => {
  it('every row has an id, a known group and kind, a display name, a description and a scope, and no id twice', () => {
    const all = rows();
    const ids = all.map(r => r.id);
    for (const id of Object.keys(NEW_EVENTS)) assert.ok(ids.includes(id), `${id} is not in the catalogue`);
    for (const r of all) {
      assert.match(r.id, /^[a-z_]+(\.[a-z_]+)+$/, `row id ${JSON.stringify(r.id)}`);
      assert.ok(GROUPS.includes(r.group), `${r.id}: group ${r.group} is none of ${GROUPS}`);
      assert.ok(KINDS.includes(r.kind), `${r.id}: kind ${r.kind} is none of ${KINDS}`);
      assert.ok(typeof r.displayName === 'string' && r.displayName.trim().length > 0, `${r.id}: no display name`);
      assert.ok(typeof r.description === 'string' && r.description.trim().length > 0, `${r.id}: no description`);
      assert.ok(['space', 'network', 'both', 'direct'].includes(r.scope), `${r.id}: scope ${r.scope}`);
    }
    assert.equal(new Set(ids).size, ids.length, 'an event id is in the catalogue twice');
  });

  it('the nine Q-147 events are rows, in the group and kind the ticket gives them', () => {
    const byId = new Map(rows().map(r => [r.id, r]));
    for (const [id, [group, kind]] of Object.entries(NEW_EVENTS)) {
      const r = byId.get(id);
      assert.ok(r, `${id} is not in the catalogue`);
      assert.deepEqual([r.group, r.kind], [group, kind], `${id}: group and kind`);
    }
  });

  it('types.ts keeps no event-id list of its own: ALL_WEBHOOK_EVENTS is read from the catalogue, so it cannot drift from it', () => {
    // A list built from the catalogue and compared with the catalogue agrees with itself whatever types.ts holds, so the question is asked
    // of the source: no string literal shaped like an event id. The shape is the id grammar of the first case, not the catalogue's own ids.
    const typesSource = readFileSync('server/src/webhooks/types.ts', 'utf8');
    assert.ok(typesSource.includes('ALL_WEBHOOK_EVENTS'), 'server/src/webhooks/types.ts no longer defines ALL_WEBHOOK_EVENTS: re-point this gate');
    assert.deepEqual(eventLiterals(typesSource), [], 'types.ts holds a literal event id: a second list the catalogue does not own');
    assert.ok(types.ALL_WEBHOOK_EVENTS.size > 0, 'ALL_WEBHOOK_EVENTS is empty');
  });

  it('the gate above refuses a planted list of the catalogue\'s ids in types.ts, and reads a comment that names one as no list', () => {
    const ids = rows().map(r => r.id);
    const typesSource = readFileSync('server/src/webhooks/types.ts', 'utf8');
    const planted = `${typesSource}\nexport const COPY: ReadonlySet<string> = new Set<string>([${ids.map(id => `'${id}'`).join(', ')}]);\n`;
    assert.deepEqual(eventLiterals(planted).sort(), [...ids].sort(), 'a planted list was not read back whole');
    assert.deepEqual(eventLiterals(`${typesSource}\n// was 'fact.created' and 'file.deleted' once\n/* 'bulk.write' */\n`), [], 'a comment naming an id was read as a list');
  });

  it('the lookup the dispatcher uses answers a known id and throws for an id the catalogue does not hold', () => {
    rows();
    assert.equal(typeof catalogue.catalogueRow, 'function', 'event-catalogue.ts exports no catalogueRow');
    assert.equal(catalogue.catalogueRow('sync.cycle.failed').kind, 'needs_attention');
    assert.throws(() => catalogue.catalogueRow('no.such_event'), /no\.such_event/, 'an unknown id was answered rather than refused');
  });

  it('the guide\'s event table names every catalogue event with its group and kind, and nothing else', () => {
    const want = rows().map(r => [r.id, r.group, r.kind]).sort((a, b) => a[0].localeCompare(b[0]));
    const got = guideTable().sort((a, b) => a[0].localeCompare(b[0]));
    assert.deepEqual(got, want);
  });
});
