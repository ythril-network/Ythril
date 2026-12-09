#!/usr/bin/env node
/**
 * check-i-docs-userguide-half-present: a parameter both APIs take is also named in the user-guide section of its capability.
 *
 * Rule (the flow node's stated assertion): derive the parameters from both API schemas; grep the user-guide section that documents the capability.
 *
 *   - "Both APIs": a capability the capability map (`testing/standalone/_capability-map.mjs`, the pairing the parity gates use) gives to an MCP tool
 *     AND a REST route. Its parameters are the keys the tool's input schema declares that the route's reader also names (`space`, the transport key,
 *     is never one). A capability whose route cannot be read is counted in the verdict, never taken for one that takes nothing in common.
 *   - Only a parameter the client sends can have a control the operator's page describes: one whose name the client's own source (`client/src`,
 *     specs left out) never writes is an API-level option, counted in the verdict as not decided here.
 *   - "The operator page for its surface", narrowed to the section that documents it: `check-i-docs-userguide-half-present.sections.json` beside
 *     this file gives each capability section of that map (`Brain — facts`) the user-guide sections that document it, each as a page and its whole
 *     heading line (`docs/userguide/02-brain.md`, `### Facts`). A section runs from that heading to the next heading of the same or a higher level,
 *     subsections included, a `#` line inside a fenced block not counted (`markdownSectionWithSubsections`). A row whose heading is the page's
 *     level-1 heading keeps the whole page, which only a page about one capability earns; the verdict counts such rows. An empty list says the
 *     guide has no operator section for the capability, so every parameter of it the client sends is reported. A capability section without a
 *     row, a row no capability names, a row naming a file that is no user-guide page, a heading the page does not have, or one it has more
 *     than once, is a finding, so the map cannot drift from the guide unseen.
 *   - In the section: the parameter stands there as a word of its own (case counted), or in words: `votingDeadlineHours` is named by
 *     "voting deadline hours" or "voting deadline", since the guide says what a control is called, not what the wire calls it.
 *   - Exceptions live only in `check-i-docs-userguide-half-present.allow.json` beside this file: `{ key, reason, reviewBy }`, where `key` is the
 *     parameter's name (an operator never types it, so the guide never names it). An entry without a reason, or past its reviewBy date, fails the
 *     probe; the verdict says how many it used.
 *
 * The failure that bought it (Q-875): the check was named by the audit passes and answered "cannot answer" from a placeholder, so an option
 * added to both doors reached the integration guide and the operator was never told it exists. The section rule (Q-1064): splitting the settings
 * and brain user guides (F-47) showed four parameters, and the bulk_resolve_conflicts ids, counted as documented only because their word stood in
 * an unrelated section of the same big page, where no reader of that surface would find it.
 *
 *     node tools/flow-checks/check-i-docs-userguide-half-present.mjs      (needs `npm run build:server`)
 */
import { holds, violated, CannotAnswer, answer, isMain } from './_verdict.mjs';
import { CAPABILITIES } from '../../testing/standalone/_capability-map.mjs';
import { readTrackedSources } from '../../testing/standalone/_sources.mjs';
import { stripComments } from '../../testing/standalone/_strip-comments.mjs';
import { markdownSectionWithSubsections, markdownHeadings } from '../../testing/standalone/_structural-window.mjs';
import { userguideParts, printsName, restSurface, toolSurface, allowProblem, readAllowFile, readJsonBesideProbe, exceptionTail } from './_docs-surface.mjs';

const CHECK = 'check-i-docs-userguide-half-present';

/** Keys that are transport on one door and a path segment on the other, so never a parameter of the capability (`a-tool-and-its-route-take-the-same-parameters`). */
const TRANSPORT = new Set(['space']);

/** Every identifier the client's own source writes: a parameter in this set is one the operator's pages can show a control for. */
export function clientWords(sources) {
  const words = new Set();
  for (const { text } of sources) for (const m of stripComments(text).matchAll(/[A-Za-z_$][\w$]*/g)) words.add(m[0]);
  return words;
}

/**
 * How the guide says a parameter in words: `votingDeadlineHours` is "voting deadline hours" and "voting deadline" (the unit word may be left off),
 * `syncSchedule` is "sync schedule". A one-word name has no spoken form but itself. Built from the name, never from a list.
 */
export function spokenForms(name) {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/\s+/);
  if (words.length < 2) return [];
  return [words.join(' '), ...(words.length > 2 ? [words.slice(0, -1).join(' ')] : [])];
}

