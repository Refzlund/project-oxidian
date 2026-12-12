/*
	──────────────────────────────
	   Mermaid timelines to shapes
	──────────────────────────────
	Reads a Mermaid `timeline` into the canvas's own shapes: its time periods as boxes in a row (in a
	column for `timeline TD`), each period's events as boxes stacked after it and joined to it by
	attached lines, its sections as frames around their periods, and an axis arrow through the periods.

	→ KEY: a period's colour is its section's (or, with no sections, its own, as Mermaid's "multicolor"
	  default; `disableMulticolor: true` in the settings makes them all one colour). Its events share it.
	→ NOTE: a period line is `period : event : event`, events split where a `:` is followed by a blank
	  (so `10:30` stays whole); a line starting with `:` adds events to the period above it.
	→ GOTCHA: the axis is a FREE arrow (attached to nothing): it must keep its exact line through the
	  periods, and it crosses frames, so it isn't inside any one of them.
*/

import type { Point, Rect } from './geometry'
import { fontSize, labelText, MermaidError, plainLabel, quoteOf, settingValue, Shapes, sourceLines, wrappedLabel, type MeasureLabel, type MermaidResult } from './mermaid-common'

/*
	──────────────────────────────
	        Reading the code
	──────────────────────────────
*/

/** Which way a timeline runs: periods left to right (Mermaid's default), or top down. */
type TimelineDirection = 'LR' | 'TD'

/** One time period and what happened in it. */
interface Period {
	/** Its label as written. */
	text: string
	/** Its events' labels as written, first to last. */
	events: string[]
	/** The section it's in, as an index into `Timeline.sections`; none before the first section. */
	section?: number
}

/** A timeline as read from the code. */
interface Timeline {
	/** From the header line: `timeline TD` runs top down, anything else left to right. */
	direction: TimelineDirection
	/** Its title as written, if it has one. */
	title?: string
	/** The sections' names as written, in order. */
	sections: string[]
	/** The time periods, in order. */
	periods: Period[]
}

/** A line of code without a `%%` comment after it. */
const withoutComment = (line: string) => line.replace(/%%.*$/, '').trim()

/**
 * The events written after a period (or on a line of their own): the text after its first `:`, split
 * at each `:` followed by a blank, as Mermaid splits them.
 * @param rest - The line from its first `:` on.
 */
function eventsOf(rest: string): string[] {
	return rest
		.slice(1)
		.split(/:(?=\s)/)
		.map((event) => event.trim())
		.filter(Boolean)
}

/**
 * Reads the timeline's title, sections, periods and events.
 * @param warnings - Gets a sentence for each line skipped.
 * @throws MermaidError when there's no time period to draw.
 */
