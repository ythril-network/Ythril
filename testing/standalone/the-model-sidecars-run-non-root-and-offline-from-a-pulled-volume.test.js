/**
 * The model sidecars (ollama, whisper) parse untrusted media, so at run time they run as a non-root user, on a
 * read-only root, from a model volume mounted read-only, and only on internal networks. Their models are fetched
 * by a one-shot pull service of their own (`<sidecar>-models`) on the outbound network, which compose finishes
 * before the sidecar starts.
 *
 * Prevents: a sidecar that downloads at run time and therefore needs root, a writable root and the internet
 * (bundle-396: Q-926, Q-1033, Q-1034, measured 2026-12-02); a pull that hangs `docker compose up` for ever; a
 * pull that still downloads 1.7 GB on a host that switched its sidecar off; an upgraded install that loses the
 * speech model it had already fetched into the old whisper cache.
 *
 * The sidecars come from the file's own topology: every service that shares no network with the database and is
 * not a one-shot pull job is held to the runtime rules, so a new media sidecar is held the day it is added.
 *
 * Run: node --test testing/standalone/the-model-sidecars-run-non-root-and-offline-from-a-pulled-volume.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCompose, environmentOf } from '../_shared/compose-file.mjs';
import { REPO_ROOT } from './_sources.mjs';
import { networksOf, rolesOf } from '../../tools/flow-checks/_compose-probe.mjs';
import { isRoot as isRootUser } from '../../tools/flow-checks/check-i-security-containers-hardened.mjs';

const compose = loadCompose('docker-compose.yml');
const services = compose.services;

/** Each volume mount of a service as { source, target, readOnly }, from the short or the long syntax. */
function mountsOf(svc) {
  return (svc?.volumes ?? []).map((v) => {
    if (typeof v === 'string') {
      const [source, target, mode = ''] = v.split(':');
      return { source, target, readOnly: mode.split(',').includes('ro') };
    }
    return { source: v.source, target: v.target, readOnly: v.read_only === true };
  });
}

/** The services a service waits on with a given condition. */
function dependsOn(svc, condition) {
  const d = svc?.depends_on;
  if (!d || Array.isArray(d)) return [];
  return Object.entries(d).filter(([, v]) => v?.condition === condition).map(([k]) => k);
}

/** The command of a service as one text, for reading what its script does. */
const commandText = (svc) => [svc?.entrypoint, svc?.command].flat().filter(Boolean).join('\n');

const roles = rolesOf(compose);
const dbNetworks = new Set([...roles.database].flatMap((n) => networksOf(services[n])));
const isPullJob = (name) => name.endsWith('-models') && services[name.slice(0, -'-models'.length)] !== undefined;
const parsers = [...roles.parsers].filter((n) => !isPullJob(n));
/** The parsers that read models from a volume another service fills: ollama and whisper today. */
const modelSidecars = parsers.filter((n) => dependsOn(services[n], 'service_completed_successfully').length > 0);

