import type { PropertySchema } from '../core/api.types';

/**
 * The records of the green-lit mockup (layout A): a Product type marking `label` (text in several languages) and `weight` (a quantity in
 * kg), with an ordinary `colour`, and three records of it: typical, empty and overfull.
 */
export const PRODUCT: Record<string, PropertySchema> = {
  label: { type: 'string', carries: { kind: 'languages' } },
  weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
  colour: { type: 'string' },
};

/** The mockup's chair, in grams: a weight in another unit than the type's usual kg. */
export const CHAIR_GRAMS = 300;

export const TYPICAL: Record<string, string | number | boolean> = {
  label: 'Chair', 'label@de': 'Stuhl', 'label@fr': 'Chaise', weight: CHAIR_GRAMS, 'weight@unit': 'g', colour: 'red',
};

export const EMPTY: Record<string, string | number | boolean> = { label: '', weight: '', colour: '' };

/** Nine language companions (one stored in a non-canonical spelling, one right to left, one no tag), a unit of another kind, an unmarked `note@de`. */
export const OVERFULL: Record<string, string | number | boolean> = {
  label: 'Chair',
  'label@de': 'Stuhl', 'label@fr': 'Chaise', 'label@it': 'Sedia', 'label@es': 'Silla', 'label@sr-latn': 'Stolica',
  'label@zh-Hant': '椅子', 'label@ja': '椅子', 'label@ar--rtl': 'كرسي', 'label@english': 'Chair',
  weight: CHAIR_GRAMS, 'weight@unit': 'm',
  colour: 'red',
  'note@de': 'x',
};
