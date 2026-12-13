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

import { inkPath, widthSourcesOf } from '@oxidian/drawing/ink'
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
	return pathPolygons(inkPath(stroke.points, { size: stroke.size, widthBy: widthSourcesOf(stroke), brush: stroke.brush ?? 'clean', seed: stroke.id }))
}
