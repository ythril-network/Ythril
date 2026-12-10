/**
 * Q-778 (A10): an edge label's `subLabelOf` and `equivalentLabel` are carried by the settings draft as the type hierarchy's three lists are.
 *
 * ## What it prevents
 *
 * - A label hierarchy that vanishes on the next save: the serialiser rebuilds a type from scratch, so a field the state does not hold is
 *   deleted by a save of any type (the Q-765 and Q-770 lesson). Both fields survive an edit and a save, and a type with none gains none.
 * - A dangling parent label: renaming or removing an edge label that another label names would make the next Save refuse
 *   (`sub-label-missing`) with nothing the user could do about it, as for a type named by `subTypeOf` (Q-770). A rename follows the name into
 *   every `subLabelOf` and `equivalentLabel` that names it; a removal drops it and says so (`relationsDropped`).
 * - A rename or removal of an ENTITY type reaching into edge labels' lists: a label and an entity type of one name are different things.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { of } from 'rxjs';
import { SpacesApi } from '../../core/spaces-api.service';
import type { Space } from '../../core/api.types';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { SpaceSettingsState, emptyTypeSchemaState, typeSchemaFromState, typeStateFromSchema } from './space-settings-state.service';

function make() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [getTranslocoModule()],
    providers: [SpaceSettingsState, { provide: SpacesApi, useValue: { getSpaceStats: () => of({ spaceId: 'work', facts: 0, entities: 0, edges: 0, chrono: 0, files: 0 }) } }],
  });
  return TestBed.inject(SpaceSettingsState);
}

type Lists = { subLabelOf?: string[]; equivalentLabel?: string[] };
const lists = (s: SpaceSettingsState, label: string): Lists => {
  const st = s.typeState('edge', label) as unknown as Lists;
  return { subLabelOf: st.subLabelOf, equivalentLabel: st.equivalentLabel };
};
const sent = (s: SpaceSettingsState, label: string): Lists => s.buildMeta().typeSchemas!.edge![label] as unknown as Lists;

describe('Q-778 A10: a label\'s subLabelOf and equivalentLabel survive being opened and saved', () => {
  const declared = {
    id: 'work', label: 'Work',
    meta: { typeSchemas: { edge: {
      relatedTo: {}, knows: {},
      owns: { subLabelOf: ['relatedTo'], equivalentLabel: ['holds'], description: 'who owns what' },
      holds: {},
      plain: {},
    } } },
  } as unknown as Space;

  it('loads both and writes them back after another field of the label is edited; a label with none gains none', () => {
    const s = make();
    s.openSettings(declared);
    expect(lists(s, 'owns')).toEqual({ subLabelOf: ['relatedTo'], equivalentLabel: ['holds'] });
    s.typeState('edge', 'owns').description = 'who owns what, edited';
    expect(sent(s, 'owns')).toEqual({ subLabelOf: ['relatedTo'], equivalentLabel: ['holds'], description: 'who owns what, edited' });
    for (const label of ['relatedTo', 'knows', 'holds', 'plain']) {
      expect(sent(s, label), label).not.toHaveProperty('subLabelOf');
      expect(sent(s, label), label).not.toHaveProperty('equivalentLabel');
    }
  });

  it('the wire reader copies the lists by value, and an emptied list is not sent', () => {
    const wire = { subLabelOf: ['relatedTo'], equivalentLabel: ['holds'] };
    const st = typeStateFromSchema(wire) as unknown as Lists;
    expect(st.subLabelOf, 'the reader did not read subLabelOf').toEqual(['relatedTo']);
    st.subLabelOf!.push('knows');
    expect(wire.subLabelOf, 'editing the state wrote into the wire object').toEqual(['relatedTo']);
    expect(typeSchemaFromState('edge', typeStateFromSchema(wire))).toEqual(wire);
    const emptied = emptyTypeSchemaState({ subLabelOf: [], equivalentLabel: [] } as never);
    expect(typeSchemaFromState('edge', emptied)).not.toHaveProperty('subLabelOf');
    expect(typeSchemaFromState('edge', emptied)).not.toHaveProperty('equivalentLabel');
  });

  it('only an edge label holds them: another kind sends neither, as the API refuses them there', () => {
    const wire = { subLabelOf: ['relatedTo'], equivalentLabel: ['holds'] };
    for (const kt of ['entity', 'fact', 'chrono'] as const) {
      const out = typeSchemaFromState(kt, typeStateFromSchema(wire));
      expect(out, kt).not.toHaveProperty('subLabelOf');
      expect(out, kt).not.toHaveProperty('equivalentLabel');
    }
  });
});

describe('Q-778 A10: renaming or removing a parent label is followed into every label that names it', () => {
  /** relatedTo is named in both fields by two labels; holds names owns; a record entity type is also called relatedTo. */
  const labels = () => {
    const s = make();
    s.openSettings({ id: 'work', label: 'Work' } as Space);
    s.schTypeSchemas = {
      entity: { relatedTo: emptyTypeSchemaState(), Person: emptyTypeSchemaState() },
      edge: {
        relatedTo: emptyTypeSchemaState(),
        knows: emptyTypeSchemaState(),
        owns: emptyTypeSchemaState({ subLabelOf: ['relatedTo', 'knows'] } as never),
        acquaintedWith: emptyTypeSchemaState({ equivalentLabel: ['relatedTo', 'knows'] } as never),
        holds: emptyTypeSchemaState({ subLabelOf: ['owns'], equivalentLabel: ['relatedTo'] } as never),
      },
    };
    return s;
  };

  it('a rename swaps the name in subLabelOf and equivalentLabel of every edge label, and in no other label', () => {
    const s = labels();
    expect(s.renameType('edge', 'relatedTo', 'linkedTo')).toBe(null);
    expect(lists(s, 'owns')).toEqual({ subLabelOf: ['linkedTo', 'knows'], equivalentLabel: undefined });
    expect(lists(s, 'acquaintedWith')).toEqual({ subLabelOf: undefined, equivalentLabel: ['linkedTo', 'knows'] });
    expect(lists(s, 'holds')).toEqual({ subLabelOf: ['owns'], equivalentLabel: ['linkedTo'] });
    expect(lists(s, 'knows'), 'a label that names nobody gains no list').toEqual({ subLabelOf: undefined, equivalentLabel: undefined });
    expect(sent(s, 'owns')).toEqual({ subLabelOf: ['linkedTo', 'knows'] });
    expect(sent(s, 'holds')).toEqual({ subLabelOf: ['owns'], equivalentLabel: ['linkedTo'] });
  });

  it('a rename of an entity type of the same name leaves every label list alone, and a rename of a label leaves the entity type', () => {
    const s = labels();
    expect(s.renameType('entity', 'relatedTo', 'Related')).toBe(null);
    expect(lists(s, 'owns')).toEqual({ subLabelOf: ['relatedTo', 'knows'], equivalentLabel: undefined });
    expect(lists(s, 'holds')).toEqual({ subLabelOf: ['owns'], equivalentLabel: ['relatedTo'] });
    const t = labels();
    expect(t.renameType('edge', 'owns', 'possesses')).toBe(null);
    expect(lists(t, 'holds')).toEqual({ subLabelOf: ['possesses'], equivalentLabel: ['relatedTo'] });
    expect(Object.keys(t.schTypeSchemas['entity']!)).toEqual(['relatedTo', 'Person']);
  });

  it('a remove drops the name from both fields, an emptied list is not sent, and the draft names every label it was dropped from', () => {
    const s = labels();
    s.removeType('edge', 'relatedTo');
    expect(lists(s, 'owns')).toEqual({ subLabelOf: ['knows'], equivalentLabel: undefined });
    expect(lists(s, 'acquaintedWith')).toEqual({ subLabelOf: undefined, equivalentLabel: ['knows'] });
    expect(lists(s, 'holds'), 'an emptied equivalentLabel is deleted, not left empty').toEqual({ subLabelOf: ['owns'], equivalentLabel: undefined });
    expect(sent(s, 'holds')).toEqual({ subLabelOf: ['owns'] });
    expect(s.relationsDropped()).toEqual({ kind: 'edge', type: 'relatedTo', from: ['owns', 'acquaintedWith', 'holds'] });
  });

  it('a remove nothing names says nothing; removing an entity type of that name drops no label list and says nothing', () => {
    const s = labels();
    s.removeType('edge', 'holds');
    expect(s.relationsDropped(), 'holds is named by nobody').toBeNull();
    const t = labels();
    t.removeType('entity', 'relatedTo');
    expect(t.relationsDropped()).toBeNull();
    expect(lists(t, 'owns')).toEqual({ subLabelOf: ['relatedTo', 'knows'], equivalentLabel: undefined });
  });
});
