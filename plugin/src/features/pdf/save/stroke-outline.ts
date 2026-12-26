/*
	──────────────────────────────
	   A stroke's outline, as points
	──────────────────────────────
	The copy fills a pen or highlighter stroke with the outline the drawing engine draws (`@oxidian/drawing`
	`inkPath`), so it looks the same on paper. `inkPath` gives SVG path data; a PDF appearance wants points.

	→ NOTE: `inkPath` writes each outline as `M first Q a mid b mid … Z`, where every `a`/`b` is an outline
	  point and every mid the halfway point to the next. All of them lie on the outline, so the polygon
	  through every coordinate pair is the outline, with its curves as short straight steps.
*/

import { inkPath } from '@oxidian/drawing/ink'
import { grainCover, inkOptionsOf, isLayered, isPencil, strokeLayers } from '../../drawings/stroke-ink'
import type { StrokeElement } from '@oxidian/drawing/model'

/** The polygons of SVG path data made of `M`, `L`, `Q`, `T` and `Z`: every coordinate pair, one polygon per `M`. */
export function pathPolygons(d: string): [number, number][][] {
	return d
		.split(/(?=M)/)
		.map((part) => {
			const numbers = part.match(/-?\d*\.?\d+(?:e-?\d+)?/gi)?.map(Number) ?? []
			const points: [number, number][] = []
			for (let i = 0; i + 1 < numbers.length; i += 2) points.push([numbers[i], numbers[i + 1]])
			return points
		})
		.filter((points) => points.length >= 3)
}

/**
 * A stroke's filled outline(s) in its own frame (that of its `points`), as `buildCopy` takes them
 * (`CopyDeps.strokeOutline`): the drawing engine's ink, with the stroke's own pen, width sources and brush.
 */
export function strokeOutline(stroke: StrokeElement): [number, number][][] {
	return pathPolygons(inkPath(stroke.points, inkOptionsOf(stroke)))
}

/**
 * The layers of a stroke that is drawn in some (a pencil's, one whose opacity follows the pen's pressure), as `buildCopy`
 * takes them (`CopyDeps.strokeShades`); none for one that's a single outline. A pencil's are as light as the paper's
 * grain makes them on the whole: the copy has no grain.
 */
export function strokeShades(stroke: StrokeElement): { outline: [number, number][][]; opacity: number }[] | null {
	if (!isLayered(stroke)) return null
	const cover = isPencil(stroke) ? grainCover() : 1
	return strokeLayers(stroke).map((layer) => ({ outline: pathPolygons(layer.d), opacity: layer.opacity * cover }))
}
