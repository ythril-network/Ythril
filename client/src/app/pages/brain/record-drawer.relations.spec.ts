/**
 * A record open in the Brain drawer lists its relations, as the green-lit mockup draws them (Q-949).
 *
 * ## The rule
 *
 * - An entity, memory or chrono record shows a "Relations <n>" section with two groups, "Starts here <n>" and "Ends here <n>", each
 *   read by its own `/api/filter` call on `edges` (`{ from: id }`, `{ to: id }`), 10 at a time; "Show 10 more" pages a group with `skip`.
 * - A row reads in the edge's own order: going out `[label] → name`, coming in `name → [label]`. The name is a button that opens the
 *   other record and the label chip a button that opens the relation, each after one read of that record; an end deleted since says
 *   it is gone and the drawer stays where it was. Both buttons carry translated spoken names.
 * - No relation at all: "No relation starts or ends at this record."; an empty group beside a filled one: "None.".
 * - An edge record lists its two ends instead, each opening its record, and says a relation has no relations of its own.
 * - The section sits outside the form's fieldset, so a personal view, which disables that fieldset, can still follow relations.
 *
 * Driven through the real drawer, its real state, the real `BrainApi` and the real `HttpClient` on Angular's testing backend: what
 * the client asks is read as the server would receive it, and every answer is the door's own envelope.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from '@angular/common/http/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState } from './record-drawer-state.service';
import { RecordDrawerComponent } from './record-drawer.component';
import { ViewsStore } from '../../core/views.store';
import { VIEW_LENS } from '../../testing/personal-views';
import { aChrono, aMemory, anEdge, anEntity } from '../../testing/records';
import type { ChronoEntry, Edge, Fact } from '../../core/api.types';

const EN: Record<string, string> = {
  'brain.drawer.relations.heading': 'Relations',
  'brain.drawer.relations.outgoing': 'Starts here',
  'brain.drawer.relations.incoming': 'Ends here',
  'brain.drawer.relations.none': 'None.',
  'brain.drawer.relations.empty': 'No relation starts or ends at this record.',
  'brain.drawer.relations.more.one': 'Show {{count}} more',
  'brain.drawer.relations.more.other': 'Show {{count}} more',
  'brain.drawer.relations.notShown.one': '{{count}} not shown',
  'brain.drawer.relations.notShown.other': '{{count}} not shown',
  'brain.drawer.relations.openRecord': 'Open {{name}}',
  'brain.drawer.relations.openRelation': 'Open the relation {{from}} {{label}} {{to}}',
  'brain.drawer.relations.ends': 'Ends',
  'brain.drawer.relations.edgeNote': 'A relation has no relations of its own; nothing can start or end at it. Its two ends open from here.',
  'brain.drawer.relations.gone': 'This record no longer exists.',
  'brain.drawer.relations.openFailed': 'This record could not be opened.',
  'brain.drawer.relations.failed': 'Could not read these relations.',
  'brain.drawer.relations.loading': 'Reading the relations…',
  'brain.drawer.relations.from': 'From',
  'brain.drawer.relations.to': 'To',
};

interface Mounted { fixture: ComponentFixture<RecordDrawerComponent>; state: RecordDrawerState; ctl: HttpTestingController; host: HTMLElement }

function mount(spaceId = 'work'): Mounted {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [RecordDrawerComponent, getTranslocoModule({ translation: { en: EN } })],
    providers: [provideHttpClient(), provideHttpClientTesting(), RecordDrawerState, BrainStore, EntityRefPicker],
  });
  const fixture = TestBed.createComponent(RecordDrawerComponent);
  fixture.detectChanges();
  const state = TestBed.inject(RecordDrawerState);
  state.spaceId.set(spaceId);
  return { fixture, state, ctl: TestBed.inject(HttpTestingController), host: fixture.nativeElement as HTMLElement };
}

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}

/** The pending filter requests on `collection` whose filter matches `pred`. */
function filterReqs(ctl: HttpTestingController, collection: string, pred: (f: Record<string, unknown>) => boolean = () => true): TestRequest[] {
  return ctl.match(r => r.url === '/api/filter' && r.body?.collection === collection && pred(r.body.filter ?? {}));
}

const flush = (req: TestRequest, results: unknown[], total = results.length) => req.flush({ ok: true, data: { results, total } });

