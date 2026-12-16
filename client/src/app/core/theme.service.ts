import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DOCUMENT } from '@angular/common';
import { HostMessagesService } from './host-messages.service';

/**
 * ThemeService — handles external theming for Ythril.
 *
 * Two mechanisms are supported (both opt-in):
 *
 * 1. **Static cssUrl** — fetched from `/api/theme` on startup.
 *    When set, a `<link>` element is injected after Ythril's own styles,
 *    so the external stylesheet can override any CSS custom property.
 *
 * 2. **Runtime postMessage** — the host page (portal / iframe parent) can
 *    send `{ type: 'ythril:theme', tokens: { '--color-primary': '#f00', … } }`
 *    and Ythril applies the tokens immediately via `setProperty()`.
 *
 *    The window listener and who it trusts are HostMessagesService's (F-47): same-origin
 *    senders, and a CROSS-origin embedder (the actual portal-embedding use case) only
 *    when the operator has explicitly listed its origin in `embedding.allowedOrigins`
 *    server-side — the same list that lets it iframe Ythril at all (CSP
 *    `frame-ancestors`). This service hands that list over when `/api/theme` answers;
 *    until then only same-origin is heard (fail-closed). Restyling the UI of a page you
 *    do not control is a spoofing primitive.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private http = inject(HttpClient);
  private doc = inject(DOCUMENT);
  private hostMessages = inject(HostMessagesService);
  private readonly epoch = signal(0);

  /**
   * Counts the theme changes made after the page loaded: a host's `ythril:theme` tokens applied, or the override stylesheet loaded. A surface
   * that cannot read a CSS variable while it draws (a canvas, a WebGL scene) reads its colours again when this changes, never keeps hex copies.
   */
  readonly themeEpoch = this.epoch.asReadonly();

  /** Call once at app startup (via APP_INITIALIZER). */
  init(): Promise<void> {
    return new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => { if (!resolved) { resolved = true; resolve(); } };

      // Timeout: don't block app bootstrap for more than 3 s if /api/theme is slow.
      const timer = setTimeout(done, 3_000);

      // 1. Load static CSS override + the embed-origin allowlist from server config
      this.http.get<{ cssUrl: string | null; allowedOrigins?: string[] }>('/api/theme').subscribe({
        next: ({ cssUrl, allowedOrigins }) => {
          clearTimeout(timer);
          this.hostMessages.setAllowedOrigins(Array.isArray(allowedOrigins) ? allowedOrigins : []);
          if (cssUrl) {
            this.injectExternalStylesheet(cssUrl);
          }
          done();
        },
        error: () => { clearTimeout(timer); done(); }, // non-fatal — theme is optional
      });

      // 2. Hear runtime postMessage theme tokens from a trusted host
      this.hostMessages.on('ythril:theme', (data) => this.applyThemeTokens(data));
    });
  }

  private injectExternalStylesheet(cssUrl: string): void {
    // Validate URL: only https: (or http: on localhost for dev) to prevent
    // a compromised config from loading javascript: or data: URIs.
    try {
      const parsed = new URL(cssUrl);
      const isLocalDev = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalDev)) {
        return; // silently ignore non-HTTPS URLs
      }
    } catch {
      return; // malformed URL — ignore
    }

    const existing = this.doc.getElementById('ythril-theme-override');
    if (existing) {
      (existing as HTMLLinkElement).href = cssUrl;
      return;
    }
    const link = this.doc.createElement('link');
    link.id = 'ythril-theme-override';
    link.rel = 'stylesheet';
    link.href = cssUrl;
    // a new href on this same element loads again, so one listener covers every later change
    link.addEventListener('load', () => this.epoch.update((n) => n + 1));
    this.doc.head.appendChild(link);
  }

  /** A trusted `ythril:theme` message (HostMessagesService checked the sender and the type). */
  private applyThemeTokens(data: Record<string, unknown>): void {
    const tokens = data['tokens'];
    if (!tokens || typeof tokens !== 'object') return;

    // Security note: only CSS custom properties (prefixed `--`) are accepted.
    // Standard CSS properties are intentionally ignored to prevent attackers
    // from hiding UI elements via `display:none` etc.
    // CSS custom property values set via setProperty() are inert strings;
    // the browser will not execute scripts through them.
    const root = this.doc.documentElement;
    let applied = false;
    for (const [prop, value] of Object.entries(tokens)) {
      // Accept only CSS custom properties (must start with `--`)
      if (typeof prop === 'string' && prop.startsWith('--') && typeof value === 'string') {
        root.style.setProperty(prop, value);
        applied = true;
      }
    }
    if (applied) this.epoch.update((n) => n + 1);
  }
}
