/**
 * No service of the shipped compose file defaults to a CPU ceiling the smallest supported host cannot honour, and each one an operator can still set.
 *
 * ## What this prevents (Q-927)
 *
 * Docker refuses a `cpus` value above the host's core count: `range of CPUs is from 0.01 to 16.00, as there are only 16 CPUs available`.
 * `docker-compose.yml` defaulted `OLLAMA_CPUS` to 8.0, `WHISPER_CPUS` and `UNSTRUCTURED_CPUS` to 4.0, so `docker compose up` on a 2- or
 * 4-core machine stopped the whole stack before it started. The app and the database already carry no ceiling for the same reason.
 *
 * ## The rule, per service of docker-compose.yml (read out of the parsed file, never a list of services here)
 *
 * - A service with no `cpus` has no ceiling, which every host accepts.
 * - A service with `cpus` writes it as `${VAR:-default}`, so an operator sets one per service from `.env` without editing the file, and the
 *   default is a number from 0.01 to the smallest supported host's cores. `0` is refused: Docker reads it as no ceiling (measured on the
 *   engine: `--cpus 0` runs, and `compose config` drops the key), but the hardening check reads the written key as a ceiling, so a service
 *   that wants none leaves the key out and carries a `limits` entry in the check's allow list, as the app and the database do.
 *
 * The decision is one function (`cpuDefaultProblem`) whose truth table is held below, so a wrong row fails this file and not only the shipped file.
 *
 * Run: node --test testing/standalone/no-service-cpu-default-exceeds-the-smallest-supported-host.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadCompose, resolveDefaults, isOverridable } from '../_shared/compose-file.mjs';

/** Cores of the smallest host the bundled stack supports. */
const SMALLEST_HOST_CORES = 2;

/** Why a service's raw `cpus` value is not acceptable, or null when it is. */
function cpuDefaultProblem(raw) {
  if (!isOverridable(raw)) return `is ${JSON.stringify(raw)}: write it as \${VAR:-default} so an operator can set it from .env`;
  const text = resolveDefaults(raw).trim();
  const value = Number(text);
  if (text === '' || !Number.isFinite(value)) return `defaults to ${JSON.stringify(text)}, which is not a number`;
  if (value === 0) return 'defaults to 0, which Docker reads as no ceiling while the hardening check reads it as one: leave `cpus` out and give the service a `limits` entry in the check\'s allow list';
  if (value < 0.01) return `defaults to ${text}, below the 0.01 Docker accepts`;
  if (value > SMALLEST_HOST_CORES) return `defaults to ${text}, above the ${SMALLEST_HOST_CORES} cores of the smallest supported host (Docker refuses it there)`;
  return null;
}

const services = loadCompose('docker-compose.yml').services;
const withCeiling = Object.entries(services).filter(([, svc]) => svc.cpus !== undefined && svc.cpus !== null);

describe('no service CPU default exceeds the smallest supported host', () => {
  it('reads the services it judges', () => {
    assert.ok(Object.keys(services).length >= 5, 'the compose parser found almost no services: it is wrong, not the file');
    assert.ok(withCeiling.length >= 3, `only ${withCeiling.length} service(s) with a cpus ceiling found: the reading is wrong, not the file`);
  });

  it('every cpus default is no ceiling or fits the smallest host, and is set from a variable', () => {
    const problems = withCeiling.map(([name, svc]) => {
      const why = cpuDefaultProblem(svc.cpus);
      return why ? `${name}: cpus ${why}` : null;
    }).filter(Boolean);
    assert.deepEqual(problems, []);
  });

  it('the decision answers each row of its truth table', () => {
    const cases = [
      ['${OLLAMA_CPUS:-8.0}', true],
      ['${UNSTRUCTURED_CPUS:-4.0}', true],
      ['${X_CPUS:-2.5}', true],
      ['${X_CPUS:-2.0}', false],
      ['${X_CPUS:-1.0}', false],
      ['${X_CPUS:-0}', true],
      ['${X_CPUS:-0.001}', true],
      ['${X_CPUS:-}', true],
      ['${X_CPUS:-many}', true],
      ['2.0', true],
      [2, true],
    ];
    for (const [raw, refused] of cases) {
      assert.equal(cpuDefaultProblem(raw) !== null, refused, `${JSON.stringify(raw)} should be ${refused ? 'refused' : 'accepted'}`);
    }
  });
});
