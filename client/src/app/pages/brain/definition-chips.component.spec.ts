/**
 * The type chip of a record list says what the list reads (final check SB4, Q-771).
 *
 * Asking for a type answers the records of its subtypes and equivalents too, so a list filtered by "Animal" shows cats. A chip that read
 * "Type: Animal" beside a list of cats said less than the list showed: it reads "Type: Animal (and its subtypes)" when the reading is
 * wider, and "Type: Animal" when it is not. A type is read wider when a type of its kind names it in `subTypeOf` or `equivalentTo`, or it
 * names an equivalent (`typeReadsWider`, over the schema the Brain page already holds).
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { typeReadsWider } from '../../core/type-relations';
import { DefinitionChipsComponent } from './definition-chips.component';
import type { DefinitionLanding } from './definition-landing';

const I18N = join(process.cwd(), 'public', 'assets', 'i18n');
const dict = (lang: string): Record<string, string> => JSON.parse(readFileSync(join(I18N, `${lang}.json`), 'utf8')) as Record<string, string>;
const EN = dict('en');

const landing = { active: () => false, refused: () => false, chip: () => ({ key: '', params: {} }) } as unknown as DefinitionLanding;

function chipText(inputs: { kind: 'entity' | 'edge'; type: string; wider?: boolean }): string {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [DefinitionChipsComponent, getTranslocoModule({ translation: { en: EN } })] });
  const f = TestBed.createComponent(DefinitionChipsComponent);
  f.componentRef.setInput('landing', landing);
  f.componentRef.setInput('spaceId', 'work');
  f.componentRef.setInput('kind', inputs.kind);
  f.componentRef.setInput('type', inputs.type);
  f.componentRef.setInput('pinned', true);
  if (inputs.wider !== undefined) f.componentRef.setInput('wider', inputs.wider);
  f.detectChanges();
  return ((f.nativeElement as HTMLElement).querySelector('.chip')?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('the type chip reads wider when the list does', () => {
  it('"Type: X (and its subtypes)" when the type is read with its subtypes and equivalents', () => {
    expect(chipText({ kind: 'entity', type: 'Animal', wider: true })).toBe('Type: Animal (and its subtypes)');
  });

  it('"Type: X" when the reading is not wider, and when the page said nothing', () => {
    expect(chipText({ kind: 'entity', type: 'Animal', wider: false })).toBe('Type: Animal');
    expect(chipText({ kind: 'entity', type: 'Animal' })).toBe('Type: Animal');
  });

  it('an edge list\'s chip is a relation label, never widened', () => {
    expect(chipText({ kind: 'edge', type: 'knows', wider: true })).toBe(EN['brain.filter.relationChip']!.replace('{{name}}', 'knows'));
  });

  it.each(['de', 'pl'])('%s words the wider chip with the name, and not as the English copied across', (lang) => {
    const words = dict(lang)['brain.filter.typeChipWider'];
    expect(words, lang).toBeTruthy();
    expect(words).toContain('{{name}}');
    expect(words).not.toBe(EN['brain.filter.typeChipWider']);
  });
});

describe('typeReadsWider: from the schema the page holds', () => {
  const schemas = {
    entity: {
      Animal: {}, Cat: { subTypeOf: ['Animal'] }, Kitten: { subTypeOf: ['Cat'] }, Plant: {}, Flora: { equivalentTo: ['Plant'] }, Rock: { disjointWith: ['Animal'] },
      Person: { equivalentTo: ['Human'] }, Human: {},
    },
    fact: { Note: { subTypeOf: ['Animal'] }, Animal: {} },
  };

  it('is true for a type a subtype or an equivalent names, and for a type that names an equivalent', () => {
    expect(typeReadsWider(schemas, 'entity', 'Animal')).toBe(true);
    expect(typeReadsWider(schemas, 'entity', 'Cat')).toBe(true);
    expect(typeReadsWider(schemas, 'entity', 'Plant')).toBe(true);
    expect(typeReadsWider(schemas, 'entity', 'Flora')).toBe(true);
    expect(typeReadsWider(schemas, 'entity', 'Person')).toBe(true);
  });

  it('is false for a leaf, for a type only disjoint with another, for an undeclared type, and for another kind\'s same name', () => {
    expect(typeReadsWider(schemas, 'entity', 'Kitten')).toBe(false);
    expect(typeReadsWider(schemas, 'entity', 'Rock')).toBe(false);
    expect(typeReadsWider(schemas, 'entity', 'Ghost')).toBe(false);
    expect(typeReadsWider(schemas, 'chrono', 'Animal')).toBe(false);
    expect(typeReadsWider(schemas, 'fact', 'Animal')).toBe(true);
    expect(typeReadsWider(schemas, 'fact', 'Note')).toBe(false);
  });

  it('never throws on a schema that is missing or malformed, and reads no inherited property', () => {
    for (const bad of [undefined, null, 'x', 7, [], { entity: null }, { entity: { A: null, B: 'x', C: { subTypeOf: 'A' } } }]) expect(typeReadsWider(bad, 'entity', 'A')).toBe(false);
    expect(typeReadsWider({ entity: { toString: { subTypeOf: ['A'] } } }, 'entity', 'toString')).toBe(false);
    expect(typeReadsWider({}, 'entity', 'constructor')).toBe(false);
  });

  it('is false for an empty type name', () => {
    expect(typeReadsWider(schemas, 'entity', '')).toBe(false);
  });
});