/** Answer the record's two relation reads: the one by `from` with `out`, the one by `to` with `into`. */
function answerGroups(m: Mounted, id: string, out: Edge[], into: Edge[], totals: { out?: number; in?: number } = {}): void {
  const byFrom = filterReqs(m.ctl, 'edges', f => f['from'] === id);
  const byTo = filterReqs(m.ctl, 'edges', f => f['to'] === id);
  expect(byFrom.length, `one read of the relations starting at ${id}`).toBe(1);
  expect(byTo.length, `one read of the relations ending at ${id}`).toBe(1);
  expect(byFrom[0]!.request.body.limit).toBe(10);
  expect(byTo[0]!.request.body.limit).toBe(10);
  flush(byFrom[0]!, out, totals.out ?? out.length);
  flush(byTo[0]!, into, totals.in ?? into.length);
}

const BOB = anEntity({ _id: 'bob', name: 'Bob Meyer', type: 'person' });
const OUT = [
  anEdge({ _id: 'o1', from: 'bob', to: 'acme', toName: 'Acme Corp', label: 'works_at' }),
  anEdge({ _id: 'o2', from: 'bob', to: 'atlas', toName: 'Project Atlas', label: 'member_of' }),
  anEdge({ _id: 'o3', from: 'bob', to: 'clara', toName: 'Clara Jung', label: 'knows' }),
];
const IN = [
  anEdge({ _id: 'i1', from: 'clara', fromName: 'Clara Jung', to: 'bob', label: 'knows' }),
  anEdge({ _id: 'i2', from: 'dana', fromName: 'Dana Weiss', to: 'bob', label: 'manages' }),
];

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const section = (host: HTMLElement) => host.querySelector<HTMLElement>('.drawer .rel-section');
const groups = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('.drawer .rel-group')];
/** A row's parts in the order they are drawn: `[label]` for the chip, the name as itself. */
const rowParts = (row: Element) => [...row.querySelectorAll('.rel-label, .rel-name')].map(b => b.classList.contains('rel-label') ? `[${text(b)}]` : text(b));

async function openBob(m: Mounted, out = OUT, into = IN, totals?: { out?: number; in?: number }): Promise<void> {
  m.state.open('entity', BOB);
  await settle(m.fixture);
  answerGroups(m, 'bob', out, into, totals);
  await settle(m.fixture);
}

