/**
 * The links of a record outlive every order of opening, editing, saving, lost answers and other people's changes (Q-1065).
 *
 * ## The rule
 *
 * A save changes only the links its reader added or took off. The server is sent a WHOLE list, so a list taken from a form that is
 * older than the record silently detaches what was linked meanwhile, or attaches again what was detached.
 *
 * ## What is driven
 *
 * The two real forms (`FileMetaStore`, `RecordDrawerState`) against one modelled server, through random orders drawn from a seed. A
 * request waits until the run delivers it; a save can be stored without an answer, or refused. The reader only touches the links `r*`,
 * everybody else only `x*`, so what the `x*` must be is known without asking the code under test. A save pressed in a form whose links
 * were not touched since it was opened or cancelled must send no list at all, whatever an earlier opening's save came to.
 *
 * One order is left out on purpose: another change between a save's own read of the links and its write. The request has no way to say
 * "add this one", so that gap of one round trip stays.
 *
 * A failure names its seed and the steps that led to it.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, it, expect } from 'vitest';
import { Observable, of, type Subscriber } from 'rxjs';
import { seededRandom } from './diagram-layout/seeded-random';
import { idsOf } from './edited-links';
import { BrainApi } from './brain-api.service';
import { FilesApi } from './files-api.service';
import { FileMetaStore } from '../pages/files/file-meta.store';
import { BrainStore } from '../pages/brain/brain-store.service';
import { EntityRefPicker } from '../pages/brain/entity-ref-picker.service';
import { RecordDrawerState } from '../pages/brain/record-drawer-state.service';
import { aMemory } from '../testing/records';

const SEEDS = 300;
const STEPS = 60;
/** How many answered saves with an edited link each form must have been judged on, over all seeds: fewer proves nothing. */
const JUDGED_AT_LEAST = 100;

/** One press of Save: what the reader wanted of each link they changed, and whether no other save was under way beside it. */
interface Save { wanted: Map<string, boolean>; alone: boolean; done: boolean; untouched?: boolean }
type Outcome = 'answered' | 'lost' | 'refused';
interface Request { save: Save | null; writesLinks: boolean; deliver: (outcome: Outcome) => void }

/** The record on the server, and the requests under way to it. */
class Server {
  readonly links = new Set<string>(['r0', 'r1', 'x0', 'x1']);
  /** What everybody else made of their own links. */
  readonly others = new Set<string>(['x0', 'x1']);
  readonly waiting: Request[] = [];
  readonly saves: Save[] = [];
  /** The save whose press or whose answered read is running right now. */
  during: Save | null = null;
  onStored: (save: Save) => void = () => undefined;
  onSentUntouched: (links: string[]) => void = () => undefined;

  private request<T>(answer: (send: Subscriber<T>, outcome: Outcome) => void, writesLinks = false): Observable<T> {
    return new Observable<T>(send => {
      const save = this.during;
      this.waiting.push({ save, writesLinks, deliver: outcome => { this.during = save; answer(send, outcome); this.during = null; } });
    });
  }

  /** A read of a form's own holds what stood there when it was asked; a save's read holds what stands there when it is answered. */
  read<T>(shape: (links: string[]) => T): Observable<T> {
    return new Observable<T>(send => {
      const asked = this.during ? null : [...this.links];
      this.request<T>((to, outcome) => {
        if (outcome !== 'answered') { this.end(); to.error({ status: 503 }); return; }
        to.next(shape(asked ?? [...this.links])); to.complete();
      }).subscribe(send);
    });
  }

  write<T>(links: string[] | undefined, answered: T): Observable<T> {
    if (links && this.during?.untouched) this.onSentUntouched(links);
    return this.request<T>((to, outcome) => {
      if (outcome !== 'refused' && links) { this.links.clear(); for (const id of links) this.links.add(id); }
      const save = this.during;
      this.end();
      if (outcome !== 'answered') { to.error({ status: outcome === 'lost' ? 502 : 409 }); return; }
      if (save) this.onStored(save);
      to.next(answered); to.complete();
    }, links !== undefined);
  }

