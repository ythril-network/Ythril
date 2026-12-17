/**
 * The instance buffers of the Data model painter (Q-1118): for each batch (box quads, line ribbons, line counts, electrons) the attributes in the
 * order they lie in one instance with the number of floats of each, and where each number the painter writes lies in the instance.
 *
 * What it prevents: an offset written as a bare number in the writer that the attribute layout does not say. Each offset is the end of the one
 * before it (a size from `core/webgl2/frame-sizes.ts` or the attribute's own width), so a field added or resized moves the ones after it, and the
 * writer and the vertex attribute pointers of `createScenePainter` read one layout (painter-shaders.ts holds the shaders that read the same attributes).
 */
import { QUAD_FLOATS, RGB_FLOATS, RGBA_FLOATS, SEGMENT_FLOATS, UV_FLOATS, XYZ_FLOATS, XY_FLOATS } from '../../../../core/webgl2/frame-sizes';
import { COUNT_ATTR, DOT_ATTR, LINE_ATTR, QUAD_ATTR } from './painter-shaders';

/** An instance's attributes, each as its location and its number of floats, in the order they lie in the instance. */
export type InstanceLayout = readonly (readonly [location: number, floats: number])[];

/** The floats of the quad's `iLook` (radius, border px, sheen, mode), `iShape` (width, height, opacity, dashed), `iRing` (ring, atlas page) and `iSolid`. */
const LOOK_FLOATS = 4, SHAPE_ATTR_FLOATS = 4, RING_FLOATS = 2, SOLID_FLOATS = 1;
/** A line's `iWidth` (drawn width, casing pad), a count's `iValue` (count, digits, scale, opacity) and a dot's `iSize` (radius px, opacity). */
const WIDTH_FLOATS = 2, VALUE_FLOATS = 4, SIZE_FLOATS = 2;

export const QUAD_LAYOUT: InstanceLayout = [
  [QUAD_ATTR.c0, XYZ_FLOATS], [QUAD_ATTR.c1, XYZ_FLOATS], [QUAD_ATTR.c2, XYZ_FLOATS], [QUAD_ATTR.c3, XYZ_FLOATS], [QUAD_ATTR.fill, RGBA_FLOATS],
  [QUAD_ATTR.border, RGBA_FLOATS], [QUAD_ATTR.look, LOOK_FLOATS], [QUAD_ATTR.shape, SHAPE_ATTR_FLOATS], [QUAD_ATTR.uv, UV_FLOATS],
  [QUAD_ATTR.ring, RING_FLOATS], [QUAD_ATTR.solid, SOLID_FLOATS],
];
export const LINE_LAYOUT: InstanceLayout = [[LINE_ATTR.a, XYZ_FLOATS], [LINE_ATTR.b, XYZ_FLOATS], [LINE_ATTR.colour, RGBA_FLOATS], [LINE_ATTR.width, WIDTH_FLOATS]];
export const COUNT_LAYOUT: InstanceLayout = [[COUNT_ATTR.at, XYZ_FLOATS], [COUNT_ATTR.value, VALUE_FLOATS], [COUNT_ATTR.colour, RGB_FLOATS]];
export const DOT_LAYOUT: InstanceLayout = [[DOT_ATTR.at, XYZ_FLOATS], [DOT_ATTR.size, SIZE_FLOATS]];
/** The corner attribute every batch shares: the corners of the unit quad or ribbon, two floats each, not per instance. */
export const CORNER_FLOATS = XY_FLOATS;

/** A quad instance: its corners, fill, border (colour then alpha), look, shape, atlas rectangle, ring and atlas page, and whether it is solid. */
export const QI_CORNERS = 0, QI_FILL = QI_CORNERS + QUAD_FLOATS, QI_BORDER = QI_FILL + RGBA_FLOATS, QI_BORDER_ALPHA = QI_BORDER + RGB_FLOATS;
export const QI_RADIUS = QI_BORDER + RGBA_FLOATS, QI_BORDER_PX = QI_RADIUS + 1, QI_SHEEN = QI_RADIUS + 2, QI_MODE = QI_RADIUS + 3;
export const QI_WIDTH = QI_RADIUS + LOOK_FLOATS, QI_HEIGHT = QI_WIDTH + 1, QI_OPACITY = QI_WIDTH + 2, QI_DASHED = QI_WIDTH + 3;
export const QI_UV = QI_WIDTH + SHAPE_ATTR_FLOATS, QI_RING = QI_UV + UV_FLOATS, QI_PAGE = QI_RING + 1, QI_SOLID = QI_RING + RING_FLOATS;
/** A line instance: its two ends, colour (rgb, then alpha), drawn width and casing pad. */
export const LI_ENDS = 0, LI_COLOUR = LI_ENDS + SEGMENT_FLOATS, LI_ALPHA = LI_COLOUR + RGB_FLOATS, LI_WIDTH = LI_COLOUR + RGBA_FLOATS, LI_PAD = LI_WIDTH + 1;
/** A count instance: its point, value, digit count, scale and opacity, and colour. */
export const CI_AT = 0, CI_VALUE = CI_AT + XYZ_FLOATS, CI_DIGITS = CI_VALUE + 1, CI_SCALE = CI_VALUE + 2, CI_OPACITY = CI_VALUE + 3;
export const CI_COLOUR = CI_VALUE + VALUE_FLOATS;
/** A dot instance: its point, radius and opacity. */
export const DI_AT = 0, DI_RADIUS = DI_AT + XYZ_FLOATS, DI_OPACITY = DI_RADIUS + 1;
