/**
 * The sockets this process holds to one port: what keeps it alive after its tests, and what a clean-up has to end.
 *
 * One module, because the list comes from an undocumented call of Node, and a copy that spells the socket's class or its port field another way
 * finds nothing and reports that nothing is left open.
 *
 * @param {number} port the port the sockets lead to, on whatever host
 * @returns {import('node:net').Socket[]}
 */
export function socketsTo(port) {
  return process._getActiveHandles().filter((handle) => handle?.constructor?.name === 'Socket' && handle.remotePort === port);
}
