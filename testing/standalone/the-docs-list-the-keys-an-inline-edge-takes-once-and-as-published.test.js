/**
 * The integrator guide lists the keys an edge written inline takes ONCE, and that list is the one the tools publish (b451, Q-1104).
 *
 * ## What went wrong, and what the rule is
 *
 * The keys of an edge nested in a bulk item were restated by hand in `04d-brain-ops-api.md`, beside the single-record `edges` text of
 * `04-brain-api.md` that did not say `suppressEmbeddings` at all: two statements of one list, and the second was already wrong the day
 * `suppressEmbeddings` joined it. The keys of an inline edge are `edgeInputSchema().items.properties`, which `save_entity`, `save_fact`,
 * `save_chrono` and every `save_bulk` item publish. So the guide states them in ONE place (the paragraph of `04-brain-api.md` that opens
 * "An edge written inline takes"), that statement names exactly the published keys, and no other page of the guide spells the list out by
 * hand: it links there.
 *
 * Asserted:
 *   1. the statement exists once and names every published key, and no key that is not published;
 *   2. the `edges` of `save_entity`, `save_fact`, `save_chrono` and of each `save_bulk` collection that takes `edges` publish the same keys (so
 *      "the one list" is true of the schemas this test reads the doc against);
 *   3. no other page of the integrator guide holds a sentence that lists the nine keys by hand (three or more of them in one backticked run
 *      beside `to` and `label`).
 *
 * Run: node --test testing/standalone/the-docs-list-the-keys-an-inline-edge-takes-once-and-as-published.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const { edgeInputSchema } = await import('../../server/dist/brain/write-connections.js');
const { ALL_TOOLS } = await import('../../server/dist/mcp/tools/index.js');
const { toolSchemasFor } = await import('../../server/dist/mcp/tool-schema.js');

const GUIDE = 'docs/integration-guide';
const STATEMENT_OPENS = 'An edge written inline takes';
const published = Object.keys(edgeInputSchema().items.properties);
const schemas = toolSchemasFor(['s']);

/** The paragraph of a guide page that opens with the statement, or `null`. */
const statementOf = (page) => {
  const text = readFileSync(path.join(GUIDE, page), 'utf8').replace(/\r\n/g, '\n');
  const at = text.indexOf(STATEMENT_OPENS);
  if (at < 0) return null;
  const end = text.indexOf('\n\n', at);
  return text.slice(at, end < 0 ? undefined : end).replace(/\s+/g, ' ');
};
const backticked = (s) => [...s.matchAll(/`([A-Za-z]+)`/g)].map(m => m[1]);

describe('the guide states the keys of an inline edge once, as the tools publish them', () => {
  it('derives the published keys, with a floor', () => {
    assert.ok(published.length >= 9, `edgeInputSchema publishes ${published.length} key(s): ${published.join(', ')}`);
    assert.ok(published.includes('to') && published.includes('label') && published.includes('suppressEmbeddings'));
  });

  it('every tool that takes inline edges publishes the same keys', () => {
    const failures = [];
    let seen = 0;
    for (const tool of ALL_TOOLS) {
      const props = tool.inputSchema(schemas).properties ?? {};
      const found = [];
      // `save_bulk`'s own top-level `edges` are items of their own (they carry `from`), not edges written inline.
      if (props.edges?.items?.properties && !('from' in props.edges.items.properties)) found.push(['edges', props.edges.items.properties]);
      for (const [name, p] of Object.entries(props)) if (p?.items?.properties?.edges?.items?.properties) found.push([`${name}[].edges`, p.items.properties.edges.items.properties]);
      for (const [where, keys] of found) {
        seen++;
        if (Object.keys(keys).sort().join() !== [...published].sort().join()) failures.push(`${tool.name} ${where}: ${Object.keys(keys).join(', ')}`);
      }
    }
    assert.ok(seen >= 6, `only ${seen} tool schema(s) publish inline edges: the derivation reads nothing`);
    assert.deepEqual(failures, []);
  });

  it('04-brain-api.md names exactly the published keys, in one statement', () => {
    const statement = statementOf('04-brain-api.md');
    assert.ok(statement, `04-brain-api.md has no paragraph that opens "${STATEMENT_OPENS}"`);
    const named = backticked(statement.slice(0, statement.indexOf('.', statement.indexOf('suppressEmbeddings') + 1) + 1));
    assert.deepEqual([...named].sort(), [...published].sort(), 'the statement names the keys the schema publishes, no more and no fewer');
    const text = readFileSync(path.join(GUIDE, '04-brain-api.md'), 'utf8');
    assert.equal(text.split(STATEMENT_OPENS).length - 1, 1, 'the statement appears once');
  });

  it('no other page of the guide lists the keys by hand', () => {
    const failures = [];
    for (const page of readdirSync(GUIDE).filter(f => f.endsWith('.md') && f !== '04-brain-api.md')) {
      const text = readFileSync(path.join(GUIDE, page), 'utf8').replace(/\r\n/g, '\n');
      for (const paragraph of text.split(/\n\n/)) {
        const flat = paragraph.replace(/\s+/g, ' ');
        for (const m of flat.matchAll(/(?:`[A-Za-z]+`(?:, | and )){3,}`[A-Za-z]+`/g)) {
          const names = backticked(m[0]);
          // `toKind` and `suppressEmbeddings` are the keys only an inline edge has; a list of an edge record's own fields (`from`, `to`, `label`, …) is another list.
          const inline = names.includes('toKind') || names.includes('suppressEmbeddings');
          if (inline && names.includes('to') && names.includes('label') && names.filter(n => published.includes(n)).length >= 4) failures.push(`${page}: ${m[0].slice(0, 120)}`);
        }
      }
    }
    assert.deepEqual(failures, [], 'a page restates the keys of an inline edge: link to 04-brain-api.md instead');
  });
});
