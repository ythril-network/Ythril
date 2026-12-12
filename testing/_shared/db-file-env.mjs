/**
 * The environment every `-db` test file runs in, beyond the database address: the ONE place that says it.
 *
 * ## The question it answers
 *
 * *"What does a runner of `-db` files set, so a file passes in the preflight exactly when it passes in the Full run?"*
 *
 * ## What it prevents
 *
 * A write to a record collection that no write request holds is refused, naming its door, only in strict write-request mode
 * (`YTHRIL_WRITE_REQUEST_STRICT=1`, Q-961 R5); without it such a write is allowed and a spec that proves the refusal proves nothing, so
 * it asserts the variable is set. Two runners start `-db` files: the shards of `testing/_init/run-standalone.mjs` and the preflight's
 * reached-database stage. Only the first set it, and a database file passed in the Full run and failed in the preflight. Both spread this
 * object; the gate `every-runner-of-database-files-gives-them-the-strict-write-request-env` holds each runner to it.
 */
export const DB_FILE_ENV = Object.freeze({ YTHRIL_WRITE_REQUEST_STRICT: '1' });
