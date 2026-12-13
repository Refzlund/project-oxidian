/*
	──────────────────────────────
	  Mermaid fishbones to shapes
	──────────────────────────────
	Turns an Ishikawa (fishbone, cause-and-effect) diagram into the canvas's own shapes: the effect in a
	box at the fish's head, a spine arrow into it, each main cause (a category) in a box at the end of a
	slanted bone, and the causes under it as text along that bone, each with a short line to it.

	→ KEY: Mermaid's syntax (v11.12.3+): `ishikawa-beta` or `ishikawa`, then the effect (on the header line
	  or the first line after it), then the causes, nested by indent; the first cause's indent is the
	  baseline, and a cause indented less than it is a top-level one. `fishbone` is taken as a header too.
	→ NOTE: categories alternate above and below the spine, in pairs sharing a column, as Mermaid draws
	  them. A cause's own causes are listed under it, indented, each joined to it by a line attached to
	  both, so they follow it when it's moved; the lines to the bones are free, so they keep their place.
*/

import type { Point } from './geometry'
import { fitText, fontSize, labelText, MermaidError, Shapes, sourceLines, type MeasureLabel, type MermaidResult, type Size } from './mermaid-common'

/** A cause (or the effect) as read: its text and what it's caused by. */
interface Cause {
	text: string
	/** The causes under it, in order. */
	causes: Cause[]
}

/** The diagram as read: the effect, and the main causes (categories) with theirs. */
interface Fishbone {
	effect: string
	categories: Cause[]
}

/** A header line, and the effect written on it if any. */
const header = /^(?:ishikawa(?:-beta)?|fishbone)(?:\s+(.*))?$/i

/**
 * Reads the code: the effect, then the causes nested by indent.
 * @throws MermaidError when the header is wrong or there's no effect.
 */
function readFishbone(source: string): Fishbone {
	const lines = sourceLines(source)
	const head = lines.length ? header.exec(lines[0].text) : null
	if (!head) throw new MermaidError('This doesn’t look like an Ishikawa diagram: it should start with “ishikawa-beta”.')
	const rest = lines.slice(1)
	const onHeader = head[1]?.trim()
	const effectLine = onHeader ? onHeader : rest.shift()?.text
	if (!effectLine) throw new MermaidError('This Ishikawa diagram has no effect (problem) to draw: write it on the line after “ishikawa-beta”.')

	const categories: Cause[] = []
	/** The causes open now, outermost first, each with the indent of its line. */
	const stack: { cause: Cause; indent: number }[] = []
	const baseline = rest[0]?.indent ?? 0
	for (const line of rest) {
		const cause: Cause = { text: labelText(line.text), causes: [] }
		const indent = Math.max(line.indent, baseline)
		while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop()
		if (stack.length) stack[stack.length - 1].cause.causes.push(cause)
		else categories.push(cause)
		stack.push({ cause, indent })
	}
	return { effect: labelText(effectLine), categories }
}


/*
	──────────────────────────────
	          The layout
	──────────────────────────────
	Each column holds one category above the spine and the next below it. A bone runs from its
	category's box to the spine, leaning towards the head by `lean` of its height. The causes are rows
	along the bone, top to bottom: a category's own causes end a `tick` short of the bone, joined to it
	by a level line; a cause's own causes are listed under it, each joined by a short level line to a
	line dropping from its parent's line (a small bone of its own).
*/

/** How far a bone leans towards the head, as a share of its height. */
const lean = 0.5
/** The gap between a category's own cause and the bone, bridged by its line. */
const tick = 28
/** Where a cause's own causes branch off its line: this far right of the cause's text. */
const dropAt = 12
/** The gap between a cause of a cause and the line it branches off. */
const subTick = 20
/** The font size of causes under causes. */
const smallFont = 14
/** Space between rows of causes along a bone. */
const rowGap = 6
/** Room along a bone before its first row and after its last. */
const bonePad = 18
/** The shortest bone. */
const shortestBone = 60
/** Space between columns, and between the last column and the head. */
const columnGap = 40

