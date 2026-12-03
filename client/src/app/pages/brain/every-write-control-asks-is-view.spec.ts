/**
 * Every component that renders a write control on the Brain or Files page asks the one shared `isView` flag (Q-531, bundle-100, plan
 * rev 3.2 "Client": "One shared isView flag gates every write control: Brain tabs, record drawer, review tab, retype flow, file
 * toolbar").
 *
 * ## The rule, and why it is derived
 *
 * A personal view never writes; the server refuses a write to one with a 404 and a hint. A control that offers the write anyway
 * invites a user to fill a form that can only be refused. The set of components is DERIVED, never listed: every tracked component
 * under `pages/brain/` and `pages/files/` whose template binds an event to a write - a handler (or an `output` it emits) named for
 * one (save, create, delete, remove, update, retype, merge, upload, rename, move, wipe, import, dismiss, unlink, restore, convert,
 * reindex, newFolder/createFolder) - or that writes through `saveWithRetype(` (the retype flow's callers). Each of them must read
 * the flag by name (`isView`), comments stripped so a comment promising it does not count.
 *
 * A component reached ONLY through parents that already hide it on a view may be listed in `GATED_BY_PARENT` with those parents;
 * the gate then holds the parents to every tracked source that renders the component, so a new parent that does not ask fails here, and
 * holds EACH PLACE a parent renders it to sit inside a guard: it is not enough that `isView` appears somewhere in the parent. A place is
 * guarded when it is inside
 *
 *  - a `<fieldset [disabled]="isView()">`, which disables every control under it (the record drawer, the file meta editor);
 *  - an `@if (!isView()) { ... }` block, or the `@else` of an `@if (isView())`;
 *  - an `@if (showXForm())` block whose every opener (`(click)="openXForm()"`) is itself inside such a guard: the create forms of the facts
 *    and chrono tabs, which open only from a button a view does not render;
 *  - an `@if (recordList.editingId() === ...)` row in a template that binds no `startEdit...` handler: the inline edit row, which nothing a
 *    view renders can open.
 *
 * The reference fields' chip removers bound `(mousedown)` alone until Q-944, which this gate does not read, so it never saw them; with
 * the `(click)` that makes them work from the keyboard they are found, and they are gated by the places that render them.
 *
 * ## Seen red at 18e8d598
 *
 * No component mentions `isView`: every derived component is listed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CLIENT_ROOT, trackedAppSources } from '../../testing/tracked-sources';

/** Component file (relative to client/) -> every parent that renders it, each guarding every place it does, with why. */
const REF_FIELD_WHY = 'a reference field edits the draft of the form around it (its chip remover takes a link out of that draft), and every parent renders it inside a guard a view does not pass: a fieldset [disabled]="isView()", an @if (!isView()) block, or a form that opens only from a control hidden on a view';
const GATED_BY_PARENT: Record<string, { parents: string[]; why: string }> = {
  'src/app/pages/brain/chrono-ref-field.component.ts': {
    parents: ['src/app/pages/files/file-meta-editor.component.ts'], why: REF_FIELD_WHY,
  },
  'src/app/pages/brain/entity-ref-field.component.ts': {
    parents: ['src/app/pages/brain/chrono-tab.component.ts', 'src/app/pages/brain/facts-tab.component.ts', 'src/app/pages/brain/record-drawer.component.ts', 'src/app/pages/files/file-meta-editor.component.ts'],
    why: REF_FIELD_WHY,
  },
  'src/app/pages/brain/fact-ref-field.component.ts': {
    parents: ['src/app/pages/brain/chrono-tab.component.ts', 'src/app/pages/brain/record-drawer.component.ts', 'src/app/pages/files/file-meta-editor.component.ts'],
    why: REF_FIELD_WHY,
  },
};

const WRITE_NAME = String.raw`(?:save|create|delete|remove|update|retype|merge|upload|rename|move|wipe|import|dismiss|unlink|restore|convert|reindex|newFolder)\w*`;

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

/** The inline template of a component source, or '' when it has none. */
function templateOf(src: string): string {
  const m = /template\s*:\s*`([\s\S]*?)`\s*,?\s*\n\s*(?:\}|\w+\s*:)/.exec(src);
  return m ? m[1]! : '';
}

/** The write handlers a template binds, as written. */
function writeBindings(template: string): string[] {
  const out: string[] = [];
  for (const m of template.matchAll(/\((?:click|mousedown|ngSubmit|submit|change|keydown\.enter)\)="([^"]*)"/g)) {
    // `save()`, `state.save()`, `createFolder.emit()`: a write named directly, through a member, or as an output.
    if (new RegExp(String.raw`(?:^|[^\w.$])(?:[\w$]+\.)*${WRITE_NAME}(?:\.emit)?\s*\(`, 'i').test(m[1]!)) out.push(m[1]!.trim());
  }
  return out;
}

