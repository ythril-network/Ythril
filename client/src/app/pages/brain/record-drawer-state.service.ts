import { Injectable, inject, signal } from '@angular/core';
import { Subject, map, switchMap, type Observable } from 'rxjs';
import { ChronoType, ChronoStatus, Fact, Entity, Edge, ChronoEntry, KnowledgeType } from '../../core/api.types';
import { BrainApi } from '../../core/brain-api.service';
import { editedFields, idsOf, linksToSave, mergedLinks, noteUnanswered, takenBack, type Unanswered } from '../../core/edited-links';
import { removalOf, type Removal } from '../../core/removed-fields';
import { faultOrNoAnswer, type RefusalSource, type WireRow } from '../../core/refusal-text';
import { RetypeConfirmService } from '../../core/retype-confirm.service';
import { splitWriteWarnings } from '../../core/write-warnings';
import { sameRecord } from '../../shared/same-record';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { chronoDateOf, chronoFieldOf } from './brain-format';
import { isRetypeCancelled, saveWithRetype, type PropertyEdit } from './retype-flow';

/**
 * State for the record detail drawer — one drawer edits ONE record (memory/entity/edge/chrono),
 * opened from every record tab.
 *
 * Extracted from BrainComponent (A17.9b-5). Owns the drawer's own signals (`drawerRecord`/`Saving`/
 * `Failure`/`Warnings`), its four plain edit models, and the open/save/close cycle. It consumes the already-split
 * collaborators — `BrainStore` (record lists + schema helpers), `EntityRefPicker` (chip name
 * resolution), `BrainApi` (persistence) — and the pure `brain-format` utils.
 *
 * `spaceId` is fed by the shell (its `activeSpaceId` is nav state), mirroring `EntityRefPicker`.
 *
 * The plain edit models render under OnPush only because `open()` writes the `drawerRecord` SIGNAL in
 * the same turn — that coupling is load-bearing and pinned by the drawer component's spec.
 *
 * ## What a save answers (bundle-23, Q-93)
 *
 * The drawer holds what the last save ANSWERED, as data: `drawerFailure` is the refused answer itself (the component that shows
 * it has the translation service and words it, and marks the property rows it names) and `drawerWarnings` the `warnings` of a
 * save that succeeded, kept until the next save replaces them. The answer carries neither a record's links nor the names of an
 * edge's ends, so the saved record keeps the links as the save left them and the names it was opened with. Every save goes through `saveWithRetype`, so a
 * type change a strict space refuses for the keys it would leave behind can be confirmed and sent again with those keys removed.
 *
 * An answer belongs to the record it was asked for, whatever is open when it comes (Q-1065): the same record opened again takes it for
 * every field not typed in since, another record is left alone, and a failure nothing on screen can show goes to `failedElsewhere`.
 *
 * Provided by BrainComponent (not root): one instance per mounted page.
 */

/** The four record kinds one drawer edits. */
export type DrawerKind = KnowledgeType;

/**
 * What the drawer is holding — a discriminated union, so reading `record.fact` is only legal once
 * `kind` has been narrowed to `'fact'`.
 *
 * This used to be `{ kind: DrawerKind; record: any }`, and the `any` was load-bearing in the wrong
 * direction: `open()` reads `record.fact`, `record.name`, `record.label` and `record.title` on four
 * different shapes, so nothing stopped a caller passing an Edge as a `'fact'` and getting a drawer
 * with an undefined fact and no error anywhere.
 */
export type DrawerRecord =
  | { kind: 'fact'; record: Fact }
  | { kind: 'entity'; record: Entity }
  | { kind: 'edge'; record: Edge }
  | { kind: 'chrono'; record: ChronoEntry };

type Props = Record<string, string | number | boolean>;

type LinkLists = { linkEntities?: string[]; linkFacts?: string[] };

/** The link lists each kind has. An entity and an edge are joined by edges alone. */
const LINK_LISTS: Record<DrawerKind, readonly (keyof LinkLists)[]> = { fact: ['linkEntities'], chrono: ['linkEntities', 'linkFacts'], entity: [], edge: [] };

/** The links of a record; a list left out says "not read", never "linked to nothing". */
function linksOf(record: object): LinkLists {
  const { linkEntities, linkFacts } = record as LinkLists;
  return { ...(linkEntities ? { linkEntities } : {}), ...(linkFacts ? { linkFacts } : {}) };
}

/** The links an edit model holds, whose entity field is one comma-separated text. */
function linksIn(draft: object): LinkLists {
  const { linkEntities, linkFacts } = draft as { linkEntities?: string; linkFacts?: string[] };
  return { ...(linkEntities === undefined ? {} : { linkEntities: idsOf(linkEntities) }), ...(linkFacts ? { linkFacts: [...linkFacts] } : {}) };
}

