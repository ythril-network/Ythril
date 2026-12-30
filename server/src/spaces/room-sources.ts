/**
 * What the question for room (`quota/space-room.ts`) needs to know of a space, handed to it when the server loads (Q-982).
 *
 * The application imports this module (`app.ts`), so no door is open before a limit can be measured. It exports nothing: whoever needs a limit to be
 * enforced without the application imports it for what it does.
 */
import { dropIdleUploads } from '../files/chunks.js';
import { defineRoomSources } from '../quota/space-room.js';
import { measureSpaceFigure } from './space-figure.js';

defineRoomSources({ measureSpace: measureSpaceFigure, dropIdleUploads });
