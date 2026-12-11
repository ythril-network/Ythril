/**
 * Links into the Brain page, as router commands and query parameters (bundle-431, Q-1058; design 3, 8.6).
 *
 * `typeRecordsLink(spaceId, type)`: the Entities tab of a space, filtered to one type, the link a type's record count carries.
 *
 * ## What it prevents
 *
 * Two spellings of one link: the Data model tab's details panel and the Overview's model panel each wrote the parameters by hand, so a rename
 * of a parameter or a tab reached one of them only. The space id and the type name go in as query parameter values, never into the path, so a
 * name with `/`, `#` or a space is encoded by the router and cannot become another route or a fragment.
 */

/** The router link: the commands and the query parameters, as `[routerLink]` and `[queryParams]` take them. */
export interface BrainLink { commands: unknown[]; queryParams: Record<string, string> }

/** The Entities tab of `spaceId`, filtered to `type`. */
export function typeRecordsLink(spaceId: string, type: string): BrainLink {
  return { commands: ['/brain'], queryParams: { space: spaceId, tab: 'entities', type } };
}
