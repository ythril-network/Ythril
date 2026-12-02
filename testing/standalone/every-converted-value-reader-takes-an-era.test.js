/**
 * Every reader of a record's converted value names the era its unit-less values are in: a type-level rule, held by the compiler (Q-1002,
 * design-rev Q3, amendment A4).
 *
 * ## What it prevents
 *
 * A unit-less quantity means the usual unit of the schema its record was written under. A reader that converts a record on the bare pair (the
 * meta now) reads a kg-era `300` as 300 g: the sweep during the run window, the arrival writer, a plan committed after the unit moved, a re-key.
 * With an optional era, a new caller drops it silently and compiles. So `era: EraOf` is REQUIRED on `convertedOf`, `convertedOp`,
 * `convertedOpOfUpdate`, `convertedOpOfUpdated` and `foldConvertedIfMoved`: every caller is named by the compiler and says which era it reads
 * (`ERA_OF_PAIR` for a writer that wrote every owed unit first through `owedUnitSet`).
 *
 * This file compiles a fixture against the built declarations: a call without the era is a `@ts-expect-error` line, so a reader whose era turns
 * optional again fails here with TS2578 ("unused directive") on the line that names it; the calls with `ERA_OF_PAIR` are the positive control.
 * The last case proves the harness reports TS2578 at all.
 *
 * Seen red on bfdc08949: `ERA_OF_PAIR` is not exported by converted-values, and each call without an era compiles (TS2578 on every directive).
 *
 * Run: node --test testing/standalone/every-converted-value-reader-takes-an-era.test.js (requires a prior server build: it reads server/dist's .d.ts)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { ts } from '../_shared/syntax-tree.mjs';
import { REPO_ROOT } from './_sources.mjs';

const VIRTUAL = resolve(REPO_ROOT, 'testing/standalone/__era-fixture__.ts');

/** Compile `source` as a file beside the tests, so its relative imports resolve to server/dist's declarations. */
function diagnosticsOf(source) {
  const config = ts.readConfigFile(join(REPO_ROOT, 'server/tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, join(REPO_ROOT, 'server'));
  const options = { ...parsed.options, noEmit: true, rootDir: undefined, outDir: undefined, declaration: false, declarationMap: false, sourceMap: false, noUnusedLocals: false, noUnusedParameters: false };
  const host = ts.createCompilerHost(options);
  const real = { fileExists: host.fileExists.bind(host), readFile: host.readFile.bind(host) };
  host.fileExists = (f) => resolve(f) === VIRTUAL || real.fileExists(f);
  host.readFile = (f) => (resolve(f) === VIRTUAL ? source : real.readFile(f));
  const program = ts.createProgram({ rootNames: [VIRTUAL], options, host });
  return ts.getPreEmitDiagnostics(program)
    .filter(d => d.file && resolve(d.file.fileName) === VIRTUAL)
    .map(d => {
      const { line } = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
      return `line ${line + 1}: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, '\n').split('\n')[0]}`;
    });
}

const IMPORTS = `
import { convertedOf, convertedOp, convertedOpOfUpdate, convertedOpOfUpdated, foldConvertedIfMoved, ERA_OF_PAIR, type StampedMeta } from '../../server/dist/brain/converted-values.js';
import type { SpaceMeta } from '../../server/dist/config/types.js';
declare const meta: SpaceMeta | undefined;
declare const write: StampedMeta;
declare const rec: object;
declare const set: Record<string, unknown>;
declare const unset: Record<string, unknown>;
declare const readLanded: () => Promise<object | null>;
`;

describe('every converted-value reader takes an era', () => {
  it('each reader takes ERA_OF_PAIR (the positive control)', () => {
    const diagnostics = diagnosticsOf(`${IMPORTS}
void convertedOf(meta, 'entity', rec, ERA_OF_PAIR);
void convertedOp(write, 'entity', rec, ERA_OF_PAIR);
void convertedOpOfUpdate(write, 'entity', rec, set, unset, ERA_OF_PAIR);
void convertedOpOfUpdated(write, 'entity', rec, set, unset, ERA_OF_PAIR);
void foldConvertedIfMoved({ readSeq: 1 }, { seq: 1 }, write, 'entity', readLanded, set, unset, async () => ERA_OF_PAIR);
`);
    assert.deepEqual(diagnostics, [], 'converted-values.ts must export ERA_OF_PAIR and take it as each reader\'s era');
  });

  it('a call without an era does not compile, on every reader', () => {
    const diagnostics = diagnosticsOf(`${IMPORTS}
// @ts-expect-error convertedOf without an era reads a kg-era value in the usual unit now
void convertedOf(meta, 'entity', rec);
// @ts-expect-error convertedOp without an era
void convertedOp(write, 'entity', rec);
// @ts-expect-error convertedOpOfUpdate without an era
void convertedOpOfUpdate(write, 'entity', rec, set, unset);
// @ts-expect-error convertedOpOfUpdated without an era
void convertedOpOfUpdated(write, 'entity', rec, set, unset);
// @ts-expect-error foldConvertedIfMoved without the era of the landed row
void foldConvertedIfMoved({ readSeq: 1 }, { seq: 1 }, write, 'entity', readLanded, set, unset);
`);
    assert.deepEqual(diagnostics, [], `a reader takes a call without an era:\n${diagnostics.join('\n')}`);
  });

  it('the harness reports an unused @ts-expect-error (TS2578), so the case above can fail', () => {
    const diagnostics = diagnosticsOf(`${IMPORTS}
// @ts-expect-error this line compiles
void rec;
`);
    assert.ok(diagnostics.some(d => d.includes('TS2578')), `no TS2578: ${diagnostics.join('; ')}`);
  });
});