describe('docker-compose.yml: the model sidecars run non-root and offline from a pulled volume', () => {
  it('the topology finds the parsers and the two model sidecars (a parser that finds none is wrong, not the file)', () => {
    assert.ok(parsers.length >= 5, `only ${parsers.length} parser(s) found: ${parsers.join(', ')}`);
    for (const name of ['ollama', 'whisper']) {
      assert.ok(modelSidecars.includes(name), `${name} does not wait for a pull job that fills its model volume (depends_on <job>: condition: service_completed_successfully)`);
    }
  });

  it('every parser runs as a non-root user it states', () => {
    for (const name of parsers) {
      const svc = services[name];
      const user = svc.user;
      if (user === undefined && svc.build) continue; // a built image: the containers probe reads its Dockerfile's USER
      assert.ok(user !== undefined && !isRootUser(user), `${name} must set a non-root user: (got ${JSON.stringify(user)})`);
    }
  });

  for (const name of ['ollama', 'whisper']) {
    describe(name, () => {
      const svc = services[name] ?? {};
      const jobs = dependsOn(svc, 'service_completed_successfully');
      const job = services[jobs[0]];

      it('waits for exactly its own pull job, `<name>-models`', () => {
        assert.deepEqual(jobs, [`${name}-models`]);
        assert.ok(job, `${name}-models is not a service`);
      });

      it('runs as a non-root user on a read-only root', () => {
        assert.ok(svc.user !== undefined && !isRootUser(svc.user), `${name}.user must be non-root (got ${JSON.stringify(svc.user)})`);
        assert.equal(svc.read_only, true, `${name} must set read_only: true`);
      });

      it('sits only on internal networks', () => {
        const nets = networksOf(svc);
        assert.ok(nets.length > 0, `${name} is on no network`);
        for (const net of nets) assert.equal(compose.networks?.[net]?.internal, true, `${name} is on ${net}, which is not internal`);
      });

      it('mounts every volume read-only, and its pull job fills the same model volume', () => {
        const mounts = mountsOf(svc);
        assert.ok(mounts.length > 0, `${name} mounts no model volume`);
        for (const m of mounts) assert.equal(m.readOnly, true, `${name} mounts ${m.source} at ${m.target} writable`);
        const written = mountsOf(job).filter((m) => !m.readOnly).map((m) => m.source);
        for (const m of mounts) assert.ok(written.includes(m.source), `${name}-models does not write ${m.source}, which ${name} reads`);
      });

      it('its pull job is switched off with it, bounded, confined and on the outbound network', () => {
        assert.equal(String(job?.deploy?.replicas), String(svc.deploy?.replicas), `${name}-models must share ${name}'s replicas switch`);
        // One budget for the job's whole list, so the owner restore's wait covers it however many models are listed
        // (pre-ship reliability, 2026-12-02: a per-model bound let three listed models outlast the restore's wait).
        const script = commandText(job);
        assert.equal((script.match(/\$\{MODEL_PULL_TIMEOUT:-\d+\}/g) ?? []).length, 1, `${name}-models must read MODEL_PULL_TIMEOUT once, as the deadline of the whole list`);
        assert.match(script, /deadline=\$\$\(\(\s*\$\$\(date \+%s\)\s*\+\s*\$\{MODEL_PULL_TIMEOUT:-\d+\}\s*\)\)/, `${name}-models must set one deadline from MODEL_PULL_TIMEOUT`);
        assert.match(script, /\btimeout\s+"\$\$left"/, `${name}-models must give each pull only what is left of the deadline`);
        assert.equal(job?.restart, 'no', `${name}-models is a one-shot: restart "no"`);
        assert.ok((job?.cap_drop ?? []).includes('ALL'), `${name}-models must drop all capabilities`);
        assert.ok((job?.security_opt ?? []).includes('no-new-privileges:true'), `${name}-models must set no-new-privileges`);
        assert.equal(job?.read_only, true, `${name}-models must set read_only: true`);
        assert.ok(networksOf(job).some((net) => compose.networks?.[net]?.internal !== true), `${name}-models needs an outbound network to fetch models`);
        assert.ok(!networksOf(job).some((net) => dbNetworks.has(net)), `${name}-models must not reach the database network`);
      });
    });
  }

  it('ollama keeps its model loaded and never prunes the read-only volume at start', () => {
    const env = environmentOf(services.ollama);
    assert.equal(String(env.OLLAMA_NOPRUNE), '1', 'without OLLAMA_NOPRUNE a leftover empty manifest folder stops a read-only ollama at start (measured 2026-12-02)');
    assert.ok(env.OLLAMA_KEEP_ALIVE, 'OLLAMA_KEEP_ALIVE keeps the vision model loaded between captions');
    assert.equal(String(env.HOME), '/tmp', 'ollama writes its key under HOME, which must be the tmpfs on a read-only root');
  });

  it('whisper serves offline, without the demo UI, from an image built here', () => {
    const env = environmentOf(services.whisper);
    assert.equal(String(env.HF_HUB_OFFLINE), '1', 'whisper sits on an internal network and must not call the hub');
    assert.equal(String(env.ENABLE_UI), 'false', 'the Gradio demo UI writes into the working directory, which fails on a read-only root');
    assert.ok(services.whisper.build, 'whisper is built from sidecars/whisper so the owner restore rebuilds it');
    assert.equal(services['whisper-models']?.image, services.whisper.image, 'whisper-models runs the image whisper builds');
  });

  it('whisper-models carries over the speech models an upgraded install already fetched', () => {
    const old = mountsOf(services['whisper-models']).find((m) => m.source === 'ythril-whisper-cache');
    assert.ok(old, 'whisper-models must mount the old ythril-whisper-cache volume');
    assert.equal(old.readOnly, true, 'the old cache is read, never written');
    assert.ok(commandText(services['whisper-models']).includes(old.target), `whisper-models must copy from ${old.target}`);
  });

  it('only the app and the pull jobs are on a network that reaches the internet', () => {
    const open = Object.keys(services).filter((n) => networksOf(services[n]).some((net) => compose.networks?.[net]?.internal !== true));
    assert.deepEqual(open.filter((n) => !roles.app.has(n) && !isPullJob(n)), [], 'a parser on an outbound network can download what it likes and call out');
  });

  it('the owner restore waits longer than one model pull may take, since a wipe deletes the model volumes it refills', () => {
    const budgets = ['ollama-models', 'whisper-models'].map((n) => /\$\{MODEL_PULL_TIMEOUT:-(\d+)\}/.exec(commandText(services[n]))?.[1]).map(Number);
    assert.ok(budgets.every((b) => b > 0), `a pull job states no MODEL_PULL_TIMEOUT default (${budgets})`);
    const restore = readFileSync(join(REPO_ROOT, 'scripts/owner-instance.ps1'), 'utf8');
    const waits = [...restore.matchAll(/'--wait-timeout',\s*'(\d+)'/g)].map((m) => Number(m[1]));
    assert.ok(waits.length > 0, 'scripts/owner-instance.ps1 states no --wait-timeout: the reader is wrong, not the script');
    for (const w of waits) assert.ok(w > Math.max(...budgets), `the restore waits ${w} s, but one model pull may take ${Math.max(...budgets)} s`);
  });

  it('every named volume either holds instance data or is listed as disposable, so a wipe never refuses', () => {
    const DATA_PATHS = ['/data', '/data/db', '/data/configdb'];
    const disposable = compose['x-ythril']?.['disposable-volumes'] ?? [];
    const declared = Object.keys(compose.volumes ?? {});
    assert.ok(declared.length >= 5, `only ${declared.length} volume(s) declared: the reader is wrong, not the file`);
    const dataVolumes = new Set(Object.values(services).flatMap((s) => mountsOf(s)).filter((m) => DATA_PATHS.includes(String(m.target).replace(/\/$/, ''))).map((m) => m.source));
    for (const v of declared) {
      assert.ok(dataVolumes.has(v) || disposable.includes(v), `volume ${v} is neither mounted at ${DATA_PATHS.join(', ')} nor in x-ythril.disposable-volumes; scripts/owner-instance.ps1 would refuse the wipe`);
    }
    for (const v of disposable) assert.ok(declared.includes(v), `x-ythril.disposable-volumes names ${v}, which is not a declared volume`);
  });
});
