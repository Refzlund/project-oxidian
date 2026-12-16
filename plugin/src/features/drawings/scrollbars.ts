/*
	──────────────────────────────
	   Scrollbars over the canvas
	──────────────────────────────
	Where a scrollbar's thumb sits for the camera, and where the camera goes for a thumb dragged or a track
	clicked (`DrawingScrollbars.svelte`). Opt-in by the host (`DrawingHost.scrollBounds`, a PDF's pages).

	→ The scrollable range is the content's bounds joined with what's in view, so a camera panned past the
	  content still has a thumb, at the end it's past, that drags it back.
	→ GOTCHA: that range changes as the camera moves. A drag keeps the range it started with
	  (`ScrollAxis.range`), or the thumb would slide away from under the pointer.
*/

import type { DrawingCamera } from './session.svelte'

/** A box in world coordinates. */
export interface WorldBox {
	x: number
	y: number
	w: number
	h: number
}

/** One scrollbar: where its thumb is along its track, in fractions of the track. */
export interface ScrollAxis {
	/** Where the thumb starts, 0–1 of the track. */
	start: number
	/** The thumb's length, 0–1 of the track (the share of the range in view). */
	size: number
	/** The world range the track stands for, [from, to] along this axis. */
	range: [number, number]
	/** What's in view now, [from, to] in world along this axis. */
	view: [number, number]
}

/** The two scrollbars; null on an axis whose content fits in view (no bar shown). */
export interface ScrollState {
	horizontal: ScrollAxis | null
	vertical: ScrollAxis | null
}

/** Content that overflows the view by less than this many screen pixels shows no bar (rounding, a border). */
const fitSlack = 1

/**
 * @description The scrollbars for a camera over some content.
 * @param camera - world to screen is `screen = world * zoom + (x, y)`
 * @param size - the editor's size in CSS pixels
 * @param bounds - the content's world box; null for none (no bars)
 */
export function scrollState(camera: DrawingCamera, size: { w: number; h: number }, bounds: WorldBox | null): ScrollState {
	if (!bounds || !(camera.zoom > 0) || size.w <= 0 || size.h <= 0) return { horizontal: null, vertical: null }
	return {
		horizontal: axisOf((0 - camera.x) / camera.zoom, size.w / camera.zoom, bounds.x, bounds.w, camera.zoom),
		vertical: axisOf((0 - camera.y) / camera.zoom, size.h / camera.zoom, bounds.y, bounds.h, camera.zoom)
	}
}

/** One axis: `from`/`length` what's in view, `at`/`extent` the content (all world), null when it fits. */
function axisOf(from: number, length: number, at: number, extent: number, zoom: number): ScrollAxis | null {
	const slack = fitSlack / zoom
	if (at >= from - slack && at + extent <= from + length + slack) return null
	const range: [number, number] = [Math.min(at, from), Math.max(at + extent, from + length)]
	const total = range[1] - range[0]
	return { start: (from - range[0]) / total, size: length / total, range, view: [from, from + length] }
}

/**
 * @description Where the view starts (world, along the axis) for a thumb moved to `start`, in the range the
 * drag began with. Kept within that range, so the thumb stops at the track's ends.
 * @param axis - the axis as the drag began
 * @param start - the thumb's new start, 0–1 of the track
 */
export function viewStartAt(axis: ScrollAxis, start: number): number {
	// The ends exactly, not through the fractions (which land a hair past the content's end).
	if (start <= 0) return axis.range[0]
	const last = axis.range[1] - (axis.view[1] - axis.view[0])
	return Math.min(axis.range[0] + start * (axis.range[1] - axis.range[0]), last)
}

/**
 * @description Where the view starts after a click on the track beside the thumb: a screen's length toward
 * the click, kept within the range.
 * @param axis - the axis now
 * @param at - where the track was clicked, 0–1 of the track
 */
export function pagedViewStart(axis: ScrollAxis, at: number): number {
	const length = axis.view[1] - axis.view[0]
	if (at < axis.start) return Math.max(axis.view[0] - length, axis.range[0])
	return Math.min(axis.view[0] + length, axis.range[1] - length)
}

/** The camera with its view starting at `start` (world) along one axis, zoom kept (`0 - …`: never -0). */
export function cameraAt(camera: DrawingCamera, axis: 'horizontal' | 'vertical', start: number): DrawingCamera {
	return axis === 'horizontal' ? { ...camera, x: 0 - start * camera.zoom } : { ...camera, y: 0 - start * camera.zoom }
}