  /** A list of links is on its way here: another change now is the order the header leaves out. */
  linksOnTheirWay(): boolean { return this.waiting.some(request => request.writesLinks); }

  private end(): void { if (this.during) this.during.done = true; }
}

/** What the run needs of a form. */
interface Form {
  open(): void;
  /** The details can be typed into. */
  ready(): boolean;
  ids(): string[];
  type(ids: string[]): void;
  save(): void;
  /** A read of the open record while nothing is typed. */
  refresh(): void;
  /** What was typed is thrown away. */
  cancel(): void;
}

function fileForm(server: Server): Form {
  const record = (links: string[]) => ({ _id: 'a.md', path: 'a.md', tags: [], linkEntities: links, linkFacts: [], linkChronos: [] });
  const api = {
    getFileMeta: () => server.read(record),
    updateFileMeta: (_s: string, _p: string, body: { linkEntities?: string[] }) => server.write(body.linkEntities, { _id: 'a.md', path: 'a.md', tags: [] }),
  };
  TestBed.configureTestingModule({ providers: [FileMetaStore, { provide: FilesApi, useValue: api }] });
  const store = TestBed.inject(FileMetaStore);
  return {
    open: () => store.load('work', 'a.md'),
    ready: () => !store.reading() && !store.saving() && store.selectedMeta() !== null,
    ids: () => idsOf(store.model.linkEntities),
    type: ids => { store.model.linkEntities = ids.join(', '); },
    save: () => store.save('work', 'a.md'),
    refresh: () => store.refresh('work', 'a.md'),
    cancel: () => store.reseed(),
  };
}

function drawerForm(server: Server, random: () => number): Form {
  const api = {
    getEntitiesByIds: () => of({ entities: [] }),
    withLinks: (_s: string, _k: string, rows: object[]) => server.read(links => rows.map(row => ({ ...row, linkEntities: links }))),
    updateFact: (_s: string, id: string, { linkEntities, ...body }: { linkEntities?: string[] }) => server.write(linkEntities, { ...aMemory({ _id: id }), ...body, linkEntities: undefined }),
  };
  TestBed.configureTestingModule({ providers: [RecordDrawerState, BrainStore, EntityRefPicker, { provide: BrainApi, useValue: api }] });
  const state = TestBed.inject(RecordDrawerState), store = TestBed.inject(BrainStore);
  state.spaceId.set('work');
  const listAgain = (links: string[] | undefined): void => store.facts.set([aMemory({ _id: 'm1', linkEntities: links })]);
  listAgain([...server.links]);
  const openRow = (): void => state.open('fact', store.facts()[0]!);
  return {
    // The drawer opens a row of the page's list: read just now, some time ago, or without its links.
    open: () => {
      const how = random();
      if (how < 0.4) listAgain([...server.links]);
      else if (how < 0.5) listAgain(undefined);
      openRow();
    },
    ready: () => state.drawerRecord() !== null,
    ids: () => idsOf(state.drawerEditMemory.linkEntities),
    type: ids => { state.drawerEditMemory.linkEntities = ids.join(', '); },
    save: () => { if (!state.drawerSaving()) state.save(); },
    refresh: () => undefined,
    cancel: () => { state.close(); openRow(); },
  };
}

