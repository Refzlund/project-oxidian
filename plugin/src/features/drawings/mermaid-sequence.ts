/*
	──────────────────────────────
	 Mermaid sequence diagrams to shapes
	──────────────────────────────
	Reads `sequenceDiagram` code into the canvas's own elements: a box per participant at the top and the
	same box mirrored at the bottom (Mermaid's `mirrorActors`), joined by a dashed lifeline attached to
	both, and each message a free arrow at its own height between the lifelines.

	→ KEY: messages, dividers and self-message loops are FREE paths. The editor re-routes every attached
	  end onto its shape's outline after a paste, which would bend a message off its row; only the
	  lifelines are attached (their boxes are aligned, so re-routing keeps them vertical).
	→ KEY: columns are spread so every message label, note and self-message fits between the lifelines it
	  sits between (`spreadColumns`); rows are then walked top to bottom (`SequenceLayout`).
	→ NOTE: blocks (loop, alt, opt, par, critical, break, rect) become frames named "loop: text", their
	  else / and / option parts dashed dividers with a "[text]" label; participant `box` groups become
	  frames around their participants' whole columns. Frames are made last but handed back outer first.
	→ GOTCHA: a frame's name is drawn ABOVE its box by the editor, so room for it is left above each
	  named frame (`frameNameRoom`), or a nested frame's name would sit on its parent's row.
*/

import type { Point, Rect } from './geometry'
import { fitText, fontSize, labelText, MermaidError, plainLabel, quoteOf, Shapes, unwrappedLines, type MeasureLabel, type MermaidResult, type Size } from './mermaid-common'
import type { BoxElement, HeadType } from './model'

/*
	──────────────────────────────
	        What the code says
	──────────────────────────────
*/

/** How a message's line is drawn, from the arrow written between its participants. */
interface ArrowLook {
	/** Mermaid draws it dotted; the canvas draws it dashed. */
	dotted: boolean
	/** The head at the sender's end. */
	startHead: HeadType
	/** The head at the receiver's end. */
	endHead: HeadType
	/** What it stands in for that the canvas has no match for: a cross end, or half an arrowhead. */
	nearest?: 'cross' | 'half'
}

/** One participant (or actor): its column, in the order first mentioned. */
interface Participant {
	/** The name messages use for it. */
	id: string
	/** What its box shows (Markdown, escaped so it reads as written). */
	text: string
	/** An actor: drawn as a rounded (stadium) box. */
	actor: boolean
	/** Mermaid draws a symbol the canvas has no shape for (database, queue, boundary …): drawn as a box. */
	symbol: boolean
	/** The `box` group it was declared in, as an index into the groups. */
	group?: number
}

/** A `box … end` group of participants, drawn as a frame around their columns. */
interface ParticipantGroup {
	/** Its description, for the frame's name (may be empty). */
	name: string
	/** Its colour, as the canvas writes colours; none for transparent or a colour left out. */
	fill?: string
}

/** A message from one participant to another (or to itself). */
interface MessageEvent {
	kind: 'message'
	/** The sender's id. */
	from: string
	/** The receiver's id. */
	to: string
	/** How its line and heads are drawn. */
	look: ArrowLook
	/** Its label (Markdown, escaped), with its number in front when `autonumber` is on; may be empty. */
	text: string
	/** `+` after the arrow: the receiver is activated at this message. */
	activate: boolean
	/** `-` after the arrow: the sender is deactivated at this message. */
	deactivate: boolean
}

/** A note beside or over participants. */
interface NoteEvent {
	kind: 'note'
	/** Which side of its participant it sits on, or over them. */
	side: 'left' | 'right' | 'over'
	/** The participants' ids, one or two (over a span). */
	of: string[]
	/** Its text (Markdown, escaped). */
	text: string
}

/** `activate` / `deactivate` written as their own statement. */
interface ActivationEvent {
	kind: 'activation'
	/** The participant's id. */
	who: string
	/** Activated (true) or deactivated (false). */
	on: boolean
}

/** `create` / `destroy`: the participant's box comes in (or its lifeline ends) at its next message. */
interface LifeEvent {
	kind: 'create' | 'destroy'
	/** The participant's id. */
	who: string
}

/** A block opening (loop, alt, opt, par, critical, break, rect). */
interface OpenEvent {
	kind: 'open'
	/** The frame's name ("loop: Every minute"); empty for a highlighted `rect`. */
	name: string
	/** A `rect`'s colour, as the canvas writes colours. */
	fill?: string
}

/** A block's next part (else, and, option): a dashed divider with its label. */
interface DivideEvent {
	kind: 'divide'
	/** The divider's label ("[is well]", escaped); empty when the part has no text. */
	text: string
}

/** The innermost open block ends. */
interface CloseEvent {
	kind: 'close'
}

/** One thing the diagram draws, top to bottom. */
type SequenceEvent = MessageEvent | NoteEvent | ActivationEvent | LifeEvent | OpenEvent | DivideEvent | CloseEvent

