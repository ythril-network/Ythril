import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Provider } from '@angular/core';
import { UCUM_TABLE_TEXT } from '../core/companion-rules.service';

/** The UCUM table the image ships, read from the repository (the specs run from `client/`, so the path is from the project root). */
export const UCUM_XML_PATH = resolve(process.cwd(), '../schema/ucum/ucum-essence.xml');

/** The table text as the browser would fetch it, read once per call from the file the build copies into `assets/ucum`. */
export function ucumTableText(): string {
  return readFileSync(UCUM_XML_PATH, 'utf8');
}

/** One provider for a spec that needs units: the table is read from the repository instead of fetched, so no request is left to flush. */
export function provideUcumTableFromDisk(): Provider {
  return { provide: UCUM_TABLE_TEXT, useValue: () => Promise.resolve(ucumTableText()) };
}