/** One row of causes along a bone. */
interface Row {
	cause: Cause
	/** Its row above, one level up, when it's a cause of a cause. */
	parent?: Row
	size: Size
}

/** A category's rows, in reading order: each cause followed by its own causes. */
function rowsOf(category: Cause, measure: MeasureLabel): Row[] {
	const rows: Row[] = []
	const visit = (cause: Cause, parent?: Row) => {
		const size = fitText(cause.text, measure, { w: 0, h: 0 }, { w: 6, h: 3 }, parent ? smallFont : fontSize)
		const row: Row = { cause, size, ...(parent ? { parent } : {}) }
		rows.push(row)
		for (const under of cause.causes) visit(under, row)
	}
	for (const cause of category.causes) visit(cause)
	return rows
}

/** How tall the rows of a bone are together, with the room at either end. */
const boneHeight = (rows: Row[]) => Math.max(shortestBone, rows.reduce((sum, row) => sum + row.size.h + rowGap, 0) + 2 * bonePad)

/** One bone: its category, the box it gets and its rows. */
interface Bone {
	category: Cause
	box: Size
	rows: Row[]
}

/** Where a row goes, from its bone's outer end (where the category's box is) and the top of its rows. */
interface RowPlace {
	/** The top of its text. */
	y: number
	/** The right edge of its text. */
	right: number
	/** Where its level line ends: on the bone, or on the line dropping from its parent's line. */
	reach: number
}

/**
 * Where each row of a bone goes, from the bone's outer end and the top of its rows.
 * @param height - The bone's height (all the bones on one side share it).
 * @param above - Whether the bone is above the spine (its rows start at the outer end) or below (at the spine).
 */
function rowPlaces(rows: Row[], height: number, above: boolean): Map<Row, RowPlace> {
	const places = new Map<Row, RowPlace>()
	let y = bonePad
	for (const row of rows) {
		const middle = y + row.size.h / 2
		let reach: number
		if (row.parent) reach = places.get(row.parent)!.right + dropAt
		else {
			// Above the spine the bone leans further the lower a row is; below it, the higher.
			const along = above ? middle / height : 1 - middle / height
			reach = along * height * lean
		}
		places.set(row, { y, right: reach - (row.parent ? subTick : tick), reach })
		y += row.size.h + rowGap
	}
	return places
}

/** How much room a bone needs left of its outer end, for its box and for the rows' text. */
function roomLeft(bone: Bone, height: number, above: boolean): number {
	const places = rowPlaces(bone.rows, height, above)
	return Math.max(bone.box.w / 2, ...bone.rows.map((row) => row.size.w - places.get(row)!.right))
}

/**
 * The canvas elements for an Ishikawa (fishbone) diagram: the effect at the head, the spine, a bone per
 * category with its box, and the causes as text along the bones.
 * @param at - Where the diagram's top-left corner goes.
 * @param measure - Measures labels, so boxes and rows fit their text.
 * @throws MermaidError when the code isn't an Ishikawa diagram or has no effect.
 * @example ishikawaToElements('ishikawa-beta\n  Blurry photo\n  Process\n    Out of focus', { x: 0, y: 0 }, measure, Math.random)
 */
