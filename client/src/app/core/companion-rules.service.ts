import { HttpClient } from '@angular/common/http';
import { Injectable, InjectionToken, Injector, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { PropertySchema } from './property-schema.types';

/** The lazy rules module (`core/companion-rules.ts`), as the service hands it out once loaded. */
export type CompanionRules = typeof import('./companion-rules');
/** The UCUM table the rules read units with, as the module types it. */
export type UcumTableOf = ReturnType<CompanionRules['readTable']>;

/** Where the image serves the UCUM table, copied byte for byte from `schema/ucum` by `client/angular.json`. */
export const UCUM_TABLE_URL = 'assets/ucum/ucum-essence.xml';

/**
 * How the table's text is fetched, given the table version (a cache-buster: `assets/` names are not hashed, so a browser holding an older
 * table would refuse it as another version). One provider in a spec replaces it with the file read from the repository.
 */
export const UCUM_TABLE_TEXT = new InjectionToken<(version: string) => Promise<string>>('UCUM_TABLE_TEXT', {
  providedIn: 'root',
  factory: () => {
    const http = inject(HttpClient);
    return (version: string) => firstValueFrom(http.get(`${UCUM_TABLE_URL}?v=${encodeURIComponent(version)}`, { responseType: 'text' }));
  },
});

type Schema = Readonly<Record<string, PropertySchema>> | null | undefined;

/**
 * The companion rules and the UCUM table, loaded on first need (Q-1004, Q-1005, design Q2 and Q3).
 *
 * ## What it prevents
 *
 * The rules weigh about 59 kB and the table 83 kB; neither belongs in a page that marks nothing. `ensure` loads the rules module when any
 * schema it is given marks a property and the table when any marks a quantity, each once (a second call while one load runs waits on the
 * same load, and a failed load of the rules or fetch of the table is not retried until the page reloads: the editor then says Save checks them). Until the rules arrive
 * an editor renders its rows flat, as before; nothing typed is lost when they do.
 */
@Injectable({ providedIn: 'root' })
export class CompanionRulesService {
  /** Asked for the table's fetcher only when a quantity needs it: a page that marks none never reaches for the HTTP client. */
  private readonly injector = inject(Injector);
  private readonly rulesSignal = signal<CompanionRules | null>(null);
  private readonly tableSignal = signal<UcumTableOf | null | 'failed'>(null);
  /** The rules module, or null until it is loaded. */
  readonly rules = this.rulesSignal.asReadonly();
  /** The UCUM table: null until one is needed and read, `'failed'` when it could not be fetched or read. */
  readonly table = this.tableSignal.asReadonly();
  private readonly rulesFailedSignal = signal(false);
  /** True when the rules module could not be loaded (a lost connection, a stale deploy): an editor says so, and Save checks as before. */
  readonly rulesFailed = this.rulesFailedSignal.asReadonly();
  private rulesLoad: Promise<CompanionRules | null> | null = null;
  private tableLoad: Promise<void> | null = null;

  /** Load what the schemas need: the rules when any property is marked, the table when any is a quantity. Resolves when both are there. */
  ensure(schemas: Iterable<Schema>): Promise<void> {
    let marked = false, quantity = false;
    for (const schema of schemas) {
      for (const p of Object.values(schema ?? {})) {
        if (!p?.carries) continue;
        marked = true;
        if (p.carries.kind === 'quantity') quantity = true;
      }
    }
    if (!marked) return Promise.resolve();
    const rules = this.loadRules();
    return rules.then(r => (r && quantity ? this.loadTable(r) : undefined));
  }

  /**
   * Load the module for its declaration tables (Q-775: the type editor judges edge readings and type relations by the package's own
   * tables), whatever the schemas mark. The same module and the same single load as the companion rules; read it from {@link rules}.
   */
  loadClosure(): Promise<void> {
    return this.loadRules().then(() => undefined);
  }

  /** The rules module, or null once it failed to load (never a rejection: a caller that does not wait must not leave one unhandled). */
  private loadRules(): Promise<CompanionRules | null> {
    this.rulesLoad ??= import('./companion-rules').then(m => { this.rulesSignal.set(m); return m; })
      .catch(() => { this.rulesFailedSignal.set(true); return null; });
    return this.rulesLoad;
  }

  private loadTable(rules: CompanionRules): Promise<void> {
    this.tableLoad ??= Promise.resolve().then(() => this.injector.get(UCUM_TABLE_TEXT)(rules.UCUM_TABLE_VERSION))
      .then(text => this.tableSignal.set(rules.readTable(text)))
      .catch(() => this.tableSignal.set('failed'));
    return this.tableLoad;
  }
}
