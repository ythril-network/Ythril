/**
 * The edge labels no inverse may name and no hierarchy may join are one list, the schema package's `RESERVED_EDGE_LABELS`, which the server hands
 * to every door and the editor hands to the same table (Q-778 final review C1).
 *
 * ## What it prevents
 *
 * The editor judged a draft with an empty reserved set while the server judged it with the server-written and link labels: a label named
 * `supersedes` used as a parent was offered, carried no live mark and was then refused at save with `fixed-in-hierarchy`. Two lists drift; one
 * list, held equal to the link table it is derived from, cannot.
 *
 * ## The rows
 *
 * - The closure entry (the browser's) and the internal entry export the same set.
 * - The server's `reservedEdgeNames()` is that set, and holds `supersedes` and every synthetic link label of `brain/link-labels.ts`.
 * - The link labels the package writes out equal the labels the link table builds, so a link class added there fails here.
 * - The label table, given the set, refuses a hierarchy through `supersedes` and a link label.
 *
 * Run: node --test testing/standalone/a-reserved-edge-label-has-one-list.test.js   (after the schema and server builds)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let closure, internal, server, links;
before(async () => {
  closure = await import('../../schema/dist/closure.js');
  internal = await import('../../schema/dist/internal.js');
  server = await import('../../server/dist/spaces/reserved-edge-names.js');
  links = await import('../../server/dist/brain/link-labels.js');
});

describe('the reserved edge labels are one list', () => {
  it('the closure entry and the internal entry export the same set', () => {
    assert.ok(closure.RESERVED_EDGE_LABELS instanceof Set, 'the closure entry exports no RESERVED_EDGE_LABELS');
    assert.equal(closure.RESERVED_EDGE_LABELS, internal.RESERVED_EDGE_LABELS);
  });

  it('the server reserves exactly that set', () => {
    assert.deepEqual([...server.reservedEdgeNames()].sort(), [...internal.RESERVED_EDGE_LABELS].sort());
    assert.ok(server.reservedEdgeNames().has('supersedes'));
  });

  it('the link labels the package spells are the labels the link table builds', () => {
    const built = Object.entries(links.LINK_TARGETS).flatMap(([kind, targets]) => targets.map(to => links.linkLabelOf(kind, to)));
    assert.deepEqual([...internal.LINK_EDGE_LABELS].sort(), built.sort());
  });

  it('a hierarchy through a reserved label is refused by the table the editor asks', () => {
    for (const reserved of ['supersedes', ...internal.LINK_EDGE_LABELS]) {
      const issues = closure.labelDeclarationIssues({ [reserved]: {}, follows: { subLabelOf: [reserved] } }, closure.RESERVED_EDGE_LABELS);
      assert.ok(issues.some(i => i.label === 'follows' && i.reason === 'fixed-in-hierarchy'), `${reserved}: ${JSON.stringify(issues.map(i => i.reason))}`);
    }
  });
});
