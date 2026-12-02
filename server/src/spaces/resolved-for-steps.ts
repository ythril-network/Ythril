/**
 * A meta as a conversion step and the run read it: library `$ref`s inlined, as the fingerprint takes them (Q-1002; lens sweep B, S-B1).
 *
 * ## What it prevents
 *
 * Three places each wrote "inline the references, cast to the step's meta" (the planner's convert run, the change follower, a passed round's start): a fourth
 * that forgot to inline would judge a `$ref` type as declaring no property and stamp nothing. One leaf, importing nothing of the run or the writers, so
 * the follower and the round's start (both in the run's import cycle) reach it without joining another.
 */
import type { ConversionMeta } from '@ythril-network/schema/internal';
import type { SpaceMeta } from '../config/types.js';
import { inlineResolvableRefs } from './schema-validation.js';

/** `meta` with its library `$ref`s inlined, as a step reads it (an absent meta reads as one with no type). */
export const resolvedForSteps = (meta: Partial<SpaceMeta> | undefined): ConversionMeta => inlineResolvableRefs(meta ?? {}) as ConversionMeta;
