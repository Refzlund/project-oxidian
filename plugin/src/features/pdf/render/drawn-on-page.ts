import { addPath, isUpright, type Outline, type Shapes } from '../core/drawn-shapes'
import type { UserPoint, UserRect } from '../core/types'
import { pictureRects, walkOperations, type Matrix, type Ops } from './pictures'

/*
	What a page draws besides its text, from its operator list (PDF.js's drawing operations), each as a box. What may be
	letters: its pictures and stencils, the shapes `core/drawn-shapes.ts` can't tell are a table's, and the PDF's own
	annotations. A copy asks the same of the PDF's own content (`write/cut-through.ts`).

	→ GOTCHA: how PDF.js hands over a path changed with its versions. What this doesn't recognise counts as anywhere on
	  the page, never as nothing: a page is looked at in vain then, and no letter is taken for known.
*/

/** How a path's steps are written in the numbers PDF.js has for it (its `DrawOPS`), each before its points. */
const steps = { moveTo: 0, lineTo: 1, curveTo: 2, closePath: 3 }

/** A path's outlines in user space; null when it isn't written as this knows it. */
function outlinesOf(path: ArrayLike<number>, [a, b, c, d, e, f]: Matrix): Outline[] | null {
	const outlines: Outline[] = []
	for (let i = 0; i < path.length; ) {
		const step = path[i++]
		if (step === steps.closePath) continue
		const count = step === steps.curveTo ? 3 : step === steps.moveTo || step === steps.lineTo ? 1 : 0
		if (!count || i + count * 2 > path.length) return null
		const points: UserPoint[] = []
		for (; points.length < count; i += 2) points.push({ x: a * path[i] + c * path[i + 1] + e, y: b * path[i] + d * path[i + 1] + f })
		const outline = outlines.at(-1)
		if (step === steps.moveTo || !outline) outlines.push({ points, curved: step === steps.curveTo })
		else {
			outline.points.push(...points)
			outline.curved ||= step === steps.curveTo
		}
	}
	return outlines
}

/** How much a transformation makes a line thicker, at most. */
const widest = ([a, b, c, d]: Matrix) => Math.max(Math.hypot(a, b), Math.hypot(c, d))

/**
 * Where a page draws something besides its text (see the file's notes).
 * @param ops - `pdfjsLib.OPS`, so the numbers come from the running PDF.js.
 * @param whole - the page's own box
 */
export function drawnOnPage(fnArray: readonly number[], argsArray: readonly unknown[], ops: Ops, whole: UserRect): Shapes {
	const isOne = (...names: string[]) => {
		const numbers = new Set(names.map((name) => ops[name]).filter((number) => number !== undefined))
		return (fn: number) => numbers.has(fn)
	}
	const [paints, fills, strokes] = [isOne('stroke', 'closeStroke', 'fill', 'eoFill', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke'), isOne('fill', 'eoFill', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke'), isOne('stroke', 'closeStroke', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke')]
	const setsColour = isOne('setFillRGBColor', 'setFillGray', 'setFillCMYKColor', 'setFillColor', 'setFillTransparent')
	const showsText = isOne('showText', 'showSpacedText', 'nextLineShowText', 'nextLineSetSpacingShowText')
	// (Where these are is `pictureRects`' to say.)
	const known = isOne('paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject', 'paintImageXObjectRepeat', 'paintInlineImageXObjectGroup')
	const other = isOne('paintImageMaskXObjectGroup', 'paintImageMaskXObjectRepeat', 'paintSolidColorImageMask', 'shadingFill', 'rawFillPath')

	const found: Shapes = { letters: pictureRects(fnArray, argsArray, ops, true), plain: [] }
	/** What `save` puts by of this. */
	let state = { line: 1, patterned: false, clipShaped: false, masked: false }
	const saved: (typeof state)[] = []
	/** Whether an annotation is being drawn: all of it is within its box. */
	let annotation = false
	/** Whether the next path is clipped by, and whether text was shown that what comes after its block is. */
	let [clips, textClips] = [false, false]
	let textMode = 0
	walkOperations(fnArray, argsArray, ops, (fn, args, ctm) => {
		if (fn === ops.save || fn === ops.paintFormXObjectBegin) saved.push({ ...state })
		else if (fn === ops.restore || fn === ops.paintFormXObjectEnd) state = saved.pop() ?? state
		else if (fn === ops.setLineWidth) state.line = Number(args[0]) || 0
		else if (fn === ops.setGState) for (const [key, value] of (args[0] ?? []) as [string, unknown][]) {
				if (key === 'LW') state.line = Number(value) || 0
				if (key === 'SMask') state.masked = !!value
			}
		if (fn === ops.setFillColorN) state.patterned = true
		else if (setsColour(fn)) state.patterned = false
		if (fn === ops.clip || fn === ops.eoClip) clips = true
		else if (fn === ops.setTextRenderingMode) textMode = Number(args[0]) || 0
		else if (showsText(fn)) textClips ||= textMode >= 4
		else if (fn === ops.endText) {
			state.clipShaped ||= textClips
			textClips = false
		}
		if (fn === ops.beginAnnotation) {
			annotation = true
			found.letters.push(isBox(args[1]) ? (Array.from(args[1]) as UserRect) : whole)
		} else if (fn === ops.endAnnotation) annotation = false
		if (annotation || known(fn)) return
		if (other(fn)) found.letters.push(whole)
		if (fn !== ops.constructPath) return

		const [paint, data, box] = args as [unknown, unknown, unknown]
		// (Written as older ones do, its painting is an operation of its own.)
		if (typeof paint !== 'number') return void found.letters.push(whole)
		const path = Array.isArray(data) && data.length === 1 && ArrayBuffer.isView(data[0]) ? (data[0] as unknown as ArrayLike<number>) : null
		const outlines = path && outlinesOf(path, ctm)
		if (paints(paint) && isBox(box)) {
			if (outlines) addPath(found, outlines, { fill: fills(paint), line: strokes(paint) ? Math.max(state.line, 0.5) * widest(ctm) : 0, shaped: state.clipShaped || state.masked || (fills(paint) && state.patterned) })
			else found.letters.push(whole)
		}
		// (Painted first: what comes after it is clipped by it.)
		if (clips && isBox(box)) state.clipShaped ||= outlines?.length !== 1 || outlines[0].curved || !isUpright(outlines[0].points)
		clips = false
	})
	return found
}

/** Whether a value is four numbers. */
const isBox = (value: unknown): value is ArrayLike<number> => (Array.isArray(value) || ArrayBuffer.isView(value)) && (value as unknown as ArrayLike<number>).length === 4