/** One random run; returns how many answered saves were judged. Throws with the steps taken on the first wrong link. */
function run(seed: number, make: (server: Server, random: () => number) => Form): number {
  const random = seededRandom(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const server = new Server(), form = make(server, random), steps: string[] = [];
  let judged = 0;
  /** The links as the reader found them in the form, and whether they typed since. */
  let found = new Set<string>(), typing = false;
  /** No link was typed since the form was opened or cancelled. */
  let untouched = true;
  const fail = (why: string): never => { throw new Error(`seed ${seed}: ${why}\n${steps.join('\n')}`); };
  const sorted = (ids: Iterable<string>): string => [...ids].sort().join(' ');
  server.onStored = save => {
    if (!save.alone || server.saves.at(-1) !== save || save.wanted.size === 0) return;
    judged += 1;
    for (const [id, linked] of save.wanted) if (server.links.has(id) !== linked) fail(`${id} should be ${linked ? 'linked' : 'gone'} after the save, stored: ${sorted(server.links)}`);
  };
  // Kept and judged after the step: thrown here, inside the form's request chain, it would only become a save that failed.
  let sentUntouched = '';
  server.onSentUntouched = links => { sentUntouched ||= `a save sent ${sorted(links) || 'an empty list'} though no link was touched`; };
  const deliver = (outcome: Outcome): void => {
    if (server.waiting.length === 0) return;
    const [request] = server.waiting.splice(Math.floor(random() * server.waiting.length), 1);
    steps.push(`${request!.save ? `save ${server.saves.indexOf(request!.save) + 1}'s request` : 'a read'} ${outcome}`);
    request!.deliver(outcome);
  };
  const acts: Record<string, () => void> = {
    open: () => { form.open(); typing = false; untouched = true; steps.push('open'); },
    cancel: () => { if (form.ready()) { form.cancel(); typing = false; untouched = true; steps.push('cancel'); } },
    refresh: () => { if (!typing && form.ready()) { form.refresh(); steps.push('refresh'); } },
    type: () => {
      if (!form.ready()) return;
      if (!typing) { found = new Set(form.ids()); typing = true; untouched = false; }
      const id = pick(['r0', 'r1', 'r2', 'r3']), now = form.ids();
      form.type(now.includes(id) ? now.filter(other => other !== id) : [...now, id]);
      steps.push(`type: ${sorted(form.ids())}`);
    },
    save: () => {
      if ((!typing && !untouched) || !form.ready() || (untouched && random() < 0.5)) return;
      const now = new Set(form.ids());
      if (untouched) found = now;
      const wanted = new Map([...now, ...found].filter(id => id.startsWith('r') && now.has(id) !== found.has(id)).map(id => [id, now.has(id)]));
      const save: Save = { wanted, alone: server.saves.every(other => other.done), done: false, untouched };
      server.saves.push(save);
      steps.push(`save ${server.saves.length}: ${sorted(now)}`);
      server.during = save; form.save(); server.during = null;
      if (server.waiting.every(request => request.save !== save)) save.done = true;
      typing = false;
    },
    others: () => {
      if (server.linksOnTheirWay()) return;
      const id = pick(['x0', 'x1', 'x2', 'x3']), off = server.links.has(id);
      for (const set of [server.links, server.others]) if (off) set.delete(id); else set.add(id);
      steps.push(`somebody else ${off ? 'detaches' : 'links'} ${id}`);
    },
    answer: () => deliver('answered'),
    fail: () => deliver(pick(['lost', 'refused'])),
  };
  const deck = ['open', 'cancel', 'refresh', 'type', 'type', 'type', 'save', 'save', 'others', 'others', 'answer', 'answer', 'answer', 'answer', 'fail', 'fail', 'cancel'];
  const judgeOthers = (): void => {
    if (sentUntouched) fail(sentUntouched);
    const held = [...server.links].filter(id => id.startsWith('x'));
    if (sorted(held) !== sorted(server.others)) fail(`the others' links should be ${sorted(server.others)}, stored: ${sorted(held)}`);
  };
  acts['open']!();
  for (let step = 0; step < STEPS; step += 1) { acts[pick(deck)]!(); judgeOthers(); }
  // Opened once more, and everything under way ends: nothing may keep the form shut.
  acts['open']!();
  for (let left = 200; server.waiting.length > 0 && left > 0; left -= 1) { deliver('answered'); judgeOthers(); }
  if (server.waiting.length > 0) fail('requests never end');
  if (!form.ready()) fail('the form never opens again');
  return judged;
}

describe.each([['the details of a file', fileForm], ['the record drawer', drawerForm]] as const)('%s, in any order of events', (_name, make) => {
  afterEach(() => TestBed.resetTestingModule());

  it('a save changes the links its reader changed, and no other', () => {
    let judged = 0;
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      TestBed.resetTestingModule();
      judged += run(seed, make);
    }
    expect(judged, 'answered saves that were judged').toBeGreaterThan(JUDGED_AT_LEAST);
  });
});