/** A sequence diagram as read: participants in column order, and what happens, in order. */
interface SequenceScript {
	/** The participants by id, in the order of their columns. */
	participants: Map<string, Participant>
	/** The `box` groups, by index. */
	groups: ParticipantGroup[]
	/** What happens, top to bottom. */
	events: SequenceEvent[]
	/** The diagram's title (Markdown, escaped), when it has one. */
	title?: string
	/** Distinct sentences for the user about what was approximated or left out. */
	warnings: Set<string>
}

/*
	──────────────────────────────
	        Reading the code
	──────────────────────────────
*/

/**
 * Mermaid's message arrows (its lexer's list), and how each is drawn: `->>` a filled head, `-)` an open
 * one (async), `-x` a cross (a bar, the nearest end there is), the half arrowheads whole ones.
 */
const arrows: Record<string, ArrowLook> = {
	'->>': { dotted: false, startHead: 'none', endHead: 'triangle' },
	'-->>': { dotted: true, startHead: 'none', endHead: 'triangle' },
	'<<->>': { dotted: false, startHead: 'triangle', endHead: 'triangle' },
	'<<-->>': { dotted: true, startHead: 'triangle', endHead: 'triangle' },
	'->': { dotted: false, startHead: 'none', endHead: 'none' },
	'-->': { dotted: true, startHead: 'none', endHead: 'none' },
	'-x': { dotted: false, startHead: 'none', endHead: 'bar', nearest: 'cross' },
	'--x': { dotted: true, startHead: 'none', endHead: 'bar', nearest: 'cross' },
	'-)': { dotted: false, startHead: 'none', endHead: 'arrow' },
	'--)': { dotted: true, startHead: 'none', endHead: 'arrow' },
	'-|\\': { dotted: false, startHead: 'none', endHead: 'triangle', nearest: 'half' },
	'-|/': { dotted: false, startHead: 'none', endHead: 'triangle', nearest: 'half' },
	'--|\\': { dotted: true, startHead: 'none', endHead: 'triangle', nearest: 'half' },
	'--|/': { dotted: true, startHead: 'none', endHead: 'triangle', nearest: 'half' },
	'-\\\\': { dotted: false, startHead: 'none', endHead: 'arrow', nearest: 'half' },
	'-//': { dotted: false, startHead: 'none', endHead: 'arrow', nearest: 'half' },
	'--\\\\': { dotted: true, startHead: 'none', endHead: 'arrow', nearest: 'half' },
	'--//': { dotted: true, startHead: 'none', endHead: 'arrow', nearest: 'half' },
	'/|-': { dotted: false, startHead: 'triangle', endHead: 'none', nearest: 'half' },
	'\\|-': { dotted: false, startHead: 'triangle', endHead: 'none', nearest: 'half' },
	'/|--': { dotted: true, startHead: 'triangle', endHead: 'none', nearest: 'half' },
	'\\|--': { dotted: true, startHead: 'triangle', endHead: 'none', nearest: 'half' },
	'//-': { dotted: false, startHead: 'arrow', endHead: 'none', nearest: 'half' },
	'\\\\-': { dotted: false, startHead: 'arrow', endHead: 'none', nearest: 'half' },
	'//--': { dotted: true, startHead: 'arrow', endHead: 'none', nearest: 'half' },
	'\\\\--': { dotted: true, startHead: 'arrow', endHead: 'none', nearest: 'half' }
}

/** A participant's name in a message: no `+ < - > : , ;`, and not starting with `/ \ ( )` (Mermaid's rule). */
const actorName = String.raw`[^+<>:,;\-/\\()][^+<>:,;\-]*?`

/**
 * A message: sender, optional central-connection `()`, arrow (longest first, so `-->>` isn't read as
 * `->`), optional `+`/`-`, receiver, then `: text`. `x` in a cross arrow may be either case.
 */
const messagePattern = new RegExp(
	String.raw`^(${actorName})\s*(\(\))?\s*(${Object.keys(arrows)
		.sort((a, b) => b.length - a.length)
		.map((arrow) => arrow.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'))
		.join('|')})\s*(\(\))?\s*([+-]?)\s*(\(\))?\s*(${actorName})\s*(?::(.*))?$`,
	'is'
)

/** The CSS colour names, which a `box` line may start with (its description follows). */
const cssColourNames = new Set(
	(
		'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
		'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
		'darkgreen darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue ' +
		'darkslategray darkturquoise darkviolet deeppink deepskyblue dimgray dodgerblue firebrick floralwhite forestgreen ' +
		'fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow honeydew hotpink indianred indigo ivory khaki ' +
		'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray ' +
		'lightgreen lightpink lightsalmon lightseagreen lightskyblue lightslategray lightsteelblue lightyellow lime limegreen ' +
		'linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue ' +
		'mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace ' +
		'olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru ' +
		'pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell ' +
		'sienna silver skyblue slateblue slategray snow springgreen tan teal thistle turquoise violet wheat white whitesmoke ' +
		'yellow yellowgreen'
	).split(' ')
)

/** The sentence said when a colour written other than as `rgb()` / `rgba()` was left out. */
const colourLeftOut = 'Colours given by name or as hsl() were left out; only rgb() and rgba() colours were kept.'