function readTimeline(source: string, warnings: Set<string>): Timeline {
	const [header, ...lines] = sourceLines(source)
	const timeline: Timeline = { direction: /\bTD\b/i.test(header?.text ?? '') ? 'TD' : 'LR', sections: [], periods: [] }
	for (const { text: written } of lines) {
		const line = withoutComment(written)
		if (!line) continue
		const keyword = /^(title|section)(?:\s+(.*))?$/i.exec(line)
		if (keyword && keyword[2]) {
			if (keyword[1].toLowerCase() === 'title') timeline.title = keyword[2]
			else timeline.sections.push(keyword[2])
			continue
		}
		// Accessibility text isn't drawn.
		if (/^acc(?:Title|Descr)\s*[:{]/i.test(line) || line === '}') continue
		const colon = line.indexOf(':')
		const last = timeline.periods[timeline.periods.length - 1]
		if (colon === 0 && last) {
			last.events.push(...eventsOf(line))
			continue
		}
		if (colon === 0 || keyword) {
			warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(line)}.`)
			continue
		}
		const text = (colon < 0 ? line : line.slice(0, colon)).trim()
		const section = timeline.sections.length - 1
		timeline.periods.push({ text, events: colon < 0 ? [] : eventsOf(line.slice(colon)), ...(section >= 0 ? { section } : {}) })
	}
	timeline.title ??= settingValue(source, 'title')
	if (!timeline.periods.length) throw new MermaidError('This timeline has no time periods to draw.')
	return timeline
}

/*
	──────────────────────────────
	            Layout
	──────────────────────────────
*/

/** How wide a period's or an event's box is, unless one word in it is wider. */
const boxWidth = 180
/** Room inside a box around its text. */
const boxPad = { w: 12, h: 10 }
/** The shortest a box is. */
const leastHeight = 44
/** Space between a period's box and its first event, the axis running through the middle of it. */
const axisGap = 56
/** Space between one event and the next, and between neighbouring periods. */
const gap = 24
/** Space inside a frame around what's in it. */
const framePad = 16
/** Space kept above a frame for its name, which the canvas draws just above it. */
const frameLabel = 28
/** Space between neighbouring frames (or a frame and the periods outside any). */
const frameGap = 32

/** Fills for sections (or periods, with no sections), cycled through: light, so black text reads on them. */
const fills = ['#cfe2ff', '#ffe5b4', '#d3f4dc', '#f8d7da', '#e5dbff', '#cdeff0', '#fff1b8', '#fbdcef']
/** The fill of periods written before the first section. */
const looseFill = '#e9ecef'

/** A label with the size of the box it needs. */
interface Sized {
	/** Markdown, wrapped to the box's width. */
	text: string
	/** The box's size: the standard width (or a long word's), and as tall as the text. */
	w: number
	h: number
}

/** A period's label and events, sized, and the fill they share. */
interface SizedPeriod {
	period: Sized
	/** Its events, first to last. */
	events: Sized[]
	/** Its section's colour (or its own), which its events share. */
	fill: string
	/** As `Period.section`. */
	section?: number
}

/** A label wrapped to a box's width, and that box's size (wider only when one word is). */
function sized(raw: string, measure: MeasureLabel): Sized {
	const text = wrappedLabel(raw, boxWidth - 2 * boxPad.w, measure)
	const label = measure(text, fontSize)
	return { text, w: Math.ceil(Math.max(boxWidth, label.w + 2 * boxPad.w)), h: Math.ceil(Math.max(leastHeight, label.h + 2 * boxPad.h)) }
}

/** The periods in runs that share a section (the periods before the first section are a run with none). */
function runsOf(periods: SizedPeriod[]): SizedPeriod[][] {
	const runs: SizedPeriod[][] = []
	for (const period of periods) {
		const last = runs[runs.length - 1]
		if (last && last[0].section === period.section) last.push(period)
		else runs.push([period])
	}
	return runs
}

/** The settled places of one period's boxes, before they're made. */
interface PlacedPeriod {
	/** The period placed, with its labels. */
	source: SizedPeriod
	/** Where its own box goes. */
	period: Rect
	/** Where its events' boxes go, first to last. */
	events: Rect[]
}

/**
 * Places a left-to-right timeline: periods in a row (each as tall as the tallest), events stacked under
 * their period, a frame around each section's run.
 * @param top - Where the periods' frames start (room for a title is above it).
 * @returns The places, the frames (by run) and the axis's line.
 */
function placeAcross(runs: SizedPeriod[][], names: string[], top: number, measure: MeasureLabel): Placed {
	const hasFrames = runs.some((run) => run[0].section !== undefined)
	const rowTop = top + (hasFrames ? frameLabel + framePad : 0)
	const periodHeight = Math.max(...runs.flat().map((p) => p.period.h))
	const placed: PlacedPeriod[] = []
	const frames: { rect: Rect; name: string }[] = []
	let x = 0
	for (const run of runs) {
		const framed = run[0].section !== undefined
		const start = x
		if (framed) x += framePad
		for (const source of run) {
			const w = Math.max(source.period.w, ...source.events.map((e) => e.w))
			const period = { x, y: rowTop, w, h: periodHeight }
			let y = rowTop + periodHeight + axisGap
			const events = source.events.map((event) => {
				const rect = { x, y, w, h: event.h }
				y += event.h + gap
				return rect
			})
			placed.push({ source, period, events })
			x += w + gap
		}
		x -= gap
		if (framed) {
			const name = names[run[0].section!]
			// A frame is at least as wide as its name, which is drawn along its top.
			x = Math.max(x + framePad, start + measure(name, fontSize).w + framePad)
			frames.push({ rect: { x: start, y: rowTop - framePad, w: x - start, h: 0 }, name })
		}
		x += frameGap
	}
	const bottom = Math.max(...placed.map((p) => (p.events.length ? p.events[p.events.length - 1].y + p.events[p.events.length - 1].h : p.period.y + p.period.h)))
	// Every frame reaches as low as the lowest event, so the sections read as one band.
	for (const frame of frames) frame.rect.h = bottom + framePad - frame.rect.y
	const axisY = rowTop + periodHeight + axisGap / 2
	const right = x - frameGap + gap
	return { placed, frames, axis: [{ x: 0, y: axisY }, { x: right, y: axisY }] }
}

/**
 * Places a top-down timeline: periods in a column (each as wide as the widest), each one's events in a
 * row to its right, every box in a row as tall as the row's tallest, a frame around each section's run.
 * @param top - Where the periods' frames start (room for a title is above it).
 */
function placeDown(runs: SizedPeriod[][], names: string[], top: number, measure: MeasureLabel): Placed {
	const hasFrames = runs.some((run) => run[0].section !== undefined)
	const left = hasFrames ? framePad : 0
	const periodWidth = Math.max(...runs.flat().map((p) => p.period.w))
	const placed: PlacedPeriod[] = []
	const frames: { rect: Rect; name: string }[] = []
	let y = top
	for (const run of runs) {
		const framed = run[0].section !== undefined
		if (hasFrames) y += frameLabel
		const start = y
		if (framed) y += framePad
		for (const source of run) {
			const h = Math.max(source.period.h, ...source.events.map((e) => e.h))
			const period = { x: left, y, w: periodWidth, h }
			let x = left + periodWidth + axisGap
			const events = source.events.map((event) => {
				const rect = { x, y, w: event.w, h }
				x += event.w + gap
				return rect
			})
			placed.push({ source, period, events })
			y += h + gap
		}
		y -= gap
		if (framed) {
			y += framePad
			frames.push({ rect: { x: 0, y: start, w: 0, h: y - start }, name: names[run[0].section!] })
		}
		y += frameGap
	}
	const right = Math.max(...placed.map((p) => (p.events.length ? p.events[p.events.length - 1].x + p.events[p.events.length - 1].w : p.period.x + p.period.w)))
	// Every frame reaches as far right as the longest row, and is at least as wide as its name.
	const frameWidth = Math.max(right + framePad, ...frames.map((f) => measure(f.name, fontSize).w + framePad))
	for (const frame of frames) frame.rect.w = frameWidth
	const axisX = left + periodWidth + axisGap / 2
	const start = Math.min(placed[0].period.y, ...frames.map((frame) => frame.rect.y))
	const bottom = y - frameGap + gap
	return { placed, frames, axis: [{ x: axisX, y: start }, { x: axisX, y: bottom }] }
}

/** Where everything of a timeline goes. */
interface Placed {
	/** Every period's boxes, in order. */
	placed: PlacedPeriod[]
	/** One frame for each section that has periods, in order. */
	frames: { rect: Rect; name: string }[]
	/** The axis arrow's two points, start to end. */
	axis: Point[]
}

/**
 * The canvas's shapes for Mermaid `timeline` code: periods with their events, sections as frames, and
 * an axis arrow.
 * @param at - Where the timeline's top-left corner goes.
 * @throws MermaidError when the code has no time periods.
 */
export function timelineToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const shapes = new Shapes(random)
	const timeline = readTimeline(source, shapes.warnings)
	const oneColour = settingValue(source, 'disableMulticolor') === 'true'
	const sizedPeriods: SizedPeriod[] = timeline.periods.map((period, index) => {
		let fill = fills[(period.section ?? index) % fills.length]
		if (oneColour) fill = fills[0]
		else if (period.section === undefined && timeline.sections.length) fill = looseFill
		return { period: sized(period.text, measure), events: period.events.map((event) => sized(event, measure)), fill, ...(period.section !== undefined ? { section: period.section } : {}) }
	})

	let top = 0
	if (timeline.title) {
		const title = plainLabel(labelText(timeline.title))
		const size = measure(title, fontSize * 1.5)
		shapes.text({ x: 0, y: 0, w: Math.ceil(size.w), h: Math.ceil(size.h) }, title, { fontSize: fontSize * 1.5 })
		top = Math.ceil(size.h) + 24
	}

	const runs = runsOf(sizedPeriods)
	const place = timeline.direction === 'TD' ? placeDown : placeAcross
	const { placed, frames, axis } = place(runs, timeline.sections, top, measure)
	for (const frame of frames) shapes.frame(frame.rect, plainLabel(labelText(frame.name)))
	shapes.path(axis, { endHead: 'arrow', strokeWidth: 2 })
	for (const { source: period, period: rect, events } of placed) {
		let previous = shapes.box('rectangle', rect, period.period.text, { fill: period.fill, radius: 8 })
		events.forEach((eventRect, index) => {
			const event = shapes.box('rectangle', eventRect, period.events[index].text, { fill: period.fill, radius: 8 })
			shapes.connect(previous, event)
			previous = event
		})
	}
	return shapes.result(at, 'This timeline has no time periods to draw.')
}
