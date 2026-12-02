/**
 * The paths a workflow script asks a BUILT image to hold ABSENT: `docker run ... "test ! -d /app/<path>"` (or `-e`), on one command line.
 *
 * ## What it prevents
 *
 * The publish workflow's `typescript` check and the CI image's `onnxruntime-web` check each wrote this regex. A third reader that differs
 * by one character (`-f` accepted, a `test -d` read as absent) would pass a workflow that asks the opposite question of the image. The
 * caller passes the script `shellOf` returns, so a comment never counts.
 */
export const absentPaths = (script) => [...String(script ?? '').matchAll(/docker run\b[^\n]*?\btest\s+!\s+-[de]\s+(\/app\/[^\s"';&|]+)/g)].map((m) => m[1]);
