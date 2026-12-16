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
	→ GOTCHA: a thumb is never shorter than `minThumbLength` (a long PDF's would be a sliver), so it isn't
	  placed at its share of the range: its TRAVEL (the track less its length) stands for the scrolling
	  (`thumbOf`), and a drag and a click beside it read the track through the same scale. Placing it at
	  `start × track` ran a long PDF's thumb off the track's end, where it couldn't be seen or grabbed.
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

/** The shortest a thumb is drawn along its bar, in CSS pixels, so a long document's can be seen and grabbed. */
export const minThumbLength = 20

/** Where a thumb is drawn along its track, in fractions of the track. */
export interface ThumbPlace {
	/** Where it starts, 0–1. */
	start: number
	/** Its length, 0–1: its share of the range, or longer (`minThumbLength`). */
	size: number
}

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
 * @description Where a thumb is drawn on a track: as long as its share of the range, but at least
 * `minThumbLength`, and placed so the track less its length (its travel) stands for the scrolling: at the
 * track's start when the view is at the range's start, at the track's end when it's at the range's end.
 * @param axis - the axis now
 * @param track - the track's length in CSS pixels; 0 while it isn't measured yet (the thumb is then drawn at
 *   its share, with no minimum)
 */
export function thumbOf(axis: ScrollAxis, track: number): ThumbPlace {
	if (!(track > 0)) return { start: axis.start, size: axis.size }
	const size = Math.min(1, Math.max(axis.size, minThumbLength / track))
	const travel = 1 - axis.size
	const scrolled = travel > 0 ? Math.min(1, Math.max(0, axis.start / travel)) : 0
	return { start: scrolled * (1 - size), size }
}

/**
 * @description Where the view starts (world, along the axis) for a thumb moved to `start`, in the range the
 * drag began with. Kept within that range, so the thumb stops at the track's ends.
 * @param axis - the axis as the drag began
 * @param start - the thumb's new start, 0–1 of the track
 * @param thumbSize - the thumb's length as drawn (`thumbOf`), 0–1 of the track; its share of the range when
 *   it has no minimum
 */
export function viewStartAt(axis: ScrollAxis, start: number, thumbSize = axis.size): number {
	// (A thumb as long as its track, on a track shorter than the minimum, has no travel: the view stays.)
	if (thumbSize >= 1) return axis.view[0]
	// The ends exactly, not through the fractions (which land a hair past the content's end).
	if (start <= 0) return axis.range[0]
	const last = axis.range[1] - (axis.view[1] - axis.view[0])
	// World per track: the thumb's travel stands for what the view can scroll. (At its share of the range that
	// is the range's length, taken as it is so the arithmetic stays exact.)
	const perTrack = thumbSize === axis.size ? axis.range[1] - axis.range[0] : (last - axis.range[0]) / (1 - thumbSize)
	return Math.min(axis.range[0] + start * perTrack, last)
}

/**
 * @description Where the view starts after a click on the track beside the thumb: a screen's length toward
 * the click, kept within the range.
 * @param axis - the axis now
 * @param at - where the track was clicked, 0–1 of the track
 * @param thumbStart - where the thumb is drawn (`thumbOf`), 0–1 of the track: a click before it pages back
 */
export function pagedViewStart(axis: ScrollAxis, at: number, thumbStart = axis.start): number {
	const length = axis.view[1] - axis.view[0]
	if (at < thumbStart) return Math.max(axis.view[0] - length, axis.range[0])
	return Math.min(axis.view[0] + length, axis.range[1] - length)
}

/** The camera with its view starting at `start` (world) along one axis, zoom kept (`0 - …`: never -0). */
export function cameraAt(camera: DrawingCamera, axis: 'horizontal' | 'vertical', start: number): DrawingCamera {
	return axis === 'horizontal' ? { ...camera, x: 0 - start * camera.zoom } : { ...camera, y: 0 - start * camera.zoom }
}