interface Region { from: number; to: number; cond: string; guard: boolean }

/**
 * The `@if`/`@else`/`@for`... blocks and `<fieldset>` elements of a template as index ranges, each with whether it guards a view.
 * Quoted attribute values and `{{ }}` are masked first, so a brace inside a binding does not open a block.
 */
function regionsOf(template: string): Region[] {
  const masked = template.replace(/"[^"]*"|\{\{[\s\S]*?\}\}/g, m => ' '.repeat(m.length));
  const regions: Region[] = [];
  const open: { from: number; cond: string; guard: boolean; chain: string[] | null }[] = [];
  let closed: { chain: string[]; at: number } | null = null;
  for (const m of masked.matchAll(/@(else\s+if|else|if|for|switch|case|default|empty|defer|placeholder|loading|error)\b\s*|<fieldset\b|<\/fieldset\s*>|\}/g)) {
    const at = m.index!;
    if (m[0] === '}' || m[0].startsWith('</')) {
      const top = open.pop();
      if (!top) continue;
      regions.push({ from: top.from, to: at, cond: top.cond, guard: top.guard });
      closed = top.chain ? { chain: top.chain, at: at + 1 } : null;
    } else if (m[0].startsWith('<fieldset')) {
      const end = masked.indexOf('>', at);
      open.push({ from: at, cond: 'fieldset', guard: /\[disabled\]\s*=\s*"\s*isView\(\)\s*"/.test(template.slice(at, end)), chain: null });
    } else {
      let j = at + m[0].length;
      let cond = '';
      if (masked[j] === '(') {
        const start = j + 1;
        for (let depth = 0; j < masked.length; j++) {
          depth += masked[j] === '(' ? 1 : masked[j] === ')' ? -1 : 0;
          if (depth === 0) break;
        }
        cond = template.slice(start, j);
        j++;
      }
      while (j < masked.length && /\s/.test(masked[j]!)) j++;
      if (masked[j] !== '{') continue;
      const word = m[1]!.replace(/\s+/g, ' ');
      const base = word.startsWith('else') && closed && masked.slice(closed.at, at).trim() === '' ? closed.chain : [];
      const chain = word === 'if' || word.startsWith('else') ? [...base, cond] : null;
      const guard = /(?:^|[^\w])!\s*isView\(\)/.test(cond) || (word.startsWith('else') && base.some(c => c.trim() === 'isView()'));
      open.push({ from: j, cond: word === 'for' ? 'for' : cond, guard, chain });
    }
  }
  return regions;
}

/**
 * The lines of a template where `needle` appears outside every guard (see the docblock). `stateGates` is false when checking an opener of a
 * form, so a form that opens itself from inside another state-gated form does not count as guarded by the loop.
 */
export function unguardedUses(template: string, needle: string, stateGates = true): number[] {
  const regions = regionsOf(template);
  const guarded = (index: number): boolean => {
    const around = regions.filter(r => r.from < index && index < r.to);
    if (around.some(r => r.guard)) return true;
    if (!stateGates) return false;
    return around.some(r => {
      if (/^show\w+Form\(\)$/.test(r.cond.trim())) {
        const opener = `(click)="${r.cond.trim().replace(/^show/, 'open')}`;
        const at = [...template.matchAll(new RegExp(opener.replace(/[()]/g, '\\$&'), 'g'))].map(x => x.index!);
        return at.length > 0 && at.every(i => unguardedUses(template, opener, false).length === 0 && regions.some(g => g.guard && g.from < i && i < g.to));
      }
      return /^recordList\.editingId\(\)\s*===/.test(r.cond.trim()) && !/\(click\)="\s*startEdit\w*\(/.test(template);
    });
  };
  const lines: number[] = [];
  for (let i = template.indexOf(needle); i >= 0; i = template.indexOf(needle, i + 1)) {
    if (!guarded(i)) lines.push(template.slice(0, i).split('\n').length);
  }
  return lines;
}

