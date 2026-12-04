/**
 * Which space ids this instance carries, and which of them a token's rights name (Q-121).
 *
 * ## What it prevents
 *
 * A token that names a space id nothing carries is a grant for whoever creates a space under that id later, with nobody granting it. Two
 * doors guard that and must agree on what "carries" means: the mint and edit routes refuse an id outside the set, and the boot step
 * that strips dangling ids keeps every id inside it. Asked from two places, the set drifts: a boot step that knew only `config.spaces`
 * stripped a token's right to a network space the instance had joined and to the built-in `general` on a damaged config, and the
 * operator's edit was undone at the next start.
 *
 * ## The set
 *
 * - every configured space;
 * - the built-in `general`, which `ensureGeneralSpace` creates on every start and which a damaged config may not list yet;
 * - every id in each network's `spaces`, and the local side of its `spaceMap` (a join creates the space before it is listed).
 */
import type { Config, TokenRecord } from './types.js';

/** The built-in space `ensureGeneralSpace` (spaces/lifecycle.ts) creates on every start. */
const BUILT_IN_SPACE_ID = 'general';

/** Every space id this instance carries. */
export function carriedSpaceIds(config: Partial<Pick<Config, 'spaces' | 'networks'>>): Set<string> {
  const ids = new Set<string>([BUILT_IN_SPACE_ID]);
  for (const s of config.spaces ?? []) ids.add(s.id);
  for (const net of config.networks ?? []) {
    for (const id of net.spaces ?? []) ids.add(id);
    for (const local of Object.values(net.spaceMap ?? {})) ids.add(local);
  }
  return ids;
}

/** Every space id a token's rights name: its rows (`perSpace`) and its space-admin grant (`spaceAdmin.spaces`). */
export function spaceIdsNamedBy(token: Pick<TokenRecord, 'rights'>): Set<string> {
  const ids = new Set<string>(Object.keys(token.rights?.perSpace ?? {}));
  for (const id of token.rights?.spaceAdmin?.spaces ?? []) ids.add(id);
  return ids;
}

/** The ids `rights` names that this instance does not carry, in the order they are named. */
export function uncarriedSpaceIdsNamedBy(rights: TokenRecord['rights'], config: Partial<Pick<Config, 'spaces' | 'networks'>>): string[] {
  const carried = carriedSpaceIds(config);
  return [...spaceIdsNamedBy({ rights })].filter(id => !carried.has(id));
}
