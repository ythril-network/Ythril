/**
 * The source-address section of a space (Q-967): the one place an Update that adds a source address reads the holders again and commits, one at a time.
 *
 * ## The question it answers
 *
 * *"May this Update's commit assume that no record gained the address it adds since it looked?"* An Update plans against the holders it read
 * (`secondHoldersOf`, `sparql-update-plan.ts`) and commits later, in a transaction that reads a snapshot and whose writes touch only the records it
 * changes. Two Updates that each add one address to a DIFFERENT record both read no holder, write different records, and conflict on nothing: both commit
 * and two records hold the address (write skew, which a snapshot transaction does not prevent). The act enters this section after its plan, reads the holders
 * again (`recheckHolders`) and commits inside it, so the second Update of a space reads the first one's committed address and is refused.
 *
 * ## What it is, and is not
 *
 * A queue per space inside this process (the server is one process per database), entered by `enterSourceAddressSection`; leaving is the returned function,
 * safe to call twice. It does not serialise the Updates that add no address (they never enter it), and it does not hold an RDF import, whose own index pass
 * resolved its addresses before it wrote: an import that lands between the re-read and the commit of an Update is not seen by it.
 */

/** The tail of each space's queue: what the next Updates wait behind. */
const tails = new Map<string, Promise<void>>();

/** Wait for the Updates ahead in `spaceId`'s section, then hold it; the returned function leaves it (idempotent). */
export async function enterSourceAddressSection(spaceId: string): Promise<() => void> {
  const before = tails.get(spaceId) ?? Promise.resolve();
  let leave!: () => void;
  const mine = new Promise<void>(resolve => { leave = resolve; });
  const tail = before.then(() => mine);
  tails.set(spaceId, tail);
  await before;
  return () => {
    leave();
    if (tails.get(spaceId) === tail) tails.delete(spaceId);
  };
}