function derived(): { file: string; why: string; src: string }[] {
  const files = trackedAppSources().filter(f => /^src\/app\/pages\/(?:brain|files)\/[^/]+\.component\.ts$/.test(f));
  const out = [];
  for (const file of files) {
    const src = stripComments(readFileSync(resolve(CLIENT_ROOT, file), 'utf8'));
    const bindings = writeBindings(templateOf(src));
    const retype = /\bsaveWithRetype\s*\(/.test(src);
    if (bindings.length || retype) out.push({ file, why: retype ? 'saveWithRetype(' : bindings[0]!, src });
  }
  return out;
}

describe('a parent guards every place it renders a gated component (Q-944)', () => {
  const x = '<app-x [target]="t" />';
  it('reads an @if (!isView()) block, a fieldset [disabled]="isView()" and the @else of @if (isView())', () => {
    expect(unguardedUses(`@if (!isView()) { ${x} }`, '<app-x')).toEqual([]);
    expect(unguardedUses(`<form><fieldset [disabled]="isView()" style="border:0">${x}</fieldset></form>`, '<app-x')).toEqual([]);
    expect(unguardedUses(`@if (isView()) { <p>read</p> } @else { ${x} }`, '<app-x')).toEqual([]);
    expect(unguardedUses(`@if (a) { @if (!isView()) { ${x} } }`, '<app-x'), 'a guard further out still holds').toEqual([]);
  });

  it('refuses a place outside the guard even when isView appears elsewhere in the same template', () => {
    expect(unguardedUses(`@if (!isView()) { <b>edit</b> }\n${x}`, '<app-x'), 'beside the guard, not inside it').toEqual([2]);
    expect(unguardedUses(`<fieldset [disabled]="busy()">${x}</fieldset>`, '<app-x'), 'a fieldset disabled by something else').toEqual([1]);
    expect(unguardedUses(`@if (!isView()) { ${x} } @else {\n${x} }`, '<app-x'), 'the @else of a guard is not guarded').toEqual([2]);
    expect(unguardedUses(`@if (isView()) { ${x} }`, '<app-x'), 'the view branch itself').toEqual([1]);
    expect(unguardedUses(`@if (a) { ${x} }`, '<app-x')).toEqual([1]);
    expect(unguardedUses(`<p>{{ a ? '}' : '{' }}</p>\n${x}`, '<app-x'), 'a brace in text or a binding opens no block').toEqual([2]);
  });

  it('reads a create form as guarded only when every opener of it is, and an edit row only when no template control opens it', () => {
    const form = `@if (showMemoryForm()) { ${x} }`;
    expect(unguardedUses(`@if (!isView()) { <button (click)="openMemoryForm()">+</button> } ${form}`, '<app-x')).toEqual([]);
    expect(unguardedUses(`<button (click)="openMemoryForm()">+</button> ${form}`, '<app-x'), 'the opener is shown on a view').toEqual([1]);
    expect(unguardedUses(form, '<app-x'), 'nothing opens it, so nothing proves it is hidden').toEqual([1]);
    expect(unguardedUses(`@for (m of ms; track m) { @if (recordList.editingId() === m._id) { ${x} } }`, '<app-x')).toEqual([]);
    expect(unguardedUses(`<button (click)="startEditMemory(m)">e</button> @if (recordList.editingId() === m._id) { ${x} }`, '<app-x')).toEqual([1]);
  });
});

describe('every write control asks isView (Q-531)', () => {
  it('the derivation finds the components the plan names, and more than a handful', () => {
    const found = derived().map(d => d.file);
    expect(found.length, `derived ${found.length} component(s) with a write control: ${found.join(', ')}`).toBeGreaterThanOrEqual(6);
    for (const named of ['entities-tab', 'facts-tab', 'edges-tab', 'chrono-tab', 'record-drawer', 'review-tab', 'file-toolbar']) {
      expect(found.some(f => f.includes(`/${named}.component.ts`)), `the derivation missed ${named}, which renders a write control`).toBe(true);
    }
  });

  it('each one reads the shared isView flag (or is hidden by a parent that does)', () => {
    const missing = derived()
      .filter(d => !/\bisView\b/.test(d.src))
      .filter(d => {
        const gated = GATED_BY_PARENT[d.file];
        if (!gated) return true;
        const selector = /selector\s*:\s*'([^']+)'/.exec(d.src)?.[1] ?? '\u0000';
        const sources = new Map(trackedAppSources().map(f => [f, stripComments(readFileSync(resolve(CLIENT_ROOT, f), 'utf8'))]));
        const rendering = [...sources].filter(([, src]) => src.includes(`<${selector}`)).map(([f]) => f).sort();
        if (rendering.join() !== [...gated.parents].sort().join()) return true;
        return !gated.parents.every(p => /\bisView\b/.test(sources.get(p) ?? '') && unguardedUses(templateOf(sources.get(p) ?? ''), `<${selector}`).length === 0);
      })
      .map(d => `${d.file} (writes through ${d.why})`);
    expect(missing, 'components that render a write control without asking isView').toEqual([]);
  });
});
