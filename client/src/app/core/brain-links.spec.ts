/**
 * The link to a type's records (bundle-431, Q-1058; design 3, 8.6): the Entities tab of the space, filtered to the type, with the space and the
 * type as query parameter values exactly as given, so a name with `/`, `#` or a space survives the router's encoding and comes back whole.
 */
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { describe, it, expect, beforeEach } from 'vitest';
import { typeRecordsLink } from './brain-links';

/** A space id and a type name that a hand-built URL would break: a path separator, a fragment mark and spaces. */
const SPACE = 'team space/a', TYPE = 'Order/Item #1 big';

describe('typeRecordsLink', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
  });

  it('is the Brain page with the space, the Entities tab and the type as query parameters, exactly', () => {
    const link = typeRecordsLink(SPACE, TYPE);
    expect(link.commands).toEqual(['/brain']);
    expect(link.queryParams).toEqual({ space: SPACE, tab: 'entities', type: TYPE });
  });

  it('survives the router: the URL keeps the path /brain, and reads back the same parameters', () => {
    const router = TestBed.inject(Router);
    const link = typeRecordsLink(SPACE, TYPE);
    const url = router.serializeUrl(router.createUrlTree(link.commands, { queryParams: link.queryParams }));
    expect(url.split('?')[0], 'the name reached the path').toBe('/brain');
    expect(url, 'a raw # made the rest of the URL a fragment').not.toContain('#');
    const back = router.parseUrl(url);
    expect(back.fragment).toBeNull();
    expect(back.queryParams).toEqual({ space: SPACE, tab: 'entities', type: TYPE });
  });
});
