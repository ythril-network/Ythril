import { DestroyRef, Injectable, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';

/**
 * Whether a window message comes from a sender Ythril takes orders from (F-47).
 *
 * Same origin, or an origin the operator listed for embedding (`embedding.allowedOrigins`, the list that lets that page frame
 * Ythril at all). The opaque origin `"null"` (a sandboxed frame, a file) is refused even when listed or when Ythril itself is
 * opaque: every such sender shares it, so trusting it trusts anyone. An empty list trusts only the same origin.
 */
export function isTrustedHostMessage(event: MessageEvent, allowedOrigins: readonly string[], selfOrigin?: string): boolean {
  const origin = event.origin;
  if (!origin || origin === 'null') return false;
  const self = selfOrigin ?? globalThis.location?.origin;
  return origin === self || allowedOrigins.includes(origin);
}

/** What a host message carries, its `type` included. */
export type HostMessageHandler = (data: Record<string, unknown>) => void;

/**
 * HostMessagesService — the one window `message` listener for the page Ythril is embedded in (F-47).
 *
 * The host steers Ythril by postMessage: `ythril:theme` (ThemeService) and `ythril:help` (HelpModeService). Each listener
 * checked the sender on its own; with a second message type that check would be written twice and could drift, and
 * restyling or steering a page from an origin nobody trusted is a spoofing primitive. So this service owns the listener and
 * the trust rule (`isTrustedHostMessage`), and dispatches a trusted message by its `type` to the handler registered for it.
 *
 * The allowlist is read live for every message. It is empty until ThemeService sets it from `/api/theme`, so until then only
 * the same origin is heard (fail-closed); a cross-origin host sends again after start-up, or uses the URL parameter.
 * Constructed by an app initializer, so the listener exists before the first navigation.
 */
@Injectable({ providedIn: 'root' })
export class HostMessagesService {
  private readonly doc = inject(DOCUMENT);
  private allowedOrigins: readonly string[] = [];
  private readonly handlers = new Map<string, HostMessageHandler>();

  constructor() {
    const win = this.doc.defaultView;
    if (!win) return;
    const listener = (event: MessageEvent) => this.dispatch(event);
    win.addEventListener('message', listener);
    inject(DestroyRef).onDestroy(() => win.removeEventListener('message', listener));
  }

  /** The origins the operator opted into, from `/api/theme`. Replaces the list; later messages are judged by it. */
  setAllowedOrigins(origins: readonly string[]): void {
    this.allowedOrigins = [...origins];
  }

  /** Hear trusted messages of this `type`. One handler per type: a second registration replaces the first. */
  on(type: string, handler: HostMessageHandler): void {
    this.handlers.set(type, handler);
  }

  private dispatch(event: MessageEvent): void {
    if (!isTrustedHostMessage(event, this.allowedOrigins, this.doc.defaultView?.location?.origin)) return;
    const data: unknown = event.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const type = (data as Record<string, unknown>)['type'];
    if (typeof type !== 'string') return;
    this.handlers.get(type)?.(data as Record<string, unknown>);
  }
}
