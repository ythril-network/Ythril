/**
 * The real application in a process of its own, for a test that asks whether the process survives a request.
 *
 * In the test's own process the question cannot be put: the test runner catches an error nobody handles, and the application would seem
 * to live on. Here such an error ends the process, as it does in `server/src/index.ts`.
 *
 * It is not a test (the runner only picks up `*.test.js`). The parent passes `CONFIG_PATH`, `DATA_ROOT` and `CLIENT_DIST` in the environment
 * and needs no database: it asks only for `/health` and for static files. Over the IPC channel the child says `{ port }` once it listens, and
 * answers every message with `{ made, open }`: how many compressors the application has made, and how many of them are not closed yet.
 */
import zlib from 'node:zlib';
import { listenApp } from '../_shared/in-process-app.mjs';

const compressors = [];
for (const name of ['createGzip', 'createDeflate', 'createBrotliCompress']) {
  const make = zlib[name];
  // Not an assignment: Node declares these functions read-only.
  Object.defineProperty(zlib, name, {
    configurable: true, enumerable: true,
    value: (...args) => {
      const stream = make(...args);
      compressors.push(stream);
      return stream;
    },
  });
}

const app = await listenApp();
process.on('message', () => process.send({ made: compressors.length, open: compressors.filter(s => !s.destroyed).length }));
process.send({ port: app.port });