/**
 * The code's statements: its lines (without a fence, front matter or directives), split at `;`, without
 * `%%` comments.
 * → NOTE: not the shared `statementsOf`: Mermaid's message text ends only at a line end or `;`, so a lone
 *   `"` must not join lines, and a character code's `;` (`#9829;`) must not split one.
 */
function statementsIn(source: string): string[] {
	return unwrappedLines(source).flatMap((line) => {
		if (line.trim().startsWith('%%')) return []
		const guarded = line.replace(/#(\w+);/g, '#$1\u0000').replace(/%%.*$/, '')
		return guarded
			.split(';')
			.map((part) => part.replace(/\u0000/g, ';').trim())
			.filter(Boolean)
	})
}

/** Text from the code as the canvas should show it: `<br>` and character codes read, Markdown escaped. */
const shown = (raw: string) => plainLabel(labelText(raw.replace(/^\s*(?:no)?wrap:/i, '')))

/** A frame's name without the characters frame names can't hold (they'd break links to the frame). */
const frameName = (text: string) => text.replace(/[|#^[\]]/g, '').replace(/\s+/g, ' ').trim()

/**
 * A CSS `rgb()` / `rgba()` colour as the canvas writes colours: `#rrggbb`, with `/percent` when see-through.
 * @returns Nothing for any other way of writing a colour.
 */
function canvasColour(css: string): string | undefined {
	const match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+%?)\s*)?\)$/i.exec(css.trim())
	if (!match) return undefined
	const hex = match
		.slice(1, 4)
		.map((part) => Math.max(0, Math.min(255, Math.round(Number(part)))).toString(16).padStart(2, '0'))
		.join('')
	const alpha = match[4] === undefined ? 1 : match[4].endsWith('%') ? Number.parseFloat(match[4]) / 100 : Number(match[4])
	const percent = Math.max(0, Math.round(alpha * 100))
	return percent >= 100 ? `#${hex}` : `#${hex}/${percent}`
}

/**
 * A `box` line's colour and description: a leading `rgb(…)`, `hsl(…)` or CSS colour name is its colour
 * (`transparent` none), the rest its description.
 * @param warnings - Gets a sentence when the colour can't be carried over.
 */
function readGroup(rest: string, warnings: Set<string>): ParticipantGroup {
	const functional = /^((?:rgba?|hsla?)\([^)]*\))\s*(.*)$/i.exec(rest)
	if (functional) {
		const fill = canvasColour(functional[1])
		if (!fill) warnings.add(colourLeftOut)
		return { name: frameName(labelText(functional[2])), ...(fill ? { fill } : {}) }
	}
	const [first, ...others] = rest.split(/\s+/)
	const word = first.toLowerCase()
	if (word === 'transparent') return { name: frameName(labelText(others.join(' '))) }
	if (cssColourNames.has(word.replace(/grey/g, 'gray'))) {
		warnings.add(colourLeftOut)
		return { name: frameName(labelText(others.join(' '))) }
	}
	return { name: frameName(labelText(rest)) }
}

/** A `participant` / `actor` declaration's parts. */
interface Declaration {
	/** The name messages use. */
	id: string
	/** What its box shows, when other than its id (`as …`, or `"alias"` in its settings). */
	alias?: string
	/** The `"type"` in its `@{ … }` settings (boundary, database, …). */
	type?: string
}

/**
 * Reads what follows `participant` / `actor`: `Alice`, `A as Alice`, `API@{ "type": "boundary" }` and
 * `API@{ "type": "boundary", "alias": "Inner" } as Outer` (the `as` alias wins, as in Mermaid).
 */
function readDeclaration(rest: string): Declaration {
	const settingsAt = rest.indexOf('@{')
	if (settingsAt >= 0) {
		const close = rest.indexOf('}', settingsAt)
		const settings = rest.slice(settingsAt + 2, close < 0 ? rest.length : close)
		const after = close < 0 ? '' : rest.slice(close + 1)
		const type = /"type"\s*:\s*"([^"]*)"/.exec(settings)?.[1]
		const alias = /^\s*as\s+(.+)$/is.exec(after)?.[1] ?? /"alias"\s*:\s*"([^"]*)"/.exec(settings)?.[1]
		return { id: rest.slice(0, settingsAt).trim(), ...(alias ? { alias } : {}), ...(type ? { type: type.toLowerCase() } : {}) }
	}
	const named = /^(.+?)\s+as\s+(.+)$/is.exec(rest)
	return named ? { id: named[1].trim(), alias: named[2] } : { id: rest.trim() }
}

/**
 * Reads sequence diagram code into its participants and events. A line that can't be read is skipped
 * with a warning.
 * @throws MermaidError when the code doesn't start with `sequenceDiagram`.
 */
