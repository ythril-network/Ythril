/**
 * An Angular `effect()` that opens a subscription cancels it when it runs again.
 *
 * ## What it prevents
 *
 * An effect runs again whenever a signal it read changes. A `.subscribe(` opened inside it and never cancelled is still open when the next run
 * opens another, so two reads are in flight and the slower one lands last. The Data model tab did exactly that (bundle-430, found in review): its
 * effect read `spaceId()`, cleared the model and subscribed to `getErModel(id)`; after a space switch a slow answer for the PREVIOUS space arrived
 * after the new one and the tab showed the previous space's model. The fix registers the cancel with the effect's cleanup callback
 * (`effect((onCleanup) => { ...; onCleanup(() => read.unsubscribe()); })`), which Angular runs before the next run and when the effect is destroyed.
 *
 * ## The rule
 *
 * In every tracked client source under `client/src/app`, an `effect(` callback whose body calls `.subscribe(` also CALLS the cleanup registration
 * its first parameter names. The scope is derived from the repository (`trackedSources`), so a new component is covered without editing this file.
 * Comments are blanked before reading (a comment that says `onCleanup(` registers nothing) and a reported line is the line in the file.
 *
 * ## What it does not see
 *
 * A subscription opened by a method the effect calls (`effect(() => this.load(id()))`) is outside the callback's text: that is a question for
 * the method, which this does not follow. A cleanup that is registered but cancels nothing passes too.
 *
 * Run: node --test testing/standalone/an-effect-that-subscribes-registers-its-cleanup.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT } from './_sources.mjs';
import { effectCallsOf, effectsThatSubscribeWithoutCleanup } from './_effect-subscriptions.mjs';

/** The Data model tab's effect as it shipped before the review (the subscription is never cancelled). */
const OLD_TAB_SHAPE = `
  constructor() {
    effect(() => {
      const id = this.spaceId();
      this.model.set(null);
      this.failed.set(false);
      this.api.getErModel(id).subscribe({ next: (m) => this.model.set(m), error: () => this.failed.set(true) });
    });
  }
`;

/** The same effect as fixed: the read is cancelled when the space changes or the tab goes. */
const FIXED_TAB_SHAPE = `
  constructor() {
    effect((onCleanup) => {
      const id = this.spaceId();
      this.model.set(null);
      this.failed.set(false);
      const read = this.api.getErModel(id).subscribe({ next: (m) => this.model.set(m), error: () => this.failed.set(true) });
      onCleanup(() => read.unsubscribe());
    });
  }
`;

describe('an effect that subscribes registers its cleanup', () => {
  it('flags the Data model tab\'s old shape: a subscription in an effect with no cleanup', () => {
    const found = effectsThatSubscribeWithoutCleanup(OLD_TAB_SHAPE);
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.equal(found[0].line, 3, 'the line is the effect call, in the source as written');
  });

  it('passes the fixed shape: the same effect with its onCleanup', () => {
    assert.deepEqual(effectsThatSubscribeWithoutCleanup(FIXED_TAB_SHAPE), []);
  });

  it('passes an effect that opens no subscription', () => {
    const src = `constructor() { effect(() => { const id = this.spaceId(); this.model.set(null); untracked(() => this.store.refresh(id)); }); }`;
    assert.equal(effectCallsOf(src).length, 1, 'the effect is read');
    assert.deepEqual(effectsThatSubscribeWithoutCleanup(src), []);
  });

  it('passes a subscription that is not inside an effect', () => {
    const src = `ngOnInit(): void { this.api.getErModel(this.id).subscribe({ next: (m) => this.model.set(m) }); }
      private watch() { const x = () => { this.api.list().subscribe(); }; effect(() => { this.n(); }); }`;
    assert.deepEqual(effectsThatSubscribeWithoutCleanup(src), []);
  });

  it('flags an effect in which a subscribe sits in a nested callback, and one whose cleanup parameter is never called', () => {
    const nested = `effect(() => { const id = this.id(); untracked(() => { this.api.read(id).subscribe(); }); });`;
    const unused = `effect((onCleanup) => { this.api.read(this.id()).subscribe(); });`;
    assert.equal(effectsThatSubscribeWithoutCleanup(nested).length, 1, 'a subscribe nested in a callback of the effect');
    assert.equal(effectsThatSubscribeWithoutCleanup(unused).length, 1, 'a cleanup parameter nothing calls');
  });

  it('accepts a cleanup parameter under another name, and an arrow with no parentheses', () => {
    const renamed = `effect((cancel: EffectCleanupRegisterFn) => { const s = this.api.read(this.id()).subscribe(); cancel(() => s.unsubscribe()); });`;
    const bare = `effect(cleanup => { const s = this.api.read(this.id()).subscribe(); cleanup(() => s.unsubscribe()); });`;
    assert.deepEqual(effectsThatSubscribeWithoutCleanup(renamed), []);
    assert.deepEqual(effectsThatSubscribeWithoutCleanup(bare), []);
  });

  it('reads code, not comments, strings or look-alike names', () => {
    const comment = `effect(() => {\n  // onCleanup(() => read.unsubscribe());\n  this.api.read(this.id()).subscribe();\n});`;
    const lookAlikes = `effect(() => { this.x(); /* .subscribe( */ const s = ".subscribe("; });
      afterRenderEffect(() => { this.api.read().subscribe(); });
      this.fx.effect(() => { this.api.read().subscribe(); });`;
    assert.equal(effectsThatSubscribeWithoutCleanup(comment).length, 1, 'a comment registers no cleanup');
    assert.deepEqual(effectsThatSubscribeWithoutCleanup(lookAlikes), [], 'a comment or string naming subscribe, another function, another object\'s effect');
  });

  it('reports every site, each on its own line', () => {
    const src = `a() {\n  effect(() => { this.api.a().subscribe(); });\n}\nb() {\n  effect(() => {\n    this.api.b().subscribe();\n  });\n}`;
    assert.deepEqual(effectsThatSubscribeWithoutCleanup(src).map(f => f.line), [2, 5]);
  });

  it('holds across every client source: no effect subscribes without registering its cleanup', () => {
    const files = trackedSources('client/src/app', { ext: ['.ts'], floor: 100 });
    let effects = 0;
    const offenders = [];
    for (const f of files) {
      const text = readFileSync(join(REPO_ROOT, f), 'utf8');
      effects += effectCallsOf(text).length;
      for (const hit of effectsThatSubscribeWithoutCleanup(text)) offenders.push(`${f}:${hit.line}: ${hit.snippet}`);
    }
    // The floor on what was read: a scan that found no effect at all would pass the line below over nothing.
    assert.ok(effects >= 20, `only ${effects} effect( calls read in ${files.length} client sources: the scan is broken`);
    assert.deepEqual(offenders, [],
      'these effects open a subscription and never cancel it, so a second run leaves two reads in flight and the slower lands last:\n  '
      + offenders.join('\n  ')
      + '\n\nTake the cleanup callback (`effect((onCleanup) => { ... })`), keep the Subscription and `onCleanup(() => sub.unsubscribe())`.');
  });
});