describe('the record drawer lists the relations of the open record (Q-949)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('entity state: "Relations 5", "Starts here 3" with [label] → name, "Ends here 2" with name → [label]', async () => {
    const m = mount();
    await openBob(m);
    expect(text(section(m.host)?.querySelector('.rel-heading'))).toBe('Relations 5');
    const [out, into] = groups(m.host);
    expect(text(out!.querySelector('.rel-group-title'))).toContain('Starts here 3');
    expect(text(into!.querySelector('.rel-group-title'))).toContain('Ends here 2');
    expect([...out!.querySelectorAll('.rel-row')].map(rowParts)).toEqual([['[works_at]', 'Acme Corp'], ['[member_of]', 'Project Atlas'], ['[knows]', 'Clara Jung']]);
    expect([...into!.querySelectorAll('.rel-row')].map(rowParts)).toEqual([['Clara Jung', '[knows]'], ['Dana Weiss', '[manages]']]);
    expect(m.host.querySelector('.rel-more'), 'a "more" button where everything is shown').toBeNull();
  });

  it.each([['fact', aMemory({ _id: 'same-id' })], ['chrono', aChrono({ _id: 'same-id' })]] as const)('a %s opened in the drawer reads its relations by its own kind at each end, so edges stored with that kind are listed (A1)', async (kind, record) => {
    const m = mount();
    // open() is overloaded per kind (a kind and a record of another kind is a compile error), so the kind picks its overload
    if (kind === 'fact') m.state.open('fact', record as Fact);
    else m.state.open('chrono', record as ChronoEntry);
    await settle(m.fixture);
    const byFrom = filterReqs(m.ctl, 'edges', f => f['from'] === 'same-id');
    const byTo = filterReqs(m.ctl, 'edges', f => f['to'] === 'same-id');
    expect(byFrom.length, 'one read of the relations starting at it').toBe(1);
    expect(byTo.length, 'one read of the relations ending at it').toBe(1);
    expect(byFrom[0]!.request.body.filter, 'out: the from end is of its kind').toEqual({ from: 'same-id', fromKind: kind });
    expect(byTo[0]!.request.body.filter, 'in: the to end is of its kind, and a self relation is read once, under Starts here')
      .toEqual({ to: 'same-id', toKind: kind, $nor: [{ from: 'same-id', fromKind: kind }] });
    flush(byFrom[0]!, [anEdge({ _id: 'r1', from: 'same-id', to: 'acme', toName: 'Acme Corp', label: 'cites' })]);
    flush(byTo[0]!, []);
    await settle(m.fixture);
    expect(text(section(m.host)?.querySelector('.rel-heading')), 'its relation is listed').toBe('Relations 1');
  });

  it('paged state: 10 of 33 shown with "Show 10 more" and "23 not shown"; the button asks the next 10 with skip and appends them', async () => {
    const m = mount();
    const page = (from: number) => Array.from({ length: 10 }, (_, i) => anEdge({ _id: `w${from + i}`, from: `p${from + i}`, fromName: `Person ${from + i}`, to: 'bob', label: 'works_at' }));
    await openBob(m, OUT, page(0), { in: 33 });
    const into = groups(m.host)[1]!;
    expect(text(into.querySelector('.rel-group-title'))).toContain('Ends here 33');
    expect(into.querySelectorAll('.rel-row').length).toBe(10);
    const more = into.querySelector<HTMLButtonElement>('.rel-more button');
    expect(text(more)).toBe('Show 10 more');
    expect(text(into.querySelector('.rel-more'))).toContain('23 not shown');
    more!.click();
    const next = filterReqs(m.ctl, 'edges', f => f['to'] === 'bob');
    expect(next.length).toBe(1);
    expect(next[0]!.request.body).toEqual({ space: 'work', collection: 'edges', filter: { to: 'bob', toKind: { $in: [null, 'entity'] }, $nor: [{ from: 'bob', fromKind: { $in: [null, 'entity'] } }] }, limit: 10, skip: 10 });
    flush(next[0]!, page(10), 33);
    await settle(m.fixture);
    expect([...groups(m.host)[1]!.querySelectorAll('.rel-name')].map(text)).toEqual([...page(0), ...page(10)].map(e => e.fromName));
    expect(text(groups(m.host)[1]!.querySelector('.rel-more'))).toContain('13 not shown');
  });

  it('none state: no relation either way says so in words, with no group drawn', async () => {
    const m = mount();
    await openBob(m, [], []);
    expect(text(section(m.host)?.querySelector('.rel-heading'))).toBe('Relations 0');
    expect(text(section(m.host)?.querySelector('.rel-empty'))).toBe('No relation starts or ends at this record.');
    expect(groups(m.host)).toEqual([]);
  });

  it('an empty group beside a filled one says "None."', async () => {
    const m = mount();
    await openBob(m, OUT, []);
    const [out, into] = groups(m.host);
    expect(out!.querySelectorAll('.rel-row').length).toBe(3);
    expect(text(into!.querySelector('.rel-none'))).toBe('None.');
    expect(into!.querySelector('.rel-row')).toBeNull();
  });

  it('edge state: the two ends, each opening its record, and no relation read for the relation itself', async () => {
    const m = mount();
    m.state.open('edge', anEdge({ _id: 'o1', from: 'bob', fromName: 'Bob Meyer', to: 'acme', toName: 'Acme Corp', label: 'works_at' }));
    await settle(m.fixture);
    expect(filterReqs(m.ctl, 'edges'), 'an edge asked for relations of its own').toEqual([]);
    const s = section(m.host)!;
    expect(text(s.querySelector('.rel-heading'))).toBe('Ends 2');
    expect([...s.querySelectorAll('.rel-row')].map(r => text(r))).toEqual(['From Bob Meyer', 'To Acme Corp']);
    expect(text(s.querySelector('.rel-none'))).toContain('A relation has no relations of its own');
    s.querySelectorAll<HTMLButtonElement>('.rel-name')[1]!.click();
    const get = filterReqs(m.ctl, 'entities');
    expect(get.map(r => r.request.body.filter)).toEqual([{ _id: 'acme' }]);
    flush(get[0]!, [anEntity({ _id: 'acme', name: 'Acme Corp' })]);
    await settle(m.fixture);
    expect(m.state.drawerRecord()?.kind).toBe('entity');
    expect(m.state.drawerRecord()?.record._id).toBe('acme');
  });

  it('the name opens the other record and the chip opens the relation, each after one read of it', async () => {
    const m = mount();
    await openBob(m);
    const into = groups(m.host)[1]!;
    into.querySelector<HTMLButtonElement>('.rel-row .rel-name')!.click();
    const getEntity = filterReqs(m.ctl, 'entities');
    expect(getEntity.map(r => r.request.body.filter), 'the name read something other than the far end').toEqual([{ _id: 'clara' }]);
    flush(getEntity[0]!, [anEntity({ _id: 'clara', name: 'Clara Jung' })]);
    await settle(m.fixture);
    expect([m.state.drawerRecord()?.kind, m.state.drawerRecord()?.record._id]).toEqual(['entity', 'clara']);
    answerGroups(m, 'clara', [], []);

    m.state.open('entity', BOB);
    await settle(m.fixture);
    answerGroups(m, 'bob', OUT, IN);
    await settle(m.fixture);
    groups(m.host)[0]!.querySelector<HTMLButtonElement>('.rel-row .rel-label')!.click();
    const getEdge = filterReqs(m.ctl, 'edges', f => f['_id'] !== undefined);
    expect(getEdge.map(r => r.request.body.filter), 'the chip read something other than the relation').toEqual([{ _id: 'o1' }]);
    flush(getEdge[0]!, [OUT[0]!]);
    await settle(m.fixture);
    expect([m.state.drawerRecord()?.kind, m.state.drawerRecord()?.record._id]).toEqual(['edge', 'o1']);
  });

  it('an end deleted since says it is gone, and the drawer stays on the open record', async () => {
    const m = mount();
    await openBob(m);
    const row = groups(m.host)[0]!.querySelector('.rel-row')!;
    row.querySelector<HTMLButtonElement>('.rel-name')!.click();
    flush(filterReqs(m.ctl, 'entities')[0]!, []);
    await settle(m.fixture);
    expect(m.state.drawerRecord()?.record._id).toBe('bob');
    expect(text(groups(m.host)[0]!.querySelector('.rel-row'))).toContain('This record no longer exists.');
  });

  it('both buttons of a row carry translated spoken names that say which record and which relation', async () => {
    const m = mount();
    await openBob(m);
    const [out, into] = groups(m.host);
    const outRow = out!.querySelector('.rel-row')!;
    expect(outRow.querySelector('.rel-name')!.getAttribute('aria-label')).toBe('Open Acme Corp');
    expect(outRow.querySelector('.rel-label')!.getAttribute('aria-label')).toBe('Open the relation Bob Meyer works_at Acme Corp');
    const inRow = into!.querySelector('.rel-row')!;
    expect(inRow.querySelector('.rel-name')!.getAttribute('aria-label')).toBe('Open Clara Jung');
    expect(inRow.querySelector('.rel-label')!.getAttribute('aria-label')).toBe('Open the relation Clara Jung knows Bob Meyer');
    const targets = [...section(m.host)!.querySelectorAll('.rel-name, .rel-label')];
    expect(targets.length, 'name and chip of each of the five rows').toBe(10);
    expect(targets.filter(t => !(t instanceof HTMLButtonElement)).map(text), 'a relation target drawn as something that is no button').toEqual([]);
  });

  it('on a personal view the section sits outside the disabled fieldset, so its buttons still work, and every read goes to the view', async () => {
    const m = mount('@lens');
    TestBed.inject(ViewsStore).views.set([VIEW_LENS]);
    m.state.open('entity', BOB);
    await settle(m.fixture);
    const edgeReads = filterReqs(m.ctl, 'edges');
    expect(edgeReads.map(r => r.request.body.space), 'a relation read that left the view').toEqual(['@lens', '@lens']);
    for (const r of edgeReads) flush(r, r.request.body.filter.from === 'bob' ? OUT : IN);
    await settle(m.fixture);
    expect(m.host.querySelector('fieldset')?.disabled, 'the form is not read-only on a view').toBe(true);
    const s = section(m.host)!;
    expect(s.closest('fieldset, form'), 'the relations sit inside the form').toBeNull();
    const buttons = [...s.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.length).toBe(10);
    expect(buttons.filter(b => b.matches(':disabled')).length, 'relation buttons a view cannot press').toBe(0);
    buttons[1]!.click();
    // One read of the far end by its id alone, on the view: the view's own merge answers, and the client names no member space.
    expect(filterReqs(m.ctl, 'entities').map(r => [r.request.body.space, r.request.body.filter, r.request.body.limit])).toEqual([['@lens', { _id: 'acme' }, 1]]);
  });

  it('a read of a row\'s record that answers after the user moved to another record changes nothing', async () => {
    const m = mount();
    await openBob(m);
    groups(m.host)[1]!.querySelector<HTMLButtonElement>('.rel-row .rel-name')!.click();
    const late = filterReqs(m.ctl, 'entities');
    expect(late.length).toBe(1);
    m.state.open('entity', anEntity({ _id: 'dana', name: 'Dana Weiss' }));
    await settle(m.fixture);
    expect(late[0]!.cancelled, 'the read for the record the user left is still running').toBe(true);
    answerGroups(m, 'dana', [], []);
    expect(m.state.drawerRecord()?.record._id).toBe('dana');
  });

  it('a read that answers after the drawer closed does not open it again', async () => {
    const m = mount();
    await openBob(m);
    groups(m.host)[0]!.querySelector<HTMLButtonElement>('.rel-row .rel-name')!.click();
    const late = filterReqs(m.ctl, 'entities');
    m.state.close();
    await settle(m.fixture);
    expect(late[0]!.cancelled, 'the read for the closed drawer is still running').toBe(true);
    expect(m.state.drawerRecord()).toBeNull();
  });

  it('a read that is refused or fails says the record could not be opened, never that it no longer exists', async () => {
    const m = mount();
    await openBob(m);
    groups(m.host)[0]!.querySelector<HTMLButtonElement>('.rel-row .rel-name')!.click();
    filterReqs(m.ctl, 'entities')[0]!.flush({ ok: false, error: 'forbidden' }, { status: 403, statusText: 'Forbidden' });
    await settle(m.fixture);
    const row = groups(m.host)[0]!.querySelector('.rel-row')!;
    expect(text(row)).toContain('This record could not be opened.');
    expect(text(row), 'a refusal drawn as a deletion').not.toContain('no longer exists');
    row.querySelector<HTMLButtonElement>('.rel-label')!.click();
    filterReqs(m.ctl, 'edges', f => f['_id'] !== undefined)[0]!.error(new ProgressEvent('error'));
    await settle(m.fixture);
    expect(text(groups(m.host)[0]!.querySelector('.rel-row')), 'a network error drawn as a deletion').not.toContain('no longer exists');
    expect(m.state.drawerRecord()?.record._id).toBe('bob');
  });

  it('a failed "Show more" keeps the rows and the button and says so, so it can be tried again', async () => {
    const m = mount();
    const page = (from: number) => Array.from({ length: 10 }, (_, i) => anEdge({ _id: `w${from + i}`, from: `p${from + i}`, fromName: `Person ${from + i}`, to: 'bob', label: 'works_at' }));
    await openBob(m, OUT, page(0), { in: 33 });
    groups(m.host)[1]!.querySelector<HTMLButtonElement>('.rel-more button')!.click();
    filterReqs(m.ctl, 'edges', f => f['to'] === 'bob')[0]!.flush({ ok: false, error: 'busy' }, { status: 500, statusText: 'Server Error' });
    await settle(m.fixture);
    const into = groups(m.host)[1]!;
    expect(into.querySelectorAll('.rel-row').length, 'the rows already shown were replaced').toBe(10);
    expect(text(into.querySelector('[role="alert"]'))).toBe('Could not read these relations.');
    expect(text(into.querySelector('.rel-more button')), 'no button left to try again').toBe('Show 10 more');
  });

  it('a group that failed leaves the heading without a count, and the group that answered is still listed', async () => {
    const m = mount();
    m.state.open('entity', BOB);
    await settle(m.fixture);
    flush(filterReqs(m.ctl, 'edges', f => f['from'] === 'bob')[0]!, OUT);
    filterReqs(m.ctl, 'edges', f => f['to'] === 'bob')[0]!.flush({ ok: false, error: 'busy' }, { status: 500, statusText: 'Server Error' });
    await settle(m.fixture);
    const heading = section(m.host)!.querySelector('.rel-heading')!;
    expect(text(heading)).toBe('Relations');
    expect(heading.querySelector('.rel-count'), 'a count that adds one group to nothing').toBeNull();
    const [out, into] = groups(m.host);
    expect(out!.querySelectorAll('.rel-row').length).toBe(3);
    expect(text(into!.querySelector('[role="alert"]'))).toBe('Could not read these relations.');
    expect(into!.querySelector('.rel-group-title .rel-count'), 'a count for a group that was not read').toBeNull();
  });

  it('before the relations answer the section says it is reading, with no empty group and no count', async () => {
    const m = mount();
    m.state.open('entity', BOB);
    await settle(m.fixture);
    expect(text(section(m.host)?.querySelector('.rel-heading'))).toBe('Relations');
    expect(section(m.host)?.querySelector('.rel-heading .rel-count'), 'a count before there is one').toBeNull();
    expect(groups(m.host), 'groups drawn with nothing in them').toEqual([]);
    expect(text(section(m.host)?.querySelector('[role="status"]'))).toBe('Reading the relations…');
    answerGroups(m, 'bob', OUT, IN);
    await settle(m.fixture);
    expect(section(m.host)?.querySelector('[role="status"]'), 'the reading line stayed after the answer').toBeNull();
  });
});