function readSequence(source: string): SequenceScript {
	const statements = statementsIn(source)
	if (!statements.length || !/^sequenceDiagram\b/i.test(statements[0])) {
		throw new MermaidError('This doesn’t look like a Mermaid sequence diagram: it should start with “sequenceDiagram”.')
	}
	const script: SequenceScript = { participants: new Map(), groups: [], events: [], warnings: new Set() }
	const { participants, events, warnings } = script
	const header = statements[0].replace(/^sequenceDiagram\b/i, '').trim()
	const body = header ? [header, ...statements.slice(1)] : statements.slice(1)

	// What `end` closes: a participant group or a block, innermost last.
	const open: ('group' | 'block')[] = []
	let group: number | undefined
	let numbering: { next: number; step: number } | null = null
	let describing = false

	const ensure = (id: string): Participant => {
		let participant = participants.get(id)
		if (!participant) {
			participant = { id, text: shown(id), actor: false, symbol: false }
			participants.set(id, participant)
		}
		return participant
	}
	const declare = (keyword: string, rest: string) => {
		const declared = readDeclaration(rest)
		const participant = ensure(declared.id)
		if (declared.alias) participant.text = shown(declared.alias)
		participant.actor = declared.type ? declared.type === 'actor' : keyword.toLowerCase() === 'actor'
		participant.symbol = declared.type !== undefined && declared.type !== 'actor' && declared.type !== 'participant'
		if (group !== undefined) participant.group = group
		return participant
	}

	for (const statement of body) {
		let found: RegExpExecArray | null
		// The lines of a multi-line accessibility description (`accDescr { … }`), which draws nothing.
		if (describing) {
			if (statement.includes('}')) describing = false
			continue
		}
		if (/^accDescr\s*\{/i.test(statement)) {
			describing = !statement.includes('}')
			continue
		}
		if (/^(?:accTitle|accDescr)\s*:/i.test(statement)) continue
		if ((found = /^title(?:\s*:\s*|\s+)(.+)$/i.exec(statement))) {
			script.title = shown(found[1])
			continue
		}
		if ((found = /^autonumber(?:\s+(off)|\s+([\d.]+)(?:\s+([\d.]+))?)?\s*$/i.exec(statement))) {
			numbering = found[1] ? null : { next: found[2] ? Number(found[2]) : 1, step: found[3] ? Number(found[3]) : 1 }
			continue
		}
		if ((found = /^(create\s+)?(participant|actor)\s+(.+)$/is.exec(statement))) {
			const participant = declare(found[2], found[3])
			if (found[1]) events.push({ kind: 'create', who: participant.id })
			continue
		}
		if ((found = /^destroy\s+(.+)$/i.exec(statement))) {
			events.push({ kind: 'destroy', who: ensure(found[1].trim()).id })
			continue
		}
		if ((found = /^(activate|deactivate)\s+(.+)$/i.exec(statement))) {
			events.push({ kind: 'activation', who: ensure(found[2].trim()).id, on: found[1].toLowerCase() === 'activate' })
			continue
		}
		if ((found = /^note\s+(left\s+of|right\s+of|over)\s+([^:]+?)\s*:(.*)$/is.exec(statement))) {
			const of = found[2].split(',').map((id) => ensure(id.trim()).id)
			const side = found[1].toLowerCase().startsWith('left') ? 'left' : found[1].toLowerCase().startsWith('right') ? 'right' : 'over'
			events.push({ kind: 'note', side, of, text: shown(found[3]) })
			continue
		}
		if (/^(?:links?|properties|details)\s+[^:]+:/i.test(statement)) {
			warnings.add('Participant menus (link, links, properties, details) were left out.')
			continue
		}
		if ((found = /^box(?:\s+(.*))?$/is.exec(statement))) {
			group = script.groups.length
			script.groups.push(readGroup((found[1] ?? '').trim(), warnings))
			open.push('group')
			continue
		}
		if ((found = /^(loop|alt|opt|par_over|par|critical|break|rect)(?:\s+(.*))?$/is.exec(statement))) {
			const keyword = found[1].toLowerCase()
			if (keyword === 'rect') {
				const fill = canvasColour(found[2] ?? '')
				if (!fill) warnings.add(colourLeftOut)
				events.push({ kind: 'open', name: '', ...(fill ? { fill } : {}) })
			} else {
				const text = labelText(found[2] ?? '')
				events.push({ kind: 'open', name: frameName(text ? `${keyword === 'par_over' ? 'par' : keyword}: ${text}` : keyword) })
			}
			open.push('block')
			continue
		}
		if ((found = /^(else|and|option)(?:\s+(.*))?$/is.exec(statement))) {
			if (open[open.length - 1] !== 'block') {
				warnings.add('An “else”, “and” or “option” outside a block was skipped.')
				continue
			}
			const text = labelText(found[2] ?? '')
			events.push({ kind: 'divide', text: text ? plainLabel(`[${text}]`) : '' })
			continue
		}
		if (/^end$/i.test(statement)) {
			const closed = open.pop()
			if (closed === 'block') events.push({ kind: 'close' })
			else if (closed === 'group') group = undefined
			else warnings.add('An “end” with no block or box open was skipped.')
			continue
		}
		if ((found = messagePattern.exec(statement))) {
			const [, from, centralFrom, arrow, centralTo, sign, centralAfter, to, text = ''] = found
			const look = arrows[arrow.toLowerCase()]
			if (centralFrom || centralTo || centralAfter) warnings.add('Central connections (()) were drawn as ordinary messages.')
			if (look.nearest === 'cross') warnings.add('Cross ends (x) were drawn as bar ends.')
			if (look.nearest === 'half') warnings.add('Half arrowheads were drawn as whole ones.')
			let label = labelText(text.replace(/^\s*(?:no)?wrap:/i, ''))
			if (numbering) {
				label = label ? `${numbering.next}. ${label}` : `${numbering.next}.`
				numbering.next = Number((numbering.next + numbering.step).toFixed(2))
				warnings.add('Message numbers (autonumber) were written at the start of each message’s label.')
			}
			events.push({
				kind: 'message',
				from: ensure(from.trim()).id,
				to: ensure(to.trim()).id,
				look,
				text: plainLabel(label),
				activate: sign === '+',
				deactivate: sign === '-'
			})
			continue
		}
		warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
	}
	if (open.length) {
		warnings.add('A block or box wasn’t closed with “end”; it was closed at the end of the code.')
		for (const closed of open.reverse()) if (closed === 'block') events.push({ kind: 'close' })
	}
	if ([...participants.values()].some((participant) => participant.symbol)) {
		warnings.add('Participant symbols (databases, queues, boundaries and the like) were drawn as plain boxes.')
	}
	return script
}

/*
	──────────────────────────────
	           Columns
	──────────────────────────────
*/

/** The least room between two neighbouring participant boxes. */
const columnGap = 32
/** Room between a frame and what's in it, on each side. */
const framePad = 12
/** Room left above a named frame for its name, which the editor draws above the frame. */
const frameNameRoom = 24
/** Room around a message label, between it and the lifelines at either end. */
const labelRoom = 16
/** How far a self-message's loop reaches out from its lifeline, and how tall it is. */
const loop: Size = { w: 32, h: 20 }
/** Half an activation bar's width, and how far a stacked bar sits right of the one below it. */
const bar = { half: 5, step: 6 }
/** The least size of a participant's box. */
const leastBox: Size = { w: 100, h: 40 }

/** A note's box size for its text. */
const noteSize = (text: string, measure: MeasureLabel) => fitText(text, measure, { w: 60, h: 32 }, { w: 10, h: 8 })

/** The least distance between two lifelines, `from` left of `to` (column indexes). */
interface Spacing {
	from: number
	to: number
	least: number
}

/**
 * Where each column's lifeline goes, left to right from 0: each pair of neighbours at least their
 * boxes apart, and every message label, note and self-message given the room it needs. A span too
 * narrow is widened evenly across the gaps it covers, the shortest spans first, so a long message
 * doesn't push apart columns a short one already spaced.
 * @param boxes - Each column's box size, left to right.
 */
function spreadColumns(script: SequenceScript, boxes: Size[], measure: MeasureLabel): number[] {
	const order = [...script.participants.keys()]
	const column = new Map(order.map((id, index) => [id, index]))
	const groups = [...script.participants.values()].map((participant) => participant.group)
	const spacings: Spacing[] = []
	for (let i = 0; i + 1 < order.length; i++) {
		// Neighbours in different groups (or one in none) leave room for the two frames' edges between them.
		const apart = groups[i] !== groups[i + 1] && (groups[i] !== undefined || groups[i + 1] !== undefined)
		spacings.push({ from: i, to: i + 1, least: (boxes[i].w + boxes[i + 1].w) / 2 + columnGap + (apart ? 2 * framePad : 0) })
	}
	const activationRoom = 2 * (bar.half + bar.step)
	for (const event of script.events) {
		if (event.kind === 'message') {
			const from = column.get(event.from)!
			const to = column.get(event.to)!
			const label = event.text ? measure(event.text, fontSize).w : 0
			if (from === to) {
				if (from + 1 < order.length) spacings.push({ from, to: from + 1, least: loop.w + 8 + label + labelRoom + activationRoom })
				continue
			}
			spacings.push({ from: Math.min(from, to), to: Math.max(from, to), least: label + 2 * labelRoom + activationRoom })
		} else if (event.kind === 'note') {
			const columns = event.of.map((id) => column.get(id)!)
			const width = noteSize(event.text, measure).w
			const left = Math.min(...columns)
			const right = Math.max(...columns)
			if (event.side === 'right' && right + 1 < order.length) spacings.push({ from: right, to: right + 1, least: width + 2 * labelRoom })
			if (event.side === 'left' && left > 0) spacings.push({ from: left - 1, to: left, least: width + 2 * labelRoom })
			// A note over one participant keeps clear of its neighbours' lifelines.
			if (event.side === 'over' && left === right) {
				if (left > 0) spacings.push({ from: left - 1, to: left, least: width / 2 + labelRoom })
				if (left + 1 < order.length) spacings.push({ from: left, to: left + 1, least: width / 2 + labelRoom })
			}
		}
	}

	const gaps = order.slice(1).map(() => 0)
	for (const spacing of spacings.sort((a, b) => a.to - a.from - (b.to - b.from))) {
		let span = 0
		for (let i = spacing.from; i < spacing.to; i++) span += gaps[i]
		if (span >= spacing.least) continue
		const more = (spacing.least - span) / (spacing.to - spacing.from)
		for (let i = spacing.from; i < spacing.to; i++) gaps[i] += more
	}
	const xs = [0]
	for (const gap of gaps) xs.push(xs[xs.length - 1] + Math.ceil(gap))
	return xs
}

/*
	──────────────────────────────
	          Drawing it
	──────────────────────────────
*/

/** A frame to be made once all are known (so outer ones can be handed back first). */
interface FrameSpec {
	/** Where it comes in the drawing order: groups first, then blocks in the order they open. */
	order: number
	rect: Rect
	name: string
	fill?: string
}

/** A block whose `end` hasn't come yet. */
interface OpenBlock {
	/** Its frame's place in the drawing order. */
	order: number
	/** Its frame's name and colour. */
	name: string
	fill?: string
	/** Its frame's top edge. */
	top: number
	/** The left and right edges of what's in it so far (infinite while empty). */
	left: number
	right: number
	/** Its parts' dividers: their height and label. */
	dividers: { y: number; text: string }[]
}

/**
 * Walks a sequence diagram's events top to bottom, making each row's elements as it goes and keeping
 * what spans rows: activations, open blocks, participants created or destroyed part-way.
 */
class SequenceLayout {
	/** The top of the next row. */
	#cursor: number
	/** The height of the last message, where a separate `activate` / `deactivate` takes effect. */
	#lastMessage?: number
	/** Each participant's open activations, innermost last, by the height each began at. */
	#active = new Map<string, number[]>()
	#blocks: OpenBlock[] = []
	#frames: FrameSpec[] = []
	/** Each participant's top box (made at the top, or where it was created). */
	#tops = new Map<string, BoxElement>()
	/** Each destroyed participant's bottom box, where its lifeline ends. */
	#bottoms = new Map<string, BoxElement>()
	#creating = new Set<string>()
	#destroying = new Set<string>()
	/** The top edge of the frames around participant groups. */
	#groupTop: number
	/** The top row's top edge. */
	#topRow: number
	#blockCount = 0

	/**
	 * @param xs - Each participant's lifeline, by id.
	 * @param boxes - Each participant's box size, by id.
	 * @param height - The height shared by every participant's box.
	 * @param top - Where the diagram starts below its title.
	 */
	constructor(
		private readonly script: SequenceScript,
		private readonly xs: Map<string, number>,
		private readonly boxes: Map<string, Size>,
		private readonly height: number,
		private readonly measure: MeasureLabel,
		private readonly shapes: Shapes,
		top: number
	) {
		const named = script.groups.some((group) => group.name)
		this.#groupTop = top + (named ? frameNameRoom : 0)
		this.#topRow = script.groups.length ? this.#groupTop + framePad : top
		this.#cursor = this.#topRow + height + 20
		const created = new Set(script.events.flatMap((event) => (event.kind === 'create' ? [event.who] : [])))
		for (const id of script.participants.keys()) if (!created.has(id)) this.#tops.set(id, this.#participantBox(id, this.#topRow))
	}

	/** Lays out one event's row (or changes what later rows draw). */
	add(event: SequenceEvent): void {
		switch (event.kind) {
			case 'message':
				return this.#message(event)
			case 'note':
				return this.#note(event)
			case 'activation': {
				const at = this.#lastMessage ?? this.#cursor
				if (event.on) this.#activate(event.who, at)
				else this.#deactivate(event.who, at)
				return
			}
			case 'create':
				this.#creating.add(event.who)
				return
			case 'destroy':
				this.#destroying.add(event.who)
				return
			case 'open':
				return this.#open(event)
			case 'divide':
				return this.#divide(event)
			case 'close':
				return this.#close()
		}
	}

	/** Ends the diagram: open activations closed, the bottom row, lifelines, group frames and all frames made. */
	finish(): void {
		for (const [id, starts] of this.#active) while (starts.length) this.#deactivate(id, Math.max(this.#cursor - 8, starts[starts.length - 1]))
		const bottomRow = this.#cursor + 16
		for (const id of this.script.participants.keys()) {
			if (!this.#tops.has(id)) this.#tops.set(id, this.#participantBox(id, this.#topRow))
			if (!this.#bottoms.has(id)) this.#bottoms.set(id, this.#participantBox(id, bottomRow))
		}
		for (const id of this.script.participants.keys()) {
			const top = this.#tops.get(id)!
			const bottom = this.#bottoms.get(id)!
			const x = this.xs.get(id)!
			this.shapes.path(
				[
					{ x, y: top.y + top.h },
					{ x, y: bottom.y }
				],
				{ strokeStyle: 'dashed' },
				{ start: top, end: bottom }
			)
		}
		this.script.groups.forEach((group, index) => {
			const members = [...this.script.participants.values()].filter((participant) => participant.group === index)
			if (!members.length) return
			const left = Math.min(...members.map((member) => this.#tops.get(member.id)!.x))
			const right = Math.max(...members.map((member) => this.#tops.get(member.id)!.x + this.#tops.get(member.id)!.w))
			const rect = { x: left - framePad, y: this.#groupTop, w: right - left + 2 * framePad, h: bottomRow + this.height + framePad - this.#groupTop }
			this.#frames.push({ order: index - this.script.groups.length, rect, name: group.name, ...(group.fill ? { fill: group.fill } : {}) })
		})
		for (const frame of this.#frames.sort((a, b) => a.order - b.order)) {
			this.shapes.frame(frame.rect, frame.name, frame.fill ? { fill: frame.fill } : {})
		}
	}

	/** A participant's box, centred on its lifeline, its top at `y`. */
	#participantBox(id: string, y: number): BoxElement {
		const participant = this.script.participants.get(id)!
		const size = this.boxes.get(id)!
		const rect = { x: this.xs.get(id)! - size.w / 2, y, w: size.w, h: this.height }
		return this.shapes.box('rectangle', rect, participant.text, participant.actor ? { radius: 999 } : {})
	}

	/**
	 * Where a message meets a participant's lifeline: on the edge of its innermost activation bar, on the
	 * side facing the other end (`side` -1 left, 1 right).
	 */
	#edge(id: string, side: number): number {
		const x = this.xs.get(id)!
		const depth = this.#active.get(id)?.length ?? 0
		return depth ? x + (depth - 1) * bar.step + side * bar.half : x
	}

	/** Widens every open block to hold what spans `left` to `right`. */
	#include(left: number, right: number): void {
		for (const block of this.#blocks) {
			block.left = Math.min(block.left, left)
			block.right = Math.max(block.right, right)
		}
	}

	/** A message's row: its arrow (or loop, to itself), label, and what it creates, activates and destroys. */
	#message(event: MessageEvent): void {
		const label = event.text ? this.measure(event.text, fontSize) : { w: 0, h: 0 }
		const look = {
			startHead: event.look.startHead,
			endHead: event.look.endHead,
			...(event.look.dotted ? { strokeStyle: 'dashed' as const } : {})
		}
		const created = [event.from, event.to].filter((id) => this.#creating.has(id))
		let y: number
		if (event.from === event.to) {
			y = this.#cursor + 6 + Math.max(0, (label.h - loop.h) / 2)
			this.#make(created, y + loop.h / 2)
			if (event.activate) this.#activate(event.to, y)
			const x = this.#edge(event.from, 1)
			this.shapes.path(
				[
					{ x, y },
					{ x: x + loop.w, y },
					{ x: x + loop.w, y: y + loop.h },
					{ x, y: y + loop.h }
				],
				look
			)
			if (event.text) this.shapes.text({ x: x + loop.w + 8, y: y + loop.h / 2 - label.h / 2, w: label.w, h: label.h }, event.text)
			this.#include(x, x + loop.w + 8 + label.w)
			this.#cursor = y + Math.max(loop.h, label.h / 2 + loop.h / 2) + 12
		} else {
			const createdHeight = created.length ? this.height : 0
			y = this.#cursor + Math.max(label.h / 2, createdHeight / 2, 6) + 6
			this.#make(created, y)
			if (event.activate) this.#activate(event.to, y)
			const side = Math.sign(this.xs.get(event.to)! - this.xs.get(event.from)!)
			const end = (id: string, facing: number) => {
				const box = created.includes(id) ? this.#tops.get(id) : undefined
				return box ? box.x + box.w / 2 + (facing * box.w) / 2 : this.#edge(id, facing)
			}
			const from = end(event.from, side)
			const to = end(event.to, -side)
			this.shapes.path(
				[
					{ x: from, y },
					{ x: to, y }
				],
				{ ...look, ...(event.text ? { text: event.text } : {}) }
			)
			this.#include(Math.min(from, to), Math.max(from, to))
			this.#cursor = y + Math.max(label.h / 2, createdHeight / 2, 6) + 10
		}
		if (event.deactivate) this.#deactivate(event.from, y)
		this.#lastMessage = y
		for (const id of [event.from, event.to]) {
			if (!this.#destroying.has(id)) continue
			this.#destroying.delete(id)
			const starts = this.#active.get(id) ?? []
			while (starts.length) this.#deactivate(id, y)
			const box = this.#participantBox(id, this.#cursor + 4)
			this.#bottoms.set(id, box)
			this.#include(box.x, box.x + box.w)
			this.#cursor = box.y + box.h + 12
		}
	}

	/** Makes the boxes of participants created at this row, centred on the row's height `y`. */
	#make(ids: string[], y: number): void {
		for (const id of ids) {
			this.#creating.delete(id)
			const box = this.#participantBox(id, y - this.height / 2)
			this.#tops.set(id, box)
			this.#include(box.x, box.x + box.w)
		}
	}

	/** A note's row: a box beside its participant, or over one or two. */
	#note(event: NoteEvent): void {
		const size = noteSize(event.text, this.measure)
		const xs = event.of.map((id) => this.xs.get(id)!)
		const left = Math.min(...xs)
		const right = Math.max(...xs)
		let x: number
		let w = size.w
		if (event.side === 'right') x = right + labelRoom
		else if (event.side === 'left') x = left - labelRoom - w
		else {
			// Over two or more, it reaches a little past the outer lifelines; over one, it's centred on it.
			if (right > left) w = Math.max(w, right - left + 48)
			x = (left + right) / 2 - w / 2
		}
		const y = this.#cursor + 6
		this.shapes.box('rectangle', { x, y, w, h: size.h }, event.text, { fill: 'yellow/20' })
		this.#include(x, x + w)
		this.#cursor = y + size.h + 10
	}

	/** Opens an activation for `id` at height `y`. */
	#activate(id: string, y: number): void {
		const starts = this.#active.get(id) ?? []
		starts.push(y)
		this.#active.set(id, starts)
	}

	/** Ends `id`'s innermost activation at height `y`, making its bar. */
	#deactivate(id: string, y: number): void {
		const start = this.#active.get(id)?.pop()
		if (start === undefined) {
			this.script.warnings.add('A “deactivate” for a participant that wasn’t active was skipped.')
			return
		}
		const level = this.#active.get(id)!.length
		const x = this.xs.get(id)! + level * bar.step - bar.half
		this.shapes.box('rectangle', { x, y: start, w: 2 * bar.half, h: Math.max(16, y - start) }, '', { fill: 'muted/30' })
	}

	/** A block's start: room for its frame's name, then its frame's top edge. */
	#open(event: OpenEvent): void {
		this.#cursor += 6 + (event.name ? frameNameRoom : 0)
		this.#blocks.push({
			order: this.#blockCount++,
			name: event.name,
			...(event.fill ? { fill: event.fill } : {}),
			top: this.#cursor,
			left: Infinity,
			right: -Infinity,
			dividers: []
		})
		this.#cursor += 8
	}

	/** A block's next part: a divider (made with the frame, once its width is known) and its label's room. */
	#divide(event: DivideEvent): void {
		const block = this.#blocks[this.#blocks.length - 1]
		this.#cursor += 6
		block.dividers.push({ y: this.#cursor, text: event.text })
		this.#cursor += (event.text ? this.measure(event.text, fontSize).h : 0) + 8
	}

	/** A block's end: its frame around what's in it, its dividers across it, and the frame kept for its parent. */
	#close(): void {
		const block = this.#blocks.pop()!
		this.#cursor += 8
		if (block.left > block.right) {
			// (An empty block: a frame round the first lifeline.)
			const first = this.xs.values().next().value ?? 0
			block.left = first - 40
			block.right = first + 40
		}
		const labels = block.dividers.map((divider) => (divider.text ? this.measure(divider.text, fontSize) : { w: 0, h: 0 }))
		const least = Math.max(0, ...labels.map((label) => label.w + 16))
		const w = Math.max(block.right - block.left + 2 * framePad, least)
		const rect = { x: block.left - framePad, y: block.top, w, h: this.#cursor - block.top }
		this.#frames.push({ order: block.order, rect, name: block.name, ...(block.fill ? { fill: block.fill } : {}) })
		block.dividers.forEach((divider, index) => {
			this.shapes.path(
				[
					{ x: rect.x, y: divider.y },
					{ x: rect.x + rect.w, y: divider.y }
				],
				{ strokeStyle: 'dashed' }
			)
			if (divider.text) this.shapes.text({ x: rect.x + 8, y: divider.y + 4, ...labels[index] }, divider.text)
		})
		this.#include(rect.x, rect.x + rect.w)
		this.#cursor += 8
	}
}

/**
 * The canvas elements for Mermaid `sequenceDiagram` code: participant boxes mirrored top and bottom and
 * joined by lifelines, messages as arrows at their own heights, notes, activation bars, and frames for
 * blocks and participant groups.
 * @param at - Where the diagram's top-left corner goes.
 * @param measure - Measures labels, so boxes fit their text and columns their messages.
 * @throws MermaidError when the code isn't a sequence diagram, or has no participants.
 */
export function sequenceToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const script = readSequence(source)
	const empty = 'This sequence diagram has no participants to draw.'
	if (!script.participants.size) throw new MermaidError(empty)
	const shapes = new Shapes(random)

	const ids = [...script.participants.keys()]
	const boxes = ids.map((id) => fitText(script.participants.get(id)!.text, measure, leastBox))
	const height = Math.max(...boxes.map((box) => box.h))
	const xs = spreadColumns(script, boxes, measure)
	const title = script.title ? measure(script.title, fontSize) : undefined
	const layout = new SequenceLayout(
		script,
		new Map(ids.map((id, index) => [id, xs[index]])),
		new Map(ids.map((id, index) => [id, boxes[index]])),
		height,
		measure,
		shapes,
		title ? title.h + 16 : 0
	)
	for (const event of script.events) layout.add(event)
	layout.finish()

	// Everything moved right so the leftmost edge is at 0 (notes and loops can reach left of the first lifeline).
	const all = [...shapes.frames, ...shapes.boxes, ...shapes.lines]
	const left = Math.min(...all.map((el) => el.x))
	const right = Math.max(...all.map((el) => el.x + el.w))
	for (const el of all) el.x -= left
	if (script.title && title) shapes.text({ x: (right - left - title.w) / 2, y: 0, w: title.w, h: title.h }, script.title)
	return shapes.result(at, empty, script.warnings)
}
