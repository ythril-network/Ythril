/**
 * Every tool whose input schema declares `lang` reaches the module that chooses a language, and the four read tools that return record
 * bodies declare it (Q-998).
 *
 * ## What it prevents
 *
 * `lang` is one parameter, declared once (`LANG_SCHEMA`, `brain/language-read.ts`) and spread into each read tool's schema. A tool that took
 * the parameter and never called the chooser would answer every language as stored with a 200: accepted and ignored, the failure the
 * parameter is easiest to ship with. So for each tool that declares `lang`, its handler must reach `inLanguage` or `chooseThenProject`
 * in `brain/language-read.ts` through the call graph (`_call-graph.mjs`, resolved by each module's own imports), and `filter`, `recall`,
 * `similar` and `graph_traverse` must declare it.
 *
 * Proven by removing the chooser from the root set's reach (a stub graph without the edge): the gate names the tool.
 *
 * Run: npm run build:server && node --test testing/standalone/every-tool-that-takes-lang-chooses-a-language.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { moduleIndex, reachableFrom, toolHandlerRoot } from './_call-graph.mjs';
import { SERVER_CODE_ROOTS } from './_sources.mjs';

const CHOOSER = 'server/src/brain/language-read.ts';
const CHOOSERS = ['inLanguage', 'chooseThenProject'].map(f => `${CHOOSER}:${f}`);
const READ_TOOLS = ['filter', 'recall', 'similar', 'graph_traverse'];

let tools, index;
before(async () => {
  ({ ALL_TOOLS: tools } = await import('../../server/dist/mcp/tools/index.js'));
  index = moduleIndex(SERVER_CODE_ROOTS);
});

const declaresLang = (tool) => Object.hasOwn(tool.inputSchema({ requiredSpace: {}, optionalSpace: {} }).properties ?? {}, 'lang');

/** The tools that declare `lang` and whose handler reaches no chooser. */
function unchosen(idx, names) {
  return names.filter(name => {
    const seen = reachableFrom(idx, [toolHandlerRoot(idx, name)]);
    return !CHOOSERS.some(c => seen.has(c));
  });
}

describe('every tool that takes lang chooses a language', () => {
  it('filter, recall, similar and graph_traverse declare lang', () => {
    for (const name of READ_TOOLS) {
      const tool = tools.find(t => t.name === name);
      assert.ok(tool, `no tool ${name}`);
      assert.ok(declaresLang(tool), `${name} does not declare lang`);
    }
  });

  it('each tool that declares lang reaches inLanguage or chooseThenProject', () => {
    const declaring = tools.filter(declaresLang).map(t => t.name);
    assert.ok(declaring.length >= READ_TOOLS.length);
    assert.deepEqual(unchosen(index, declaring), []);
  });

  it('a graph where the chooser is not reached names the tool', () => {
    // Every call into the chooser module resolves to nothing, as if no handler called it.
    const cut = (k) => (typeof k === 'string' && k.startsWith(`${CHOOSER}:`) ? undefined : k);
    const stripped = { ...index, resolve: (f, n) => cut(index.resolve(f, n)), resolveMember: (f, o, p) => cut(index.resolveMember(f, o, p)) };
    assert.deepEqual(unchosen(index, ['filter']), [], 'fixture check: filter reaches the chooser before the cut');
    assert.ok(unchosen(stripped, ['filter']).length === 1, 'the gate passed with the chooser removed');
  });
});
