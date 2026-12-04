/**
 * Who may read the address a token was last used from (Q-125).
 *
 * ## What it prevents
 *
 * `lastUsedIp` says where a person or a job sits. A space administrator may LIST other tokens (seeing a row is not managing it: the
 * instance administrator's own token is in that list), so the list carried every administrator's address to a caller whose job is one
 * space. The address is the instance administrator's to read; every other caller reads its own token's and `null` for the rest.
 *
 * MCP `list_tokens` is instance-administrator only (`admin: true` on the tool), so it needs no cut; the REST list and the edit's answer,
 * the two places a row reaches a caller who is not one, pass each row through here, so a new door that returns a token row asks the same
 * question in the same place.
 */
import { isInstanceAdmin } from './instance-admin.js';

/** `row` as `caller` may read it: its address kept for an instance administrator and for the caller's own token, `null` for any other. */
export function withLastUseAddressFor<T extends { id: string }>(caller: Parameters<typeof isInstanceAdmin>[0] & { id?: string } | undefined, row: T): T {
  if (caller && (isInstanceAdmin(caller) || caller.id === row.id)) return row;
  return { ...row, lastUsedIp: null };
}
