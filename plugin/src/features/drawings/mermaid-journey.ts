/*
	──────────────────────────────
	 Mermaid user journeys to shapes
	──────────────────────────────
	Reads a Mermaid `journey` into the canvas's own shapes: its title as text above, each section as a
	frame, its tasks as boxes in one row, left to right in the order written, and an attached arrow from
	each task to the next, across sections too.

	→ KEY: a task's box says what Mermaid draws around it: its name, a face and its score (🙂 above 3,
	  😐 at 3, 🙁 below, as Mermaid's faces), and its actors. Its fill runs from red (1) through yellow
	  (3) to green (5), so the mood of the journey reads at a glance, as Mermaid's rising and falling
	  faces do.
	→ NOTE: a task is `name: score: actor, actor`, split at its first two `:`; a task written before
	  any section is drawn outside every frame, first.
*/

import type { Point, Rect } from './geometry'
import { fontSize, labelText, MermaidError, plainLabel, quoteOf, Shapes, sourceLines, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { settingValue, wrappedLabel } from './mermaid-common'
import type { BoxElement } from './model'

/** One task of the journey. */
interface Task {
	/** Its name as written. */
	name: string
	/** Its score as written (a number unless the code was wrong). */
	score: number
	/** Who takes part, in the order written. */
	actors: string[]
	/** The section it's in, as an index into `Journey.sections`; none before the first section. */
	section?: number
}

/** A journey as read from the code. */
interface Journey {
	/** Its title as written, if it has one. */
	title?: string
	/** The sections' names as written, in order. */
	sections: string[]
	/** The tasks, in order. */
	tasks: Task[]
}

/**
 * Reads the journey's title, sections and tasks.
 * @param warnings - Gets a sentence for each line skipped and each score drawn otherwise than written.
 * @throws MermaidError when there's no task to draw.
 */
function readJourney(source: string, warnings: Set<string>): Journey {
	const journey: Journey = { sections: [], tasks: [] }
	for (const { text: written } of sourceLines(source).slice(1)) {
		const line = written.replace(/%%.*$/, '').trim()
		if (!line) continue
		const keyword = /^(title|section)\s+(.+)$/i.exec(line)
		if (keyword) {
			if (keyword[1].toLowerCase() === 'title') journey.title = keyword[2]
			else journey.sections.push(keyword[2])
			continue
		}
		// Accessibility text isn't drawn.
		if (/^acc(?:Title|Descr)\s*[:{]/i.test(line) || line === '}') continue
		const task = /^([^:]+):([^:]*)(?::(.*))?$/.exec(line)
		if (!task || !task[2].trim()) {
			warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(line)}.`)
			continue
		}
		const score = Number(task[2])
		if (Number.isNaN(score)) warnings.add('A task score that isn’t a number was drawn as 3, the middle of the scale.')
		else if (score < 1 || score > 5) warnings.add('Task scores outside 1 to 5 were coloured as the nearest end of the scale.')
		const actors = (task[3] ?? '')
			.split(',')
			.map((actor) => actor.trim())
			.filter(Boolean)
		const section = journey.sections.length - 1
		journey.tasks.push({ name: task[1].trim(), score: Number.isNaN(score) ? 3 : score, actors, ...(section >= 0 ? { section } : {}) })
	}
	journey.title ??= settingValue(source, 'title')
	if (!journey.tasks.length) throw new MermaidError('This user journey has no tasks to draw.')
	return journey
}

/*
	──────────────────────────────
	            Layout
	──────────────────────────────
*/

/** How wide a task's box is, unless one word in it is wider. */
const taskWidth = 160
/** Room inside a task's box around its text. */
const taskPad = { w: 12, h: 10 }
/** Space between neighbouring tasks, where the arrow from one to the next runs. */
const taskGap = 40
/** Space inside a frame around its tasks. */
const framePad = 16
/** Space kept above a frame for its name, which the canvas draws just above it. */
const frameLabel = 28
/** The fills at scores 1, 3 and 5 (red, yellow, green, light so black text reads on them); others are blends. */
const scoreStops = ['#f4a6a6', '#fbe7a1', '#a7e3b0']

/** A `#rrggbb` colour as its red, green and blue. */
const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))

/** The fill of a task with `score`: red at 1, yellow at 3, green at 5, blended in between (and held at the ends beyond them). */
function scoreFill(score: number): string {
	const along = (Math.min(5, Math.max(1, score)) - 1) / 2
	const lower = Math.min(1, Math.floor(along))
	const [from, to] = [channels(scoreStops[lower]), channels(scoreStops[lower + 1])]
	const mix = along - lower
	return `#${from.map((value, i) => Math.round(value + (to[i] - value) * mix).toString(16).padStart(2, '0')).join('')}`
}

/** Mermaid's face for a score: smiling above 3, straight at 3, sad below. */
const faceOf = (score: number) => (score > 3 ? '🙂' : score < 3 ? '🙁' : '😐')

/** A task's label: its name (wrapped to the box), its face and score, and its actors. */
function taskLabel(task: Task, measure: MeasureLabel): string {
	const inside = taskWidth - 2 * taskPad.w
	const lines = [wrappedLabel(task.name, inside, measure), `${faceOf(task.score)} ${task.score}`]
	if (task.actors.length) lines.push(wrappedLabel(task.actors.join(', '), inside, measure))
	return lines.join('\n')
}

/**
 * The canvas's shapes for Mermaid `journey` code: a title, sections as frames, tasks as boxes coloured
 * by score, each joined to the next by an attached arrow.
 * @param at - Where the journey's top-left corner goes.
 * @throws MermaidError when the code has no tasks.
 */
export function journeyToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const shapes = new Shapes(random)
	const journey = readJourney(source, shapes.warnings)

	let top = 0
	if (journey.title) {
		const title = plainLabel(labelText(journey.title))
		const size = measure(title, fontSize * 1.5)
		shapes.text({ x: 0, y: 0, w: Math.ceil(size.w), h: Math.ceil(size.h) }, title, { fontSize: fontSize * 1.5 })
		top = Math.ceil(size.h) + 24
	}

	const labels = journey.tasks.map((task) => taskLabel(task, measure))
	const sizes = labels.map((label) => measure(label, fontSize))
	// One row: every task as tall as the tallest, so the arrows between them run level.
	const rowHeight = Math.ceil(Math.max(...sizes.map((size) => size.h)) + 2 * taskPad.h)
	const rowTop = top + (journey.sections.length ? frameLabel + framePad : 0)

	// Sections in order, each with its tasks; the tasks before any section come first, unframed.
	const groups: { section?: number; tasks: number[] }[] = []
	if (journey.tasks.some((task) => task.section === undefined)) groups.push({ tasks: [] })
	journey.sections.forEach((_, section) => groups.push({ section, tasks: [] }))
	journey.tasks.forEach((task, index) => groups.find((group) => group.section === task.section)!.tasks.push(index))

	const boxes: BoxElement[] = []
	const frames: { rect: Rect; name: string }[] = []
	let x = 0
	for (const group of groups) {
		const framed = group.section !== undefined
		const start = x
		if (framed) x += framePad
		for (const index of group.tasks) {
			const w = Math.ceil(Math.max(taskWidth, sizes[index].w + 2 * taskPad.w))
			const task = journey.tasks[index]
			boxes.push(shapes.box('rectangle', { x, y: rowTop, w, h: rowHeight }, labels[index], { fill: scoreFill(task.score), radius: 8 }))
			x += w + taskGap
		}
		if (group.tasks.length) x -= taskGap
		if (framed) {
			const name = plainLabel(labelText(journey.sections[group.section!]))
			// A frame is at least as wide as its name, which is drawn along its top.
			x = Math.max(x + framePad, start + measure(name, fontSize).w + framePad)
			frames.push({ rect: { x: start, y: rowTop - framePad, w: x - start, h: rowHeight + 2 * framePad }, name })
		}
		x += taskGap
	}
	for (const frame of frames) shapes.frame(frame.rect, frame.name)
	for (let i = 1; i < boxes.length; i++) shapes.connect(boxes[i - 1], boxes[i], { endHead: 'arrow' })
	return shapes.result(at, 'This user journey has no tasks to draw.')
}