/**
 * An edit model with these links in it, in its own shape; a list that is absent leaves the field alone, and one the model has no field for
 * is left out (a fact's row carries an empty `linkFacts`). New, because the link fields repaint only for another object.
 */
const withFormLinks = <D extends object>(draft: D, { linkEntities, linkFacts }: LinkLists): D =>
  ({ ...draft, ...(linkEntities && 'linkEntities' in draft ? { linkEntities: linkEntities.join(', ') } : {}), ...(linkFacts && 'linkFacts' in draft ? { linkFacts: [...linkFacts] } : {}) });

/** Whether `a` is a later version of the record than `b`: the server counts every write of a record in `seq`. */
const isNewer = (a: { seq?: number }, b: { seq?: number }): boolean => a.seq !== undefined && b.seq !== undefined && a.seq > b.seq;

/** A saved record with the links of `before` for every list the save says nothing about: a save that edited no link reads none. */
const keepingLinks = <T extends object>(before: object, saved: T): T => {
  const kept = linksOf(before);
  return Object.keys(kept).length ? { ...saved, ...kept, ...linksOf(saved) } : saved;
};

/** A list with a saved record in its row's place, unless the row was read from the server after that save. */
const replacedBy = <T extends { _id: string; seq?: number }>(saved: T) => (rows: T[]): T[] =>
  rows.map(row => row._id === saved._id && !isNewer(row, saved) ? keepingLinks(row, saved) : row);

/**
 * One record's saves: the link lists this opening sent without an answer so far (`Unanswered`), how many saves were sent, and the newest
 * one answered. The two counts outlive the opening, because an answer may come after the record is open again.
 */
type SaveHistory = { unanswered: Unanswered<keyof LinkLists>; sent: number; answered: number };

/**
 * The fields whose empty form says nothing in a request, so that an emptied one has to be named as a removal: those a request leaves out while
 * they are empty, and the tags of an entity and an edge, which the server unites with the stored ones. Every other field is sent, empty or not.
 */
const LEFT_OUT: Record<DrawerKind, readonly string[]> = { fact: [], entity: ['tags'], edge: ['type', 'weight', 'tags'], chrono: ['endsAt', 'confidence'] };

/** The fields of `LEFT_OUT` that hold something in a draft: neither null nor an empty text or list, and 0 is a value. */
const filledIn = (kind: DrawerKind, draft: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(draft).filter(([field, value]) => LEFT_OUT[kind].includes(field) && String(value ?? '').trim() !== ''));

/**
 * The dates of a chrono entry. The form holds them to the minute and shows none for a text without one clear meaning, so a save names only the
 * ones a person changed; sent with every save, a new title would cut the seconds off and make a whole day a time (Q-631).
 */
const CHRONO_DATES = ['startsAt', 'endsAt'] as const;
type ChronoDateName = (typeof CHRONO_DATES)[number];
type ChronoDates = Partial<Record<ChronoDateName, string>>;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The tags of a draft, whichever kind it is of. */
const tagsIn = (draft: object): string[] => (draft as { tags?: string[] }).tags ?? [];

/** Whether the stored properties hold what was sent as `key`: the server spells a language (`label@DE`) its own way. */
const isStoredAs = (stored: Props, key: string): boolean =>
  Object.hasOwn(stored, key) || Object.keys(stored).some(other => other.toLowerCase() === key.toLowerCase());

@Injectable()
export class RecordDrawerState {
  private brainApi = inject(BrainApi);
  private store = inject(BrainStore);
  private picker = inject(EntityRefPicker);
  private retype = inject(RetypeConfirmService);

  /** Active brain space. Kept in sync by the shell, whose `activeSpaceId` is nav state. */
  readonly spaceId = signal('');

  drawerRecord = signal<DrawerRecord | null>(null);
  drawerSaving = signal(false);
  /** The refused answer of the last save, as the request gave it; null when the last save did not fail. */
  readonly drawerFailure = signal<RefusalSource | null>(null);
  /** The `warnings` of the last successful save: shown until the next save replaces them or the reader dismisses them. */
  readonly drawerWarnings = signal<WireRow[]>([]);
  /** The save's warnings were cut by the server (`warningsTruncated`): the notice says rows were left out. */
  readonly drawerWarningsTruncated = signal(false);

