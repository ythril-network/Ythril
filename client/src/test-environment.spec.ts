/**
 * The client specs' browser storage is the test DOM's own, never Node's.
 *
 * ## What it prevents
 *
 * Node 26 defines a global `localStorage` of its own. Without `--localstorage-file` that global is unusable (it warns that it
 * is not available and has no methods), and it shadows the one jsdom installs: Vitest's jsdom environment does not overwrite
 * a global the runtime already has. On Node 26.15 that failed 21 spec files (191 tests) with "Cannot read properties of
 * undefined (reading 'setItem')" and 20 s timeouts, while the product code was untouched. `client/vitest.config.ts` starts the
 * test workers with `--no-experimental-webstorage` so Node defines none; this spec fails if a worker ever sees Node's.
 */
describe('the test environment browser storage', () => {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    it(`${name} is the jsdom one and holds a value`, () => {
      const area = globalThis[name];
      expect(area).toBeDefined();
      expect(area).toBe(window[name]);
      expect(area instanceof Storage).toBe(true);
      area.setItem('test-environment.probe', 'kept');
      expect(area.getItem('test-environment.probe')).toBe('kept');
      area.removeItem('test-environment.probe');
      expect(area.getItem('test-environment.probe')).toBeNull();
    });
  }
});
