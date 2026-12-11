/*
	──────────────────────────────
	          SVG shapes
	──────────────────────────────
	Path data for the marks, from d3-shape, in pixel coordinates the layout has already worked out.
	Nothing here knows about series or colours.
*/

import {
	arc,
	area,
	line,
	pie,
	symbol,
	symbolCircle,
	symbolCross,
	symbolDiamond,
	symbolSquare,
	symbolStar,
	symbolTriangle,
	symbolWye,
	type SymbolType
} from 'd3-shape'

/** A point on screen; `null` is a gap the line breaks at. */
export type PlotPoint = { x: number; y: number } | null

/**
 * A line through points, broken at gaps.
 * @returns SVG path data (`''` when there is nothing to draw)
 */
export function linePath(points: PlotPoint[]): string {
	return (
		line<PlotPoint>()
			.defined((p) => p !== null)
			.x((p) => p!.x)
			.y((p) => p!.y)(points) ?? ''
	)
}

/** One column of an area: its top `y1` over its bottom `y0`; `null` is a gap. */
export type AreaPoint = { x: number; y0: number; y1: number } | null

/**
 * The filled region between each point's bottom and top, broken at gaps.
 * @returns SVG path data (`''` when there is nothing to draw)
 */
export function areaPath(points: AreaPoint[]): string {
	return (
		area<AreaPoint>()
			.defined((p) => p !== null)
			.x((p) => p!.x)
			.y0((p) => p!.y0)
			.y1((p) => p!.y1)(points) ?? ''
	)
}

/** Where one slice of a pie starts and ends, in radians clockwise from 12 o'clock. */
export interface PieAngle {
	/** The caller's key for the slice (the data row). */
	index: number
	value: number
	startAngle: number
	endAngle: number
}

/**
 * Slice angles for values, in the order given (not sorted by size, so slices follow the data).
 * @param values - positive values with their keys
 */
export function pieAngles(values: { index: number; value: number }[]): PieAngle[] {
	const arcs = pie<{ index: number; value: number }>()
		.sort(null)
		.value((v) => v.value)(values)
	return arcs.map((a) => ({ index: a.data.index, value: a.data.value, startAngle: a.startAngle, endAngle: a.endAngle }))
}

/**
 * A slice's outline, centred on (0, 0).
 * @param inner - the hole's radius (0 for a pie)
 * @param outer - the slice's radius
 */
export function arcPath(angle: PieAngle, inner: number, outer: number): string {
	return arc<PieAngle>().innerRadius(inner).outerRadius(outer).padAngle(0)(angle) ?? ''
}

/**
 * The middle of a slice, centred on (0, 0): where its label goes.
 * @param inner - the hole's radius (0 for a pie)
 * @param outer - the slice's radius
 */
export function arcCentroid(angle: PieAngle, inner: number, outer: number): [number, number] {
	return arc<PieAngle>().innerRadius(inner).outerRadius(outer).centroid(angle)
}

/** Point marker shapes, one per series in turn, so lines differ by more than colour. */
const symbols: SymbolType[] = [symbolCircle, symbolSquare, symbolTriangle, symbolDiamond, symbolCross, symbolStar, symbolWye]

/**
 * A series' point marker, centred on (0, 0).
 * @param series - the series' position; the shape repeats after seven series
 * @param size - the marker's area in px²
 */
export function markerPath(series: number, size: number): string {
	return symbol(symbols[((series % symbols.length) + symbols.length) % symbols.length], size)() ?? ''
}