  /**
   * The stored properties this form knows, with the values it knows them by: those the record had when the form was filled, and those a save
   * of this form stored. A type change must not treat them as untouched seeds, and only they can be missing from the form, or empty in it,
   * because the person removed them: a property stored elsewhere comes with the answer to a save, and the form never showed it (Q-1197).
   */
  private stored: ReadonlyMap<string, Props[string]> = new Map();
  /** What saves without an answer sent (a lost connection, a server error): it may be stored, so taking it out of the form is a removal too. */
  private unanswered: ReadonlyMap<string, Props[string]> = new Map();
  /** The same for the fields beside the properties (`LEFT_OUT`). */
  private unansweredFields: Record<string, unknown> = {};
  /** The dates such a save changed or removed: the next save names them even when the person has set them back. */
  private unansweredDates: ReadonlySet<ChronoDateName> = new Set();

  /** The space the open record was opened in: its saves go there, whatever space the page shows by then. */
  private openedIn = '';
  /** Counts the openings: a save belongs to the one it was sent from, whatever answers changed the open record since. */
  private opening = 0;

  /** Every record saved here, by `keyOf`. */
  private readonly histories = new Map<string, SaveHistory>();

  private keyOf(dr: DrawerRecord): string { return `${this.openedIn}/${dr.kind}/${dr.record._id}`; }

  private historyOf(key: string): SaveHistory {
    const known: SaveHistory = this.histories.get(key) ?? { unanswered: new Map(), sent: 0, answered: 0 };
    this.histories.set(key, known);
    return known;
  }

  /** A save failed whose record is not open any more, or was sent again since: the host says it, naming the record. */
  readonly failedElsewhere = new Subject<{ record: DrawerRecord; error: RefusalSource }>();

  /**
   * The last record a `save()` persisted, for hosts that keep their OWN copies of records.
   *
   * `save()` already patches the `BrainStore` lists, which is all the brain page needs. The graph
   * page holds per-node `nodeMemories`/`nodeChrono` arrays the store never sees, so without this it
   * would save successfully and still show the stale row underneath — the silent-staleness shape.
   * Deliberately a signal rather than a callback so a host reacts declaratively and one host cannot
   * overwrite another's handler.
   */
  readonly lastSaved = signal<DrawerRecord | null>(null);

  drawerEditMemory = { fact: '', type: '', tags: [] as string[], linkEntities: '', description: '', properties: {} as Props };
  drawerEditEntity = { name: '', type: '', tags: [] as string[], description: '', properties: {} as Props };
  drawerEditEdge = { label: '', type: '', weight: null as number | null, tags: [] as string[], description: '', properties: {} as Props };
  drawerEditChrono = { title: '', kind: 'event' as string, status: 'upcoming' as string, startsAt: '', endsAt: '', description: '', tags: [] as string[], linkEntities: '', confidence: null as number | null, linkFacts: [] as string[], properties: {} as Props };

  /** The edit model of one kind. */
  private draftOf(kind: DrawerKind): { properties: Props } {
    switch (kind) {
      case 'fact': return this.drawerEditMemory;
      case 'entity': return this.drawerEditEntity;
      case 'edge': return this.drawerEditEdge;
      case 'chrono': return this.drawerEditChrono;
    }
  }

  /** The open record's edit model as JSON, or '' while nothing is open: what `isDirty` compares. */
  private draftJson(): string {
    const dr = this.drawerRecord();
    return dr ? JSON.stringify(this.draftOf(dr.kind)) : '';
  }

  /** The draft as it was when the record was opened, or as the save that last succeeded left it. */
  private openedWith = '';

  /** True when the open record's edit differs from what it was opened with (or last saved): leaving now would lose it (Q-701). */
  isDirty(): boolean {
    return this.drawerRecord() !== null && this.draftJson() !== this.openedWith;
  }

  /** A memory's type changed (the type is a free choice, so it may also be cleared): re-seed from the new type's schema. */
  onMemoryTypeChange(type: string): void {
    const from = this.drawerEditMemory.type;
    this.drawerEditMemory.type = type;
    this.drawerEditMemory.properties = this.store.retypeProperties('fact', this.drawerEditMemory.properties, from, type, this.known());
  }

  /** A drawer entity's type changed: the old type's untouched seeds go, the new type's are added (mirrors the create form). */
  onEntityTypeChange(type: string): void {
    const from = this.drawerEditEntity.type;
    this.drawerEditEntity.type = type;
    this.drawerEditEntity.properties = this.store.retypeProperties('entity', this.drawerEditEntity.properties, from, type, this.known());
  }

  /** A drawer edge's relation changed: an edge's properties belong to its label, so they follow it. */
  onEdgeLabelChange(label: string): void {
    const from = this.drawerEditEdge.label;
    this.drawerEditEdge.label = label;
    this.drawerEditEdge.properties = this.store.retypeProperties('edge', this.drawerEditEdge.properties, from, label, this.known());
  }

