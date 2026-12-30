/**
 * Put what the question for room noted (`quota/room-notes.ts`) on the answer of a writing request: `storageWarning: true` and `storageWarningText` (Q-982).
 *
 * One middleware for every route, so a new one cannot forget it. Only a success carries them: a refusal says its own limit, and a write that failed
 * took no room. Another member of a network gets neither, whichever route it writes through: how much this instance holds is not its business, and its
 * answers are read by a machine that takes no fields it does not know.
 *
 * It stands below the parsers of the whole app. A route that parses its body itself, as an upload does, runs its parser inside the async context the notes
 * are collected in, and keeps it (`a-save-near-a-storage-limit-says-so-on-every-door-db` sends a body that arrives in many pieces).
 */
import type express from 'express';
import { peerBoundTo } from '../auth/peer-bound.js';
import { collectRoomNotes, storageWarningFields } from '../quota/room-notes.js';
import { decorateJsonAnswer } from './decorate-json-answer.js';

const READING_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);
/** The first status that is no success. */
const REDIRECTS = 300;

/** Every path of the API but the sync doors. In any case, as Express matches its routes. */
const TOLD_PATHS = /^\/api\/(?!sync\/)/i;

/** Mounted without a path, as the app's other middlewares are: a name that is mounted at a path is a router (`scripts/surface-matrix-audit.mjs`). */
export function sayRoomLeft(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (READING_METHODS.has(req.method) || !TOLD_PATHS.test(req.path)) { next(); return; }
  collectRoomNotes((notes) => {
    // Whose token it is stands on the request once its route has checked it, so it is asked when the answer goes out.
    decorateJsonAnswer(res, 'storage-warning', (status, body) => (
      status < REDIRECTS && peerBoundTo(req.authToken) === undefined ? { ...body, ...storageWarningFields(notes()) } : body));
    next();
  });
}
