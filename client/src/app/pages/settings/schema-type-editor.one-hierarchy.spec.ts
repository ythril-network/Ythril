/**
 * The type editor calculates what types inherit from each other once for each state of the draft (Q-1256).
 *
 * ## What it prevents
 *
 * A pane asks three questions about a type: what contradicts at it, what it inherits, and what a label is also read as. Each was answered by a
 * calculation of its own over all types of the space, and each edit asked all of them again: a schema of the size of a published ontology made
 * every click wait three times as long as it has to.
 *
 * ## What holds
 *
 * - The first view, and each edit, calculate a kind at most once, whatever the pane shows of it (`hierarchyBuildCount`, the schema package's own count).
 * - An edit is judged by the draft as it now is, never by what was calculated before it. The draft is edited in place, so its object tells nothing.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import * as schemaPackage from '@ythril-network/schema/internal';
import { dictionary } from '../../testing/i18n-dictionary';
import { getTranslocoModule } from '../../testing/transloco-testing';
import type { KnowledgeType } from '../../core/api.types';
import { CompanionRulesService } from '../../core/companion-rules.service';
import { SchemaTypeEditorComponent } from './schema-type-editor.component';
import { emptyTypeSchemaState, type TypeSchemaState } from './space-settings-state.service';

type DraftMap = Partial<Record<KnowledgeType, Record<string, TypeSchemaState>>>;
type Kind = 'entity' | 'edge';

/** How often each kind was calculated since `act` began. */
async function calculated(act: () => void | Promise<void>): Promise<Record<Kind, number>> {
  const count = (schemaPackage as unknown as { hierarchyBuildCount?: (kind: Kind) => number }).hierarchyBuildCount;
  expect(typeof count, 'the package does not count its calculations').toBe('function');
  const was = { entity: count!('entity'), edge: count!('edge') };
  await act();
  return { entity: count!('entity') - was.entity, edge: count!('edge') - was.edge };
}

/** The kind that `what` changed was calculated once, and no other kind more than once. */
function expectOnce(counts: Record<Kind, number>, changed: Kind, what: string): void {
  expect(counts[changed], `${what}: the ${changed} kind`).toBe(1);
  for (const kind of ['entity', 'edge'] as const) expect(counts[kind], `${what}: the ${kind} kind`).toBeLessThanOrEqual(1);
}

/** The editor of one type, its tables loaded before it is shown, so that the first view is the first question. */
async function mount(kt: Kind, name: string, map: DraftMap) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [SchemaTypeEditorComponent, getTranslocoModule({ translation: { en: dictionary('en') } })] });
  await TestBed.inject(CompanionRulesService).loadClosure();
  const f = TestBed.createComponent(SchemaTypeEditorComponent);
  document.body.appendChild(f.nativeElement);
  const inputs = { knowledgeType: kt, draft: map[kt]![name], typeName: name, entityTypeNames: Object.keys(map.entity ?? {}), typeMap: map, rdfOn: true };
  for (const [input, value] of Object.entries(inputs)) f.componentRef.setInput(input, value);
  const el = f.nativeElement as HTMLElement;
  return {
    show: () => f.detectChanges(),
    q: (sel: string) => el.querySelector(sel),
    pick: (sel: string, value: string) => {
      const picker = el.querySelector<HTMLSelectElement>(sel);
      expect(picker, sel).not.toBeNull();
      picker!.value = value;
      picker!.dispatchEvent(new Event('change'));
      f.detectChanges();
    },
    press: (sel: string) => {
      const button = el.querySelector<HTMLButtonElement>(sel);
      expect(button, sel).not.toBeNull();
      button!.click();
      f.detectChanges();
    },
  };
}

afterEach(() => { document.body.innerHTML = ''; });

describe('the type editor calculates a hierarchy once for each state of the draft', () => {
  it('an entity type: its contradictions and what it inherits come from one calculation, at the first view and after each edit', async () => {
    const map: DraftMap = { entity: {
      Animal: emptyTypeSchemaState({ propertySchemas: [{ key: 'legs', s: { type: 'number' }, _enumInput: '' }] }),
      Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'] }),
      Kitten: emptyTypeSchemaState({ subTypeOf: ['Cat'] }),
    } };
    const m = await mount('entity', 'Cat', map);
    expectOnce(await calculated(m.show), 'entity', 'the first view');
    expect(m.q('[data-testid="inherited"]')?.textContent, 'the pane shows nothing inherited: the count tells nothing').toContain('legs');
    expect(m.q('.sch-msg[data-reason="cycle"]')).toBeNull();

    expectOnce(await calculated(() => m.pick('[data-testid="add-subTypeOf"]', 'Kitten')), 'entity', 'a parent more');
    expect(m.q('[data-field="subTypeOf"] .sch-msg[data-reason="cycle"]'), 'the edit is judged by the types as they were before it').not.toBeNull();

    // The draft is again what the first view showed, and what was calculated for that is still held.
    const back = await calculated(() => m.press('[data-field="subTypeOf"] .chip[data-name="Kitten"] .chip-rm'));
    expect(back.entity, 'the parent taken back: the entity kind').toBeLessThanOrEqual(1);
    expect(m.q('.sch-msg[data-reason="cycle"]'), 'a contradiction that is gone still shows').toBeNull();
    expect(m.q('[data-testid="inherited"]')?.textContent).toContain('legs');
  });

  it('an edge label: its contradictions and what it is also read as come from one calculation of the labels and one of the end types', async () => {
    const map: DraftMap = {
      entity: { Person: emptyTypeSchemaState(), Child: emptyTypeSchemaState({ subTypeOf: ['Person'] }) },
      edge: {
        knows: emptyTypeSchemaState({ endpoints: { from: ['Person'], to: ['Person'] } }),
        likes: emptyTypeSchemaState({ subLabelOf: ['knows'], endpoints: { from: ['Child'], to: ['Child'] } }),
        adores: emptyTypeSchemaState({ subLabelOf: ['likes'], endpoints: { from: ['Child'], to: ['Child'] } }),
      },
    };
    const m = await mount('edge', 'likes', map);
    expectOnce(await calculated(m.show), 'edge', 'the first view');
    expect(m.q('[data-testid="label-also-read-as"]')?.textContent, 'the pane names no other label: the count tells nothing').toContain('adores');
    expect(m.q('.sch-msg.err')).toBeNull();

    expectOnce(await calculated(() => m.pick('[data-testid="add-subLabelOf"]', 'adores')), 'edge', 'a parent more');
    expect(m.q('[data-field="subLabelOf"] .sch-msg[data-reason="sub-label-cycle"]'), 'the edit is judged by the labels as they were before it').not.toBeNull();
  });
});
