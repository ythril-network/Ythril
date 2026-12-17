/**
 * The sizes of the vectors a numeric frame is written in (Q-1118): the screen pick reads the frame's corners and segment ends, the Data model
 * scene writes them and the painter copies them into its instance buffers, so the three share one spelling of how many numbers a point, a colour,
 * a quad's corners and a segment's ends take.
 *
 * What it prevents: a stride written as a bare 3 or 12 in one reader and read as another number in the next. A change of the layout is a change here,
 * and every reader that names a size follows it.
 */

/** Numbers of a screen point (x, y), a point with its view depth (x, y, depth), an opaque colour (r, g, b) and a colour with alpha (r, g, b, a). */
export const XY_FLOATS = 2, XYZ_FLOATS = 3, RGB_FLOATS = 3, RGBA_FLOATS = 4;
/** Where the depth lies in a point's (x, y, depth). */
export const DEPTH_AT = 2;
/** A quad is drawn as a triangle strip of this many corners; its numbers are those of its corners in the order local (0,0), (1,0), (0,1), (1,1), each a point with its view depth. */
export const QUAD_CORNERS = 4;
export const QUAD_FLOATS = QUAD_CORNERS * XYZ_FLOATS;
/** Numbers of a line segment's two ends, each a point with its view depth; the second end starts after the first. */
export const SEGMENT_FLOATS = 2 * XYZ_FLOATS;
export const SEGMENT_END_B = XYZ_FLOATS;
/** The channels of a colour by their place in it: red, green, blue, alpha. */
export const RED = 0, GREEN = 1, BLUE = 2, ALPHA = 3;
/** A box's or a quad's size and corner radius, in its own units, and the place of each in the three numbers. */
export const SHAPE_FLOATS = 3, SHAPE_WIDTH = 0, SHAPE_HEIGHT = 1, SHAPE_RADIUS = 2;
/** A quad's rectangle in the face atlas, and the place of each of its four numbers: u0, v0, u1, v1. */
export const UV_FLOATS = 4, UV_U0 = 0, UV_V0 = 1, UV_U1 = 2, UV_V1 = 3;
