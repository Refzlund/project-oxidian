/*
	──────────────────────────────
	   The minimap
	──────────────────────────────
	A small overview of the whole drawing in a corner of the editor (`DrawingMinimap.svelte`): every element as
	the box it takes up, and the view as an outline. A press on it centres the view there.

	→ The map fits the content joined with what's in view, so a view panned far from the drawing is still on
	  the map, to be dragged back.
	→ GOTCHA: that fit changes as the camera moves. A drag keeps the fit it started with (as the scrollbars
	  keep their range, `scrollbars.ts`), or the map would rescale under the pointer and the view run away.
*/

import { boundsOf, unionOf, type Point, type Rect } from './geometry'
import { isComment, type DrawingElement } from './model'
import type { DrawingCamera } from './session.svelte'

/** A size in CSS pixels. */
export interface Size {
	w: number
	h: number
}

/** How world coordinates land on the map: `map = world * scale + offset`, in the map's CSS pixels. */
export interface MinimapFit {
	/** Map pixels per world unit. */
	scale: number
	/** Where the world's origin lands on the map. */
	offset: Point
}

/** One element on the map: the box it takes up, in map pixels. */
export interface MinimapShape extends Rect {
	/** The element's id. */
	id: string
	/** A frame is drawn as an outline (it holds the others); anything else is filled. */
	frame: boolean
}

/** The map's size in CSS pixels, as the component draws it. */
export const minimapSize: Size = { w: 200, h: 140 }

/** Room left round what the map shows, in map pixels, so the view's outline isn't cut by the map's edge. */
export const minimapPadding = 8

/** The smallest an element is drawn on the map, in map pixels, so a small one far from the rest still shows. */
const minShape = 1

/**
 * @description What's in view, in world coordinates.
 * @param camera - world to screen is `screen = world * zoom + (x, y)`
 * @param size - the editor's size in CSS pixels
 */
export function viewOf(camera: DrawingCamera, size: Size): Rect {
	return { x: (0 - camera.x) / camera.zoom, y: (0 - camera.y) / camera.zoom, w: size.w / camera.zoom, h: size.h / camera.zoom }
}

/**
 * @description The world box the drawing's elements take up, comment pins left out (a pin is no shape);
 * null for a drawing with none.
 */
export function contentOf(elements: readonly DrawingElement[]): Rect | null {
	return unionOf(elements.filter((el) => !isComment(el)).map(boundsOf))
}

/**
 * @description The scale and offset that fit the content joined with the view inside the map, less
 * `padding` on every side, centred, with the same scale on both axes (so the shapes keep their proportions).
 * @param content - the drawing's world box (`contentOf`); null for an empty drawing (the view alone is fitted)
 * @param view - what's in view, in world (`viewOf`)
 * @param map - the map's size in CSS pixels
 * @param padding - room left on every side, in map pixels
 */
export function minimapFit(content: Rect | null, view: Rect, map: Size, padding: number): MinimapFit {
	const all = content ? (unionOf([content, view]) as Rect) : view
	const room = { w: Math.max(0, map.w - 2 * padding), h: Math.max(0, map.h - 2 * padding) }
	// (A side of no length sets no limit: a single line is fitted by its other side alone.)
	const byWidth = all.w > 0 ? room.w / all.w : Infinity
	const byHeight = all.h > 0 ? room.h / all.h : Infinity
	const fitted = Math.min(byWidth, byHeight)
	const scale = Number.isFinite(fitted) && fitted > 0 ? fitted : 1
	return {
		scale,
		offset: { x: (map.w - all.w * scale) / 2 - all.x * scale, y: (map.h - all.h * scale) / 2 - all.y * scale }
	}
}

/** @description A world point on the map. */
export function toMap(p: Point, fit: MinimapFit): Point {
	return { x: p.x * fit.scale + fit.offset.x, y: p.y * fit.scale + fit.offset.y }
}

/** @description A point on the map in world coordinates (`toMap` undone). */
export function toWorld(p: Point, fit: MinimapFit): Point {
	return { x: (p.x - fit.offset.x) / fit.scale, y: (p.y - fit.offset.y) / fit.scale }
}

/** @description A world box on the map. */
export function rectToMap(rect: Rect, fit: MinimapFit): Rect {
	const at = toMap(rect, fit)
	return { x: at.x, y: at.y, w: rect.w * fit.scale, h: rect.h * fit.scale }
}

/**
 * @description The elements as the map draws them: each one's rotated bounds (`boundsOf`) on the map, at
 * least `minShape` across, comment pins left out. Only bounds, never a stroke's points, so a drawing of
 * thousands of strokes costs one box each.
 */
export function minimapShapes(elements: readonly DrawingElement[], fit: MinimapFit): MinimapShape[] {
	const shapes: MinimapShape[] = []
	for (const el of elements) {
		if (isComment(el)) continue
		const box = rectToMap(boundsOf(el), fit)
		shapes.push({ id: el.id, frame: el.type === 'frame', x: box.x, y: box.y, w: Math.max(minShape, box.w), h: Math.max(minShape, box.h) })
	}
	return shapes
}

/**
 * @description Boxes as one SVG path (`M x y h w v h h -w Z` each), to a tenth of a map pixel: the map draws
 * all its shapes as two paths (frames, the rest), so a drawing of thousands of elements is two nodes, not
 * thousands.
 */
export function boxesPath(boxes: readonly Rect[]): string {
	const tenth = (n: number) => Math.round(n * 10) / 10
	return boxes.map((b) => `M${tenth(b.x)} ${tenth(b.y)}h${tenth(b.w)}v${tenth(b.h)}h${tenth(-b.w)}Z`).join('')
}

/**
 * @description The camera, zoom kept, that puts a world point in the middle of the editor.
 * @param world - the point to centre on
 * @param camera - the camera now (its zoom is kept)
 * @param size - the editor's size in CSS pixels
 */
export function cameraCentredOn(world: Point, camera: DrawingCamera, size: Size): DrawingCamera {
	return { x: size.w / 2 - world.x * camera.zoom, y: size.h / 2 - world.y * camera.zoom, zoom: camera.zoom }
}

/**
 * @description The camera after the view is moved by a fraction of itself (the arrow keys on the map): a
 * quarter of a screen, say, is `0.25`.
 * @param camera - the camera now
 * @param size - the editor's size in CSS pixels
 * @param dx - across, in views (positive moves the view right, toward larger world x)
 * @param dy - down, in views (positive moves the view down)
 */
export function cameraPannedBy(camera: DrawingCamera, size: Size, dx: number, dy: number): DrawingCamera {
	return { x: camera.x - dx * size.w, y: camera.y - dy * size.h, zoom: camera.zoom }
}
