/**
 * The counts the Graph tab reads out (`shownCountsText`, bundle-443 fix round 7): shown of total, and for a cut cloud against the totals the
 * cut names, never against the records the answer carries (drive 3, V1).
 */
import { describe, expect, it } from 'vitest';
import type { CloudCut } from '../../core/graph-cloud/cloud';
import type { CloudVisibility } from '../../core/graph-cloud/filters';
import type { PluralText } from '../../core/plural-text.service';
import { shownCountsText } from './graph-cloud-counts';

/** A reader of the counted sentences that says its base, the count it was given and the `shown` it carries. */
const plural = { text: (base: string, count: number, params: Record<string, unknown> = {}) => `${base}:${String(params['shown'])}/${count}` } as PluralText;
const visibility = { shownRecords: 4, shownEdges: 1, totalRecords: 6, totalEdges: 4 } as CloudVisibility;

describe('shownCountsText', () => {
  it('says nothing with no cloud drawn', () => {
    expect(shownCountsText(plural, null, undefined)).toBeNull();
  });

  it('counts records and edges shown of the cloud\'s own totals when nothing was cut', () => {
    expect(shownCountsText(plural, visibility, null)).toBe('graph.cloud.shownRecords:4/6 · graph.cloud.shownEdges:1/4');
  });

  it('counts a cut cloud against the totals the cut names', () => {
    const cut: CloudCut = { records: { shown: 6, total: 250_000 }, edges: { shown: 4, total: 900_000 } };
    expect(shownCountsText(plural, visibility, cut)).toBe('graph.cloud.shownRecords:4/250000 · graph.cloud.shownEdges:1/900000');
  });
});
