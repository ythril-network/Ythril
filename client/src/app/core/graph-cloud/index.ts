/**
 * The whole-space cloud of the Graph tab (D-97, bundle-438): what a space or a personal view holds, as arrays every part of the tab reads.
 *
 * ## What it answers
 *
 * Given the compact answer of `GET /api/brain/spaces/:spaceId/graph-cloud`: every record's id, name, type and member as typed arrays, every
 * edge between two different records as its two ends and its label, each record's degree, and its neighbours as one compact index (a start
 * per record into one list of neighbours, each with the edge that put it there), so a walk to any depth reads arrays and allocates nothing
 * per step (`parseGraphCloud`).
 *
 * ## What it prevents
 *
 * An answer of the wrong shape drawn as a smaller or an empty space. The shape is checked once, inside the parse, so no reader can skip it:
 * a missing table, a list of the wrong length, an index outside its table's range throws `GraphCloudShapeError` naming the field. A cloud
 * is never returned in place of that error, empty or not, because an empty cloud reads exactly like an empty space. The folder imports
 * nothing of Angular, rxjs or the app but the framework-free layout engine (`core/diagram-layout`), the text-field test (`core/text-field`), the
 * shared WebGL2 kit's two framework-free modules (`core/webgl2/gl-kit`, `core/webgl2/screen-pick`) and
 * the record kinds and their colours (`record-kinds`, `kind-palette`, beside it), so its results are asserted without a
 * browser. Where each record stands is `layoutCloud`'s answer (a stored layout, new records placed, or a full run in a Web Worker).
 */
export * from './cloud';
export * from './layout-cache';
export * from './camera';
export * from './pick';
export * from './renderer';
export * from './shaders';
export * from './neighbourhood';
export * from './selection';
export * from './filters';
export * from './in-view';
export * from './search';
export * from './apply-view';
export type { LayoutMessage, LayoutRequest } from './layout.worker';