  /** Effective chrono type for schema lookup. */
  drawerChronoKind(): string {
    return this.drawerEditChrono.kind;
  }

  /** A drawer chrono's kind changed (mirrors the create form). */
  onChronoKindChange(kind: string): void {
    const from = this.drawerEditChrono.kind;
    this.drawerEditChrono.kind = kind;
    this.drawerEditChrono.properties = this.store.retypeProperties('chrono', this.drawerEditChrono.properties, from, kind, this.known());
  }

  /**
   * Open the drawer on one record.
   *
   * Four overloads rather than one `(kind, record: any)`: the kind and the record are separate
   * arguments, and TypeScript will not narrow the second from the first on its own. Stating the four
   * legal pairings is what makes `open('fact', someEdge)` a compile error at all eight call sites —
   * four of which are templates, checked because the client builds with `strictTemplates`.
   */
  open(kind: 'fact', record: Fact): void;
  open(kind: 'entity', record: Entity): void;
  open(kind: 'edge', record: Edge): void;
  open(kind: 'chrono', record: ChronoEntry): void;
  open(kind: DrawerKind, record: Fact | Entity | Edge | ChronoEntry): void {
    // The one assertion in this method, and the overloads above are what make it sound: every caller
    // has already been checked against a single legal (kind, record) pairing.
    const target = { kind, record } as DrawerRecord;
    this.openedIn = this.spaceId();
    this.opening++;
    this.drawerFailure.set(null);
    this.dismissWarnings();
    this.drawerSaving.set(false);
    this.histories.get(this.keyOf(target))?.unanswered.clear();
    this.forgetUnanswered();
    this.fill(target);
  }

  /** Nothing is open about what is stored: the record was read anew, or its newest save was answered. */
  private forgetUnanswered(): void {
    this.unanswered = new Map();
    this.unansweredFields = {};
    this.unansweredDates = new Set();
  }

  /** Show one record: the edit model of its kind is filled from it. */
  private fill(target: DrawerRecord): void {
    const record = target.record;
    this.drawerRecord.set(target);
    this.stored = new Map(Object.entries(record.properties ?? {}));
    // Only facts and chrono entries carry entity references — the other two kinds have no such field.
    const ids: string[] = 'linkEntities' in record ? (record.linkEntities ?? []) : [];
    if (ids.length) this.picker.resolveEntityNames(ids);
    if (target.kind === 'fact') {
      const r = target.record;
      this.drawerEditMemory = {
        fact: r.fact,
        type: r.type ?? '',
        tags: [...(r.tags ?? [])],
        linkEntities: (r.linkEntities ?? []).join(', '),
        description: r.description ?? '',
        // A memory is seeded from ITS OWN type, and none at all while it has none.
        properties: this.store.buildPropertiesObject('fact', r.properties ?? {}, r.type),
      };
    } else if (target.kind === 'entity') {
      const r = target.record;
      this.drawerEditEntity = {
        name: r.name,
        type: r.type ?? '',
        tags: [...(r.tags ?? [])],
        description: r.description ?? '',
        properties: this.store.buildPropertiesObject('entity', r.properties ?? {}, r.type),
      };
    } else if (target.kind === 'edge') {
      const r = target.record;
      this.drawerEditEdge = {
        label: r.label,
        type: r.type ?? '',
        weight: r.weight ?? null,
        tags: [...(r.tags ?? [])],
        description: r.description ?? '',
        properties: this.store.buildPropertiesObject('edge', r.properties ?? {}, r.label),
      };
    } else {
      const r = target.record;
      this.drawerEditChrono = {
        title: r.title,
        // Verbatim. The old split routed anything outside the five built-ins into a free-text box —
        // which is where a space's own declared types landed, and the box could only ever save a 400.
        kind: r.type,
        status: r.status,
        startsAt: chronoFieldOf(r.startsAt),
        endsAt: chronoFieldOf(r.endsAt),
        description: r.description ?? '',
        tags: [...(r.tags ?? [])],
        linkEntities: (r.linkEntities ?? []).join(', '),
        confidence: r.confidence ?? null,
        linkFacts: [...(r.linkFacts ?? [])],
        properties: this.store.buildPropertiesObject('chrono', r.properties ?? {}, r.type),
      };
      this.picker.resolveMemoryTitles(r.linkFacts ?? []);
    }
    this.openedWith = this.draftJson();
  }

