# 24 — The Data model scene is one WebGL2 picture, reached by keyboard through its list

**Status:** accepted, 2026-12-17 · **Scope:** how the Brain's Data model tab draws its 3D scene, how the keyboard reaches its boxes, when a better route replaces a drawn one, and what a browser without WebGL2 sees (Q-1118)

## Context

The Data model scene was built from CSS 3D: one DOM element per box, per line and per count, moved by `transform` under a `preserve-3d` world. On a large model the browser recomposited hundreds of layers on every camera move, so turning the view stuttered, and a refined route that arrived while the view moved made lines jump under the pointer. The Graph tab already draws on one WebGL2 canvas (`client/src/app/pages/graph/graph-cloud.component.ts`). Moving the scene to a canvas removes the DOM elements that carried focus, text and hit testing, so three things had to be decided with it: how a keyboard reaches a box, when a route may change, and what happens without WebGL2.

## Decision

- **One picture.** Boxes, their faces and text, lines and counts are drawn on one WebGL2 canvas by the scene painter from a numeric frame; picks come from that frame, never from the DOM. The canvas is `aria-hidden`; no CSS 3D element (`preserve-3d`, a world or card element) is left in the scene.
- **Keyboard through the list (V5).** The scene is no longer a Tab stop with arrow keys. The keyboard list after the scene is the way in: the item that holds focus rings its box on the canvas and brings the camera to it when the box is off the view or faded out; Enter selects. After a panel pick the focus goes back to the box's item in the list.
- **A better route waits until the view is still (V6).** The first routed result is drawn at once and ends "routing"; the selected box's lines pulse until then. A later refinement is held while the view moves (a camera move in the last second, an animation, a drag, a hovered line) and then crossfades in. A pick, search, filter, resize, panel, model reload or shelf toggle drops the held result. Reduced motion applies each result at once and nothing pulses.
- **Without WebGL2 the tab still works (V7).** No WebGL2 at start, a lost context, a throw while drawing, no 2D context for the face atlas and a GL out-of-memory error all show one state that names the Data model and offers Retry, which draws on a new canvas. Under it the flat drawing the phone view uses stands in, and the list and the panels keep working.

## Why

A canvas redraws hundreds of boxes in one draw per frame, where CSS 3D paid per element. A line that changes under a moving pointer is a hit-test the user loses, so a route may only change when nobody is looking at it move. The keyboard list already named every type with its counts and relations; making it the one way in gives one focus order instead of two that drift. The tab must not go blank on a browser or GPU without WebGL2, because the data model is also how a space's schema is read.

## Consequences

- **Reversal to prevent:** putting DOM boxes back over the canvas for focus or text (the layer cost returns and two pictures drift), applying a refinement while the camera moves, or showing an empty tab when WebGL2 is missing.
- Text is an image on the canvas, so browser minimum font size and text spacing no longer reach the box faces; the keyboard list carries the same names and counts as text.
- Specs and the bench read a display-none list rendered from the scene's `snapshot()` only when the test hook is on; it is not in a user's DOM.
- The phone view keeps its own glide and thin progress line; its help text says so on its own key.

## Where the detail lives

- `client/src/app/pages/brain/data-model/scene-3d.component.ts` (hold, pulse, pick, snapshot, unavailable state)
- `client/src/app/pages/brain/data-model/scene-gl/frame-writer.ts` (the numeric frame)
- `client/src/app/core/webgl2/gl-kit.ts`, `client/src/app/core/webgl2/unavailable-state.component.ts`
- `client/src/app/pages/brain/data-model/phone-view.component.ts`
- `docs/userguide/02-brain.md` (Data model)
