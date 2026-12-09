/**
 * The Graph tab's Edge labels menu (bundle-443): each label the lines carry, a link's class label by its word in the reader's language.
 *
 * ## What it answers
 *
 * One question: "what is each label of this cloud called in the menu?". The menu's entry keeps the label as its key, so hiding a label hides by
 * the label the cloud holds; only the words the reader sees change.
 *
 * ## What it prevents
 *
 * - A frozen class token (`fact.entityIds`) in the menu beside translated words: a label carried only by link lines is shown by
 *   `graph.edge.link.<label>`, as the line itself and the edge panel show it. A label an edge also carries is the edge's own word and stays as it is.
 * - A menu that keeps the old language: the entries are read again when the language changes.
 */
import { computed, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import type { TranslocoService } from '@jsverse/transloco';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { labelEntries, type MenuEntry } from '../../core/graph-cloud/filters';
import { LINK, linkWordKey } from './graph-cloud-lines';

/** The label menu's entries for `cloud`: most first, then by the word shown; a link-only label carries `translate` of its class word. */
export function labelMenuEntries(cloud: GraphCloud, translate: (key: string) => string): MenuEntry[] {
  const onEdge = new Set<number>();
  for (let e = 0; e < cloud.label.length; e++) if (cloud.edgeKind[e] !== LINK) onEdge.add(cloud.label[e]);
  const edgeLabels = new Set<string>();
  for (const l of onEdge) edgeLabels.add(cloud.labels[l]);
  return labelEntries(cloud)
    .map((entry) => (edgeLabels.has(entry.key) ? entry : { ...entry, label: translate(linkWordKey(entry.key)) }))
    .sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

/** The menu as a signal over the cloud `cloud` reads, read again when the language changes. Call it in an injection context (a field initialiser). */
export function labelMenu(cloud: () => GraphCloud | null, transloco: TranslocoService): Signal<MenuEntry[]> {
  const language = toSignal(transloco.langChanges$, { initialValue: transloco.getActiveLang() });
  return computed(() => {
    language();
    const c = cloud();
    return c ? labelMenuEntries(c, (key) => transloco.translate(key)) : [];
  });
}
