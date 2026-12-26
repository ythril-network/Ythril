/**
 * The most memory THIS process has held so far, in kilobytes, for the child processes that measure what one act costs.
 *
 * `process.resourceUsage().maxRSS` is not that number on Linux: a new process begins with the peak of the one that started it, so an
 * act that costs less than the test runner already held reads as free. `VmHWM` belongs to the process alone. Where there is no `/proc`
 * the old number is the best there is.
 */
import fs from 'node:fs';

export function ownPeakKb() {
  let status;
  try { status = fs.readFileSync('/proc/self/status', 'utf8'); } catch { return process.resourceUsage().maxRSS; }
  return Number(/^VmHWM:\s+(\d+) kB$/m.exec(status)[1]);
}
