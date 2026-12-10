/**
 * The Graph tab has one phone width (pre-ship fix round 4, item 10; row C3 of the f48 decomposition, Q-1080).
 *
 * The width at which the record panel is a sheet and the bar folds was spelled three times, in the tab's query, its stylesheet and the panel's
 * own styles, so moving one left the other two behind. It is one exported `GRAPH_PHONE_MAX_WIDTH`, interpolated into each.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { GRAPH_CLOUD_STYLES, GRAPH_PHONE_MAX_WIDTH } from './graph-cloud.styles';

/** A source of this folder with its comments left out, so a number in a docblock is not a spelling of the breakpoint. */
const code = (file: string): string => readFileSync(`src/app/pages/graph/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('the phone breakpoint of the Graph tab', () => {
  it('is one exported width, interpolated into the tab\'s stylesheet, the panel\'s styles and the tab\'s media query', () => {
    expect(GRAPH_CLOUD_STYLES).toContain(`@media (max-width: ${GRAPH_PHONE_MAX_WIDTH}px)`);
    // the number is the constant's, whatever it is moved to: the spelling looked for is built from it
    const spelling = new RegExp(`\\b${GRAPH_PHONE_MAX_WIDTH}\\b`);
    // in the components a width is spelled as pixels or as a width; a wait of as many milliseconds is not the breakpoint
    const widthSpelling = new RegExp(`\\b${GRAPH_PHONE_MAX_WIDTH}px\\b|width\\s*[:=]?\\s*${GRAPH_PHONE_MAX_WIDTH}\\b|WIDTH\\s*=\\s*${GRAPH_PHONE_MAX_WIDTH}\\b`, 'i');
    for (const file of ['graph-cloud.component.ts', 'graph-record-panel.component.ts']) {
      expect(code(file), `${file} spells the breakpoint out`).not.toMatch(widthSpelling);
    }
    // the stylesheet's own file holds the number once: the exported constant's declaration
    expect(code('graph-cloud.styles.ts').match(new RegExp(spelling, 'g')), 'the width is spelled once').toHaveLength(1);
    expect(code('graph-cloud.component.ts')).toContain('GRAPH_PHONE_MAX_WIDTH');
    expect(code('graph-record-panel.component.ts')).toContain('GRAPH_PHONE_MAX_WIDTH');
  });

  // Pre-ship lens sweep, U1: on a phone the keys hint spans the stage 39 px above the foot, where a cut answer's notice (its row and, with Help on,
  // its paragraph) sits at the foot, so the two were drawn over each other.
  // Drive 3, V1: the cut notice moved from the stage's foot to its top, so it no longer shares the foot with the hint: the hint stays on a cut stage.
  it('keeps the keys hint on a phone while the answer is cut, the cut notice sitting at the stage\'s top and not at its foot', () => {
    const phone = GRAPH_CLOUD_STYLES.slice(GRAPH_CLOUD_STYLES.indexOf(`@media (max-width: ${GRAPH_PHONE_MAX_WIDTH}px)`));
    expect(/\.cloud-stage\.cut\s+\.cloud-hint\s*\{/.test(phone), 'no rule hides the hint of a cut stage').toBe(false);
    const readout = /\.cloud-stage\.cut\s+\.cloud-readout\s*\{([^}]*)\}/.exec(GRAPH_CLOUD_STYLES)?.[1] ?? '';
    expect(readout, 'a cut stage\'s readout leaves the foot').toMatch(/bottom\s*:\s*auto/);
  });
});