  /**
   * The open record was saved in an earlier opening and the answer is here: fill the form from it, and put back what was typed since
   * this opening, field by field, property by property and link by link. A list the save's record says nothing about stays as `open` has it.
   */
  private refill(open: DrawerRecord, answered: DrawerRecord): void {
    const saved = { ...answered, record: keepingLinks(open.record, answered.record) } as DrawerRecord;
    const opened = JSON.parse(this.openedWith) as Record<string, unknown> & { properties: Props };
    const { properties: now, ...fields } = this.draftOf(saved.kind) as Record<string, unknown> & { properties: Props };
    const typed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => !same(value, opened[key])));
    const typedProperties = Object.entries(now).filter(([key, value]) => !same(value, opened.properties[key]));
    const removed = new Set(Object.keys(opened.properties).filter(key => !(key in now)));
    this.fill(saved);
    const form = this.draftOf(saved.kind);
    const kept = Object.entries(form.properties).filter(([key]) => !removed.has(key));
    const tags = mergedLinks(tagsIn(fields), tagsIn(opened), tagsIn(form));
    Object.assign(form, typed, { tags, properties: sameRecord(Object.fromEntries([...kept, ...typedProperties]), now) });
    this.showLinks(saved, linksIn(fields), linksIn(opened));
  }

  close(): void {
    this.drawerRecord.set(null);
    this.drawerFailure.set(null);
    this.dismissWarnings();
  }

  /** The reader closed the warnings notice. */
  dismissWarnings(): void {
    this.drawerWarnings.set([]);
    this.drawerWarningsTruncated.set(false);
  }

  /**
   * One save of a record that has links: the edited lists are sent as the reader's changes to the stored ones (`linksToSave`), and the
   * answer, which names no links, comes back with the lists as this save left them. What the reader wants is fixed by this call; the
   * stored lists are read for each request made with what it returns, because the question about a type change can stand between two.
   */
  private linkSaver(dr: DrawerRecord & { kind: 'fact' | 'chrono' }): <T extends object>(send: (links: LinkLists) => Observable<T>) => Observable<T & LinkLists> {
    const names = LINK_LISTS[dr.kind], { unanswered } = this.historyOf(this.keyOf(dr)), opened = linksOf(dr.record);
    const edited = editedFields<LinkLists>(linksIn(this.draftOf(dr.kind)), opened, unanswered);
    noteUnanswered<LinkLists>(unanswered, edited, opened);
    const space = this.openedIn;
    const read = (): Observable<LinkLists | undefined> =>
      this.brainApi.withLinks<{ _id: string } & LinkLists>(space, dr.kind, [{ _id: dr.record._id }]).pipe(map(([links]) => links));
    const links = linksToSave(names, edited, opened, unanswered, read);
    return send => links.pipe(switchMap(({ sent, held }) => send(sent).pipe(map(answer => ({ ...answer, ...held })))));
  }

  save(): void {
    const dr = this.drawerRecord();
    if (!dr) return;
    this.drawerSaving.set(true);
    this.drawerFailure.set(null);
    const id = dr.record._id;
    const spaceId = this.openedIn;
    if (dr.kind === 'fact') {
      const props = this.store.stripEmptyOptionalProps(this.drawerEditMemory.properties, this.store.memorySchema(this.drawerEditMemory.type));
      const body: Parameters<BrainApi['updateFact']>[2] = {
        fact: this.drawerEditMemory.fact.trim(),
        // Trimmed, and sent even when empty: on an UPDATE an absent field means "leave it alone", so clearing the
        // box has to reach the API as an explicit empty value or the type could be set and never unset.
        type: this.drawerEditMemory.type.trim(),
        tags: this.drawerEditMemory.tags,
        description: this.drawerEditMemory.description.trim(),
        ...(Object.keys(props).length ? { properties: props } : {}),
      };
      const typeChanged = body.type !== (dr.record.type ?? ''), withLinks = this.linkSaver(dr);
      this.persist(saveWithRetype(this.retype, b => withLinks(links => this.brainApi.updateFact(spaceId, id, { ...b, ...links })), body, typeChanged, this.propertyEdit(dr.kind)), dr, body.properties, updated => {
        this.store.facts.update(replacedBy(updated));
        return { kind: 'fact', record: updated };
      });
    } else if (dr.kind === 'entity') {
      const props = this.store.stripEmptyOptionalProps(this.drawerEditEntity.properties, this.store.entitySchema(this.drawerEditEntity.type));
      const { deleteFields } = this.emptied(dr.kind);
      const body: Parameters<BrainApi['updateEntity']>[2] = {
        ...(deleteFields.length ? { deleteFields } : {}),
        name: this.drawerEditEntity.name.trim(),
        type: this.drawerEditEntity.type.trim(),
        tags: this.drawerEditEntity.tags,
        description: this.drawerEditEntity.description.trim(),
        ...(Object.keys(props).length ? { properties: props } : {}),
      };
      this.persist(saveWithRetype(this.retype, b => this.brainApi.updateEntity(spaceId, id, b), body, body.type !== (dr.record.type ?? ''),
        this.propertyEdit(dr.kind)), dr, body.properties, updated => {
        this.store.entities.update(replacedBy(updated));
        return { kind: 'entity', record: updated };
      });
    } else if (dr.kind === 'edge') {
      const props = this.store.stripEmptyOptionalProps(this.drawerEditEdge.properties, this.store.edgeSchema(this.drawerEditEdge.label));
      const { cleared, deleteFields } = this.emptied(dr.kind);
      const body: Parameters<BrainApi['updateEdge']>[2] = {
        label: this.drawerEditEdge.label.trim(),
        ...(this.drawerEditEdge.type.trim() ? { type: this.drawerEditEdge.type.trim() } : {}),
        ...cleared,
        ...(deleteFields.length ? { deleteFields } : {}),
        ...(this.drawerEditEdge.weight != null ? { weight: this.drawerEditEdge.weight } : {}),
        tags: this.drawerEditEdge.tags,
        description: this.drawerEditEdge.description.trim(),
        ...(Object.keys(props).length ? { properties: props } : {}),
      };
      this.persist(saveWithRetype(this.retype, b => this.brainApi.updateEdge(spaceId, id, b), body, body.label !== dr.record.label,
        this.propertyEdit(dr.kind)), dr, body.properties, answer => {
        // The names of the two ends are looked up for a list, not stored: the answer has none, and a save cannot move an end.
        const updated: Edge = { ...answer, fromName: answer.fromName ?? dr.record.fromName, toName: answer.toName ?? dr.record.toName };
        this.store.edges.update(replacedBy(updated));
        return { kind: 'edge', record: updated };
      });
    } else if (dr.kind === 'chrono') {
      const resolvedKind = this.drawerEditChrono.kind as ChronoType;
      const chronoProps = this.store.stripEmptyOptionalProps(this.drawerEditChrono.properties, this.store.chronoSchema(resolvedKind));
      const { cleared, deleteFields } = this.emptied(dr.kind);
      const body: Parameters<BrainApi['updateChrono']>[2] = {
        ...cleared,
        ...(deleteFields.length ? { deleteFields } : {}),
        title: this.drawerEditChrono.title.trim(),
        type: resolvedKind,
        status: this.drawerEditChrono.status as ChronoStatus,
        ...this.datesToSend(dr.record),
        description: this.drawerEditChrono.description.trim(),
        tags: this.drawerEditChrono.tags,
        ...(this.drawerEditChrono.confidence != null ? { confidence: this.drawerEditChrono.confidence } : {}),
        ...(Object.keys(chronoProps).length ? { properties: chronoProps } : {}),
      };
      const typeChanged = body.type !== dr.record.type, withLinks = this.linkSaver(dr);
      this.persist(saveWithRetype(this.retype, b => withLinks(links => this.brainApi.updateChrono(spaceId, id, { ...b, ...links })), body, typeChanged, this.propertyEdit(dr.kind)), dr, body.properties, updated => {
        this.store.chrono.update(replacedBy(updated));
        return { kind: 'chrono', record: updated };
      });
    }
  }

  /**
   * The properties the form knows as stored, with those a save without an answer may have stored. An empty one of that save does not hide the
   * stored value: when the save did not arrive the value still stands, and the person has emptied it.
   */
  private known(): Map<string, Props[string]> {
    return new Map([...this.stored, ...[...this.unanswered].filter(([key, value]) => value !== '' || !this.stored.has(key))]);
  }

  /**
   * What the drawer did to the record's properties: the ones the form knows as stored, or as sent (what was kept is read from the body sent,
   * which leaves an empty optional one out). One that was empty all along and still is was not emptied: it is not named, because somebody may
   * have stored a value there since. An emptied one with a dot in its name keeps its value: a removal is a path, so it would be refused with
   * the whole save, or name something deeper.
   */
  private propertyEdit(kind: DrawerKind): PropertyEdit {
    const form = this.draftOf(kind).properties;
    const emptied = (key: string, value: Props[string]): boolean => (value ?? '') !== '' && !key.includes('.');
    return { stored: [...this.known()].filter(([key, value]) => !Object.hasOwn(form, key) || emptied(key, value)).map(([key]) => key) };
  }

  /**
   * What the person emptied beside the properties: the form held a value when it was opened or last saved, or a save without an answer sent one,
   * and holds none now. The open record cannot be asked, for the reason given at `stored`.
   */
  private emptied(kind: DrawerKind): Removal {
    const before = { ...this.unansweredFields, ...filledIn(kind, JSON.parse(this.openedWith) as object) };
    const now = filledIn(kind, this.draftOf(kind));
    return removalOf(kind, Object.fromEntries(Object.entries(before).filter(([field]) => !(field in now))), {});
  }

  /** The dates that differ from what the form was opened or last saved with. */
  private changedDates(): ChronoDateName[] {
    const opened = JSON.parse(this.openedWith) as ChronoDates;
    return CHRONO_DATES.filter(name => this.drawerEditChrono[name] !== opened[name]);
  }

  /** The dates a save names. One that was set back goes as `stored` has it, with its seconds; an emptied one is a removal (`emptied`). */
  private datesToSend(stored: ChronoDates): ChronoDates {
    const form = this.drawerEditChrono, changed = this.changedDates();
    const named = CHRONO_DATES.filter(name => form[name] && (changed.includes(name) || this.unansweredDates.has(name)));
    return Object.fromEntries(named.map(name => [name, changed.includes(name) ? chronoDateOf(form[name]) : stored[name]]));
  }

  /** Whether the person emptied the start, which a chrono entry cannot be without. One that was shown empty (`chronoFieldOf`) still stands. */
  startIsEmptied(): boolean {
    return this.drawerRecord()?.kind === 'chrono' && !this.drawerEditChrono.startsAt
      && (this.changedDates().includes('startsAt') || this.unansweredDates.has('startsAt'));
  }

  /** The form takes the dates the answer holds, as it takes the tags: a date that was not sent may have been changed by somebody else. */
  private showDates(answer: ChronoDates, asSent: ChronoDates): void {
    if (!answer.startsAt) return; // no whole record
    for (const name of CHRONO_DATES) {
      const stored = chronoFieldOf(answer[name]);
      if (this.drawerEditChrono[name] === asSent[name]) this.drawerEditChrono[name] = stored;
      asSent[name] = stored;
    }
  }

  /** The tags the person took off that a save would leave stored: the server unites the tags of an entity or an edge, and removes all or none. */
  tagsThatStay(): string[] {
    const dr = this.drawerRecord();
    return dr ? removalOf(dr.kind, { tags: tagsIn(JSON.parse(this.openedWith) as object) }, { tags: tagsIn(this.draftOf(dr.kind)) }).impossible : [];
  }

  /**
   * The form takes the tags the answer holds, with what was typed since the save was sent. The server unites the tags of two kinds, so the
   * answer can hold one that the form does not show: added by somebody else, or by a save that got no answer.
   */
  private showTags(kind: DrawerKind, { tags }: { tags?: string[] }, asSent: object): void {
    if (!tags) return;
    const form = this.draftOf(kind);
    Object.assign(form, { tags: mergedLinks(tagsIn(form), tagsIn(asSent), tags) });
    Object.assign(asSent, { tags });
  }

  /** The properties the form knows as stored once `record` answered the save that sent `sent`: an empty field that was not sent is not one. */
  private storedAfter({ properties = {} }: { properties?: Props }, sent: Props): ReadonlyMap<string, Props[string]> {
    const known = new Map([...this.known(), ...Object.entries(sent)]);
    return new Map([...known].filter(([key]) => Object.hasOwn(properties, key) || (Object.hasOwn(sent, key) && isStoredAs(properties, key))));
  }

  /**
   * What a save sent and the answer does not hold went with a change of the type that the person confirmed. It leaves the form (one typed
   * anew since stays) and `asSent`, what the form is compared with, or the next save would write it again.
   */
  private dropRemoved(kind: DrawerKind, { properties }: { properties?: Props }, sent: Props, asSent: { properties: Props }): void {
    const gone = new Set(properties ? Object.keys(sent).filter(key => !isStoredAs(properties, key)) : []);
    if (!gone.size) return;
    const form = this.draftOf(kind), typed = form.properties;
    form.properties = Object.fromEntries(Object.entries(typed).filter(([key, value]) => !gone.has(key) || !same(value, asSent.properties[key])));
    asSent.properties = Object.fromEntries(Object.entries(asSent.properties).filter(([key]) => !gone.has(key)));
  }

  /**
   * One save's outcome, the same for all four kinds: a saved record is split from its `warnings` (which the notice keeps), a
   * refusal is held as it was answered, and a type change the person declined puts the type control back.
   */
  private persist<T extends Fact | Entity | Edge | ChronoEntry>(save: Observable<T>, was: DrawerRecord, sent: Props = {}, onSaved: (record: T) => DrawerRecord): void {
    const key = this.keyOf(was), history = this.historyOf(key), turn = ++history.sent;
    // What this save sends: once it is stored, the draft is clean against it, and an edit typed while it was in flight is not.
    const sentDraft = this.draftJson(), opening = this.opening, sentDates = was.kind === 'chrono' ? this.changedDates() : [];
    const isOpen = (): boolean => { const dr = this.drawerRecord(); return dr !== null && this.keyOf(dr) === key; };
    save.subscribe({
      next: answer => {
        // A later save of this record was answered already: what this one stored is no longer what stands there.
        if (turn < history.answered) return;
        history.answered = turn;
        if (turn === history.sent) history.unanswered.clear();
        const { record, warnings, truncated } = splitWriteWarnings(answer);
        // Links the server did not keep leave the record and, through `showLinks`, the form: the next save would name a deleted entity.
        const gone = takenBack(warnings), { linkEntities } = linksOf(record);
        const saved = onSaved(linkEntities && gone.size ? { ...record, linkEntities: linkEntities.filter(id => !gone.has(id)) } : record);
        // A host's own copy of the record has the links it was opened with, as this drawer has.
        const whole = { ...saved, record: keepingLinks(was.record, saved.record) } as DrawerRecord;
        this.lastSaved.set(whole);
        // The drawer was closed or moved on while this was under way: put here, the answer would take the open record's place and
        // the next save would write that one's fields onto this one.
        const open = this.drawerRecord();
        if (!open || !isOpen()) return;
        if (open === was) {
          this.drawerRecord.set(whole);
          this.stored = this.storedAfter(record, sent);
          const asSent = JSON.parse(sentDraft) as { properties: Props } & ChronoDates;
          this.dropRemoved(whole.kind, record, sent, asSent);
          this.showTags(whole.kind, record, asSent);
          if (whole.kind === 'chrono') this.showDates(whole.record, asSent);
          this.showLinks(whole, linksIn(this.draftOf(whole.kind)), linksIn(asSent));
          this.openedWith = JSON.stringify(withFormLinks(asSent, linksOf(whole.record)));
        } else if (!isNewer(open.record, saved.record)) {
          this.refill(open, saved);
        }
        if (turn === history.sent) {
          this.forgetUnanswered();
          this.drawerSaving.set(false);
        }
        this.drawerWarnings.set(warnings);
        this.drawerWarningsTruncated.set(truncated);
      },
      error: err => {
        const cancelled = isRetypeCancelled(err);
        const lost = !cancelled && faultOrNoAnswer((err as RefusalSource | null)?.status);
        if (lost && isOpen() && this.opening === opening) {
          this.unanswered = new Map([...this.unanswered, ...Object.entries(sent)]);
          this.unansweredFields = { ...this.unansweredFields, ...filledIn(was.kind, JSON.parse(sentDraft) as object) };
          this.unansweredDates = new Set([...this.unansweredDates, ...sentDates]);
        }
        if (!isOpen() || turn !== history.sent) { if (!cancelled) this.failedElsewhere.next({ record: was, error: err }); return; }
        this.drawerSaving.set(false);
        if (!cancelled) { this.drawerFailure.set(err); return; }
        // The record as it is now: an earlier save's answer may have changed its type while the person was asked.
        this.restoreType(this.drawerRecord() ?? was);
      },
    });
  }

  /** Put the links of a stored record into the form, with the changes the reader made to them in the form (`now`) since `before`. */
  private showLinks(saved: DrawerRecord, now: LinkLists, before: LinkLists): void {
    const held = linksOf(saved.record), shown: LinkLists = {};
    for (const name of LINK_LISTS[saved.kind]) if (held[name]) shown[name] = mergedLinks(now[name] ?? [], before[name], held[name]);
    if (saved.kind === 'fact') this.drawerEditMemory = withFormLinks(this.drawerEditMemory, shown);
    else if (saved.kind === 'chrono') this.drawerEditChrono = withFormLinks(this.drawerEditChrono, shown);
    if (shown.linkEntities?.length) this.picker.resolveEntityNames(shown.linkEntities);
    if (shown.linkFacts?.length) this.picker.resolveMemoryTitles(shown.linkFacts);
  }

  /** Declining the removal puts the type control back to the record's own and re-seeds the properties for it: nothing was sent, nothing is lost. */
  private restoreType(open: DrawerRecord): void {
    if (open.kind === 'fact') this.onMemoryTypeChange(open.record.type ?? '');
    else if (open.kind === 'entity') this.onEntityTypeChange(open.record.type ?? '');
    else if (open.kind === 'edge') this.onEdgeLabelChange(open.record.label);
    else this.onChronoKindChange(open.record.type);
  }
}
