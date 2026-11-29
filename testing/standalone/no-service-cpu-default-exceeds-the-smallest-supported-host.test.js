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
 *   default is a number from 0.01 to the smallest supported host's cores, or `0`: Docker reads 0 as no ceiling (measured on the engine:
 *   `--cpus 0` runs, and `compose config` drops the key), so a service whose work scales with the host (a model, a transcriber) keeps no
 *   ceiling by default and the operator can still set one. The hardening check reads 0 as no ceiling too, so such a service carries a
 *   `limits` entry in the check's allow list with the reason, as the app and the database do; 0 without that entry is refused.
 *
 * The decision is one function (`cpuDefaultProblem`) whose truth table is held below, so a wrong row fails this file and not only the shipped file.
 *
 * Run: node --test testing/standalone/no-service-cpu-default-exceeds-the-smallest-supported-host.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCompose, resolveDefaults, isOverridable } from '../_shared/compose-file.mjs';
import { REPO_ROOT } from './_sources.mjs';

/** Cores of the smallest host the bundled stack supports. */
const SMALLEST_HOST_CORES = 2;

/** Why a service's raw `cpus` value is not acceptable, or null when it is; `excused` says the service has a `limits` allow entry. */
function cpuDefaultProblem(raw, excused = false) {
  if (!isOverridable(raw)) return `is ${JSON.stringify(raw)}: write it as \${VAR:-default} so an operator can set it from .env`;
  const text = resolveDefaults(raw).trim();
  const value = Number(text);
  if (text === '' || !Number.isFinite(value)) return `defaults to ${JSON.stringify(text)}, which is not a number`;
  if (value === 0) return excused ? null : 'defaults to 0 (no ceiling) without a `limits` entry in the hardening check\'s allow list saying why';
  if (value < 0.01) return `defaults to ${text}, below the 0.01 Docker accepts`;
  if (value > SMALLEST_HOST_CORES) return `defaults to ${text}, above the ${SMALLEST_HOST_CORES} cores of the smallest supported host (Docker refuses it there)`;
  return null;
}

const services = loadCompose('docker-compose.yml').services;
const allowFile = join(REPO_ROOT, 'tools/flow-checks/check-i-security-containers-hardened.allow.json');
const excusedIds = new Set(JSON.parse(readFileSync(allowFile, 'utf8')).map((entry) => entry.id));
const excused = (name) => excusedIds.has(`docker-compose.yml#${name}#limits`);
const withCeiling =Object.entries(services).filter(([, svc]) => svc.cpus !== undefined && svc.cpus !== null);

describe('no service CPU default exceeds the smallest supported host', () => {
  it('reads the services it judges', () => {
    assert.ok(Object.keys(services).length >= 5, 'the compose parser found almost no services: it is wrong, not the file');
    assert.ok(withCeiling.length >= 3, `only ${withCeiling.length} service(s) with a cpus ceiling found: the reading is wrong, not the file`);
  });

  it('every cpus default is no ceiling or fits the smallest host, and is set from a variable', () => {
    const problems = withCeiling.map(([name, svc]) => {
      const why = cpuDefaultProblem(svc.cpus, excused(name));
      return why ? `${name}: cpus ${why}` : null;
    }).filter(Boolean);
    assert.deepEqual(problems, []);
  });

  it('the decision answers each row of its truth table', () => {
    const cases = [
      ['${OLLAMA_CPUS:-8.0}', true],
      ['${UNSTRUCTURED_CPUS:-4.0}', true],
      ['${X_CPUS:-2.5}', true],
      ['${X_CPUS:-2.5}', true, true],
      ['${X_CPUS:-2.0}', false],
      ['${X_CPUS:-1.0}', false],
      ['${X_CPUS:-0}', true],
      ['${X_CPUS:-0}', false, true],
      ['${X_CPUS:-0.001}', true],
      ['${X_CPUS:-}', true],
      ['${X_CPUS:-many}', true],
      ['2.0', true],
      [2, true],
    ];
    for (const [raw, refused, isExcused = false] of cases) {
      assert.equal(cpuDefaultProblem(raw, isExcused) !== null, refused, `${JSON.stringify(raw)} should be ${refused ? 'refused' : 'accepted'}`);
    }
  });
});
