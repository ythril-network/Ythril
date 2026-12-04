/**
 * What a person reads as a Schema Library entry's name (Q-950).
 *
 * The product ships 25 entries of the `conversation` group under stored names such as `conversation.event`, which read like translation
 * keys beside the entries a user made. A shipped entry is shown under its translated name; a user's entry keeps the name the user gave it.
 * The words are the shipped dictionaries' own (en and de), so a missing or renamed key fails here and not on the page.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { TranslocoService } from '@jsverse/transloco';
import { getTranslocoModule } from '../testing/transloco-testing';
import { dictionary, LOCALES } from '../testing/i18n-dictionary';
import { libraryEntryDisplayName } from './library-entry-display-name';

/** The translation service in `locale`, holding the shipped dictionaries. */
function translatorIn(locale: string): TranslocoService {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [getTranslocoModule({
      langs: Object.fromEntries(LOCALES.map(l => [l, dictionary(l)])),
      translocoConfig: { availableLangs: [...LOCALES], defaultLang: locale },
    })],
  });
  return TestBed.inject(TranslocoService);
}

const SHIPPED = new Set(['conversation.event', 'conversation.has_condition', 'conversation.future-kind_of_thing']);
const SHIPPED_WITH_PERSON = new Set(['conversation.person']);

describe('libraryEntryDisplayName', () => {
  it('a shipped entry reads its translated name in en and in de', () => {
    const event = { name: 'conversation.event', schemaGroup: 'conversation', typeName: 'event' };
    expect(libraryEntryDisplayName(event, SHIPPED, translatorIn('en'))).toBe('Event');
    expect(libraryEntryDisplayName(event, SHIPPED, translatorIn('de'))).toBe('Ereignis');
  });

  it('a shipped entry with no key reads the part of its stored name after the group, with `_` and `-` as spaces, never the dotted stored name', () => {
    const t = translatorIn('en');
    const future = { name: 'conversation.future-kind_of_thing', schemaGroup: 'conversation', typeName: 'edited' };
    expect(libraryEntryDisplayName(future, SHIPPED, t)).toBe('future kind of thing');
  });

  it('a shipped entry whose type name or group an admin edited keeps the label of its stored name', () => {
    const edited = { name: 'conversation.person', schemaGroup: 'renamed-group', typeName: 'event' };
    expect(libraryEntryDisplayName(edited, SHIPPED_WITH_PERSON, translatorIn('en'))).toBe('Person');
    expect(libraryEntryDisplayName(edited, SHIPPED_WITH_PERSON, translatorIn('de'))).toBe('Mensch');
  });

  it('a user entry keeps its stored name, even in a group and under a type name a shipped entry has', () => {
    const t = translatorIn('en');
    expect(libraryEntryDisplayName({ name: 'mine.thing' }, SHIPPED, t)).toBe('mine.thing');
    expect(libraryEntryDisplayName({ name: 'my-event' }, SHIPPED, t)).toBe('my-event');
  });
});