export function ishikawaToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const fish = readFishbone(source)
	const shapes = new Shapes(random)

	const bones: Bone[] = fish.categories.map((category) => ({ category, box: fitText(category.text, measure, { w: 100, h: 40 }), rows: rowsOf(category, measure) }))
	const upper = bones.filter((_, i) => i % 2 === 0)
	const lower = bones.filter((_, i) => i % 2 === 1)
	const upperHeight = Math.max(shortestBone, ...upper.map((bone) => boneHeight(bone.rows)))
	const lowerHeight = Math.max(shortestBone, ...lower.map((bone) => boneHeight(bone.rows)))
	const upperBox = Math.max(0, ...upper.map((bone) => bone.box.h))
	const effectSize = fitText(fish.effect, measure, { w: 120, h: 56 }, { w: 20, h: 16 })
	// The spine's height, low enough that the effect's box, centred on it, doesn't stick out above.
	const spineY = Math.max(upperBox + upperHeight, effectSize.h / 2)
	const upperRows = spineY - upperHeight

	// Columns from the tail to the head: each bone's outer end, with room for its text on the left.
	let x = 0
	const columns = Array.from({ length: Math.ceil(bones.length / 2) }, (_, column) => {
		const pair = [upper[column], lower[column]]
		const left = Math.max(...pair.map((bone, side) => (bone ? roomLeft(bone, side === 0 ? upperHeight : lowerHeight, side === 0) : 0)))
		const leanWidth = Math.max(upper[column] ? upperHeight * lean : 0, lower[column] ? lowerHeight * lean : 0)
		const right = Math.max(...pair.map((bone) => (bone ? bone.box.w / 2 : 0)), leanWidth)
		const outer = x + left
		x = outer + right + columnGap
		return outer
	})
	const spineEnd = Math.max(x, 160)

	const effect = shapes.box('rectangle', { x: spineEnd, y: spineY - effectSize.h / 2, w: effectSize.w, h: effectSize.h }, fish.effect, { radius: 12, strokeWidth: 2 })
	shapes.path([{ x: 0, y: spineY }, { x: spineEnd, y: spineY }], { endHead: 'arrow', strokeWidth: 3 }, { end: effect })

	bones.forEach((bone, i) => {
		const above = i % 2 === 0
		const height = above ? upperHeight : lowerHeight
		const outer = columns[Math.floor(i / 2)]
		// The bone's outer end: below its box above the spine, above it below the spine.
		const outerY = above ? upperRows : spineY + lowerHeight
		const boxY = above ? upperRows - bone.box.h : outerY
		const box = shapes.box('rectangle', { x: outer - bone.box.w / 2, y: boxY, w: bone.box.w, h: bone.box.h }, bone.category.text, { radius: 8 })
		shapes.path([{ x: outer, y: outerY }, { x: outer + height * lean, y: spineY }], { strokeWidth: 2 }, { start: box })
		drawRows(shapes, bone.rows, rowPlaces(bone.rows, height, above), { x: outer, y: above ? upperRows : spineY })
	})

	return shapes.result(at, 'This Ishikawa diagram has nothing to draw.')
}

/**
 * Draws a bone's causes: each a right-aligned text with a level line from it to the bone (or to its
 * parent's drop line), and for a cause with causes of its own, a line dropping from its level line
 * past them. The level lines are attached to their text, so they follow it when it's moved.
 * @param origin - The bone's outer end across, and the top of its rows down.
 */
function drawRows(shapes: Shapes, rows: Row[], places: Map<Row, RowPlace>, origin: Point): void {
	const middleOf = (row: Row) => origin.y + places.get(row)!.y + row.size.h / 2
	for (const row of rows) {
		const place = places.get(row)!
		const rect = { x: origin.x + place.right - row.size.w, y: origin.y + place.y, w: row.size.w, h: row.size.h }
		const text = shapes.text(rect, row.cause.text, { align: 'right', ...(row.parent ? { fontSize: smallFont } : {}) })
		const middle = middleOf(row)
		shapes.path([{ x: rect.x + rect.w + 2, y: middle }, { x: origin.x + place.reach, y: middle }], { strokeWidth: row.parent ? 1 : 1.5 }, { start: text })
		const kids = rows.filter((other) => other.parent === row)
		if (!kids.length) continue
		const drop = origin.x + place.right + dropAt
		shapes.path([{ x: drop, y: middle }, { x: drop, y: middleOf(kids[kids.length - 1]) }], { strokeWidth: 1 })
	}
}