/** Whether the page names the parameter: its own name as a word, or a spoken form of it (hyphen or space between the words, case ignored). */
export function pageNames(text, name) {
  if (printsName(text, name)) return true;
  const flat = text.toLowerCase().replace(/[-_*`]+/g, ' ').replace(/\s+/g, ' ');
  return spokenForms(name).some(f => flat.includes(f));
}

/** The section map beside this file: capability section -> `[{ file, heading }]`. */
export const readSectionMap = (metaUrl = import.meta.url) => readJsonBesideProbe(metaUrl, CHECK, '.sections.json');

/**
 * The text of the user-guide sections `rows` name, and why any row names none: `{ text, missing: [why] }`. A row names a page by its tracked
 * path and a section by its whole heading line; a heading the page has twice is refused, since the reader would take the first and say nothing.
 */
export function sectionText(parts, rows) {
  const texts = [];
  const missing = [];
  for (const row of rows) {
    if (typeof row?.file !== 'string' || typeof row.heading !== 'string') { missing.push(`${JSON.stringify(row)} is not a { file, heading } row`); continue; }
    const { file, heading } = row;
    const page = parts.find(p => p.file === file);
    if (!page) { missing.push(`${file} is not a user-guide page`); continue; }
    const m = /^(#{1,6}) (\S.*)$/.exec(heading);
    if (!m) { missing.push(`"${heading}" (${file}) is not a markdown heading line`); continue; }
    const times = markdownHeadings(page.text).filter(h => h.line === heading).length;
    if (times > 1) { missing.push(`"${heading}" stands ${times} times in ${file}`); continue; }
    const text = markdownSectionWithSubsections(page.text, m[2], m[1].length);
    if (text === null) { missing.push(`${file} has no heading "${heading}"`); continue; }
    texts.push(text);
  }
  return { text: texts.join('\n'), missing };
}

/** `rest` is `restSurface()`, `tools` is `toolSurface()`, `parts` is `userguideParts()`, `sections` is `readSectionMap()`; `today` is `YYYY-MM-DD`. */
export function decide({ rest, tools, parts, client, allow, today, sections, capabilities = CAPABILITIES }) {
  // A probe handed nothing to read answers about nothing: that is "cannot answer", never "holds".
  const mapped = Object.keys(sections ?? {}).length;
  if (!rest.length || !tools.length || !parts.length || !client.size || !capabilities.length || !mapped) {
    throw new CannotAnswer(`read ${rest.length} route(s), ${tools.length} tool(s), ${parts.length} page(s), ${client.size} client word(s), ${capabilities.length} capabilit(ies) and ${mapped} section map row(s): the surface was not read`);
  }
  const bad = allowProblem(allow, today);
  if (bad) return violated(bad);
  const allowed = new Set(allow.map(e => e.key));
  const routes = new Map(rest.filter(r => !r.unresolved).map(r => [`${r.method} ${r.route}`, r]));
  const byTool = new Map(tools.map(t => [t.name, t]));
  const findings = [];
  /** Each map fault once: a capability section without a row, or a row that names no section. */
  const mapFaults = new Set();
  /** parameter name -> the `tool (capability section)` pairs whose section never names it. */
  const absent = new Map();
  const usedKeys = new Set();
  const apiOnly = new Set();
  let compared = 0, unread = 0;
  // The map is checked whole before any route is read, so a capability whose route cannot be read still has its row checked,
  // and a row no capability uses (a misspelt section) is named. An empty row list says the guide has no operator section
  // for that capability: any parameter of it the client sends is then reported as never named.
  const textOf = new Map();
  const used = new Set(capabilities.map(([section]) => section));
  for (const section of used) {
    const rows = sections[section];
    if (!Array.isArray(rows)) { mapFaults.add(`the section map has no row for ${section}`); continue; }
    const { text, missing } = sectionText(parts, rows);
    for (const why of missing) mapFaults.add(`the section map's row for ${section}: ${why}`);
    if (!missing.length) textOf.set(section, text);
  }
  for (const section of Object.keys(sections)) if (!used.has(section)) mapFaults.add(`the section map has a row for ${section}, which no capability names`);
  const wholePages = Object.values(sections).flat().filter(row => /^# /.test(row?.heading)).length;
  for (const [section, tool, routeSpec] of capabilities) {
    const t = byTool.get(tool);
    const r = routes.get(routeSpec);
    if (!t) { findings.push(`the capability map names the tool ${tool}, which the server does not register`); continue; }
    if (!r) { unread++; continue; }
    const text = textOf.get(section);
    if (text === undefined) continue;
    const accepted = new Set([...(r.keys ?? []), ...(r.queryKeys ?? [])]);
    const both = t.keys.filter(k => accepted.has(k) && !TRANSPORT.has(k));
    for (const k of both) {
      // An API-level option the client never sends has no control the operator's page could describe.
      if (!client.has(k)) { apiOnly.add(k); continue; }
      compared++;
      if (pageNames(text, k)) continue;
      if (allowed.has(k)) { usedKeys.add(k); continue; }
      if (!absent.has(k)) absent.set(k, new Set());
      absent.get(k).add(`${tool} (${section})`);
    }
  }
  findings.push(...mapFaults);
  if (absent.size) findings.push(`${absent.size} parameter(s) both doors take and the client sends that the user-guide section documenting their capability never names: ${[...absent].map(([k, who]) => `${k} (${[...who][0]}${who.size > 1 ? ` +${who.size - 1}` : ''})`).join(', ')}`);
  const tail = `${compared} parameter(s) the client sends, over ${capabilities.length} capabilit(ies); ${apiOnly.size} parameter name(s) the client never sends and ${unread} capabilit(ies) whose route cannot be read are not decided here; ${wholePages} map row(s) read a whole page; ${exceptionTail(usedKeys.size, allow.length)}`;
  return findings.length
    ? violated(`${findings.join('; ')} (${tail})`)
    : holds(`every parameter both doors take is named in the user-guide section documenting its capability (${tail})`);
}

if (isMain(import.meta.url)) {
  await answer(async () => decide({
    rest: await restSurface(),
    tools: await toolSurface(),
    parts: userguideParts(),
    client: clientWords(readTrackedSources(['client/src'], { ext: ['.ts', '.html'], specs: false, floor: 100 })),
    allow: readAllowFile(import.meta.url, CHECK),
    today: new Date().toISOString().slice(0, 10),
    sections: readSectionMap(),
  }));
}
