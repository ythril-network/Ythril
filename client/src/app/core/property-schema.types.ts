/**
 * One property of a type schema as the client reads and writes it: the server's `PropertySchema` (`@ythril-network/schema`), mirrored by
 * hand because the client does not load the schema package. Moved out of `api.types.ts` (Q-991), which re-exports it, so a field added here
 * does not grow that frozen file.
 */
export interface PropertySchema {
  /** What this property MEANS, in the operator's own words. Free text, never parsed (`F-24`). */
  description?: string;
  type?: 'string' | 'number' | 'boolean' | 'date';
  enum?: (string | number | boolean)[];
  minimum?: number;
  maximum?: number;
  pattern?: string;
  mergeFn?: 'avg' | 'min' | 'max' | 'sum' | 'and' | 'or' | 'xor';
  required?: boolean;
  default?: string | number | boolean;
  /** Text in several languages (`label@de` beside `label`) or a quantity in a usual UCUM unit (`weight@unit`), Q-991. */
  carries?: { kind: 'languages' } | { kind: 'quantity'; unit: string };
}
