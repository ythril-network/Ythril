/**
 * The live heap that data takes, in bytes: the one reading of a test that holds what something takes to a charge or a bound close to it.
 *
 * It counts every heap space but the ones V8 compiles code into. A first use of a function compiles it, and a busy process compiles more of what it
 * runs often, at a moment of its own (`code_space` and `trusted_space`). None of that is what the measured thing holds; counted, it moves a reading by
 * tens of kilobytes to about a megabyte, so a case could be red although nothing had become dearer.
 *
 * What a first use creates once besides code (a module's lazy state) is still counted: make a first pass that is not measured where the room to the
 * bound is small. The collection runs twice before the reading, so what was let go does not count. It needs no `--expose-gc` from the runner.
 *
 * `a-test-reads-the-live-heap-through-one-helper` refuses a test that reads the heap by itself.
 */
import v8 from 'node:v8';
import vm from 'node:vm';

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');

const CODE_SPACES = new Set(['code_space', 'code_large_object_space', 'trusted_space', 'trusted_large_object_space']);

/** Bytes of live data on the heap after two forced collections, without compiled code. */
export function liveHeap() {
  gc();
  gc();
  return v8.getHeapSpaceStatistics().filter((s) => !CODE_SPACES.has(s.space_name)).reduce((sum, s) => sum + s.space_used_size, 0);
}
