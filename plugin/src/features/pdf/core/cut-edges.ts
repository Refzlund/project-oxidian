import { channels, endsAt, middle, near, scaleOf, sides, stripPast, type DrawnPage, type Side } from './drawn-page'
import { isLine, isOneOfMany, longestBar } from './drawn-shapes'
import type { UserRect } from './types'

/*
	──────────────────────────────
	   Whether a person has to look
	──────────────────────────────
	What a part moved from a page was cut through is taken along with a mark on it (`beside-parts.ts`), as far as that can
	be found, and that can be wrong: then a word marked for redaction can still be read beside the part's old place. So a
	person is asked to look at the page whenever something was cut there: when there's ink on both sides of the edge a mark
	ends at. Pure: a copy asks as it's written (`write/cut-through.ts`), the view as a mark is made (`view/area-marks.ts`).

	→ KEY: all this gets is the page as it's drawn, before anything is removed, and where the marks and the parts end. It's
	  told nothing the search goes by: not where the PDF has text, nor what its shapes are, nor what was found and removed.
	  Keep it so, or what's wrong there silences its own warning. Letters that went whole are named too: they were cut.
	→ NOTE: two things are told from the pixels alone and not said: a shaded area that goes on straight across, and a ruled
	  line by itself. Lines side by side may be a bar code, or a 1 and an l.
*/

/** How far apart the colours of two pixels are when something is drawn there (0–255): more where the paper is speckled. */
const drawnApart = { least: 12, most: 48, noise: 6 }

/** About how far along an edge the paper has one colour (points). */
const nearby = 18

/** The thickest a line is that may lie along the edge, or cross another (points). */
const thickest = 2

/** How wide one colour is, along the edge and across it, that's a shaded area (points): a table's lowest rows. It's as long as `longestBar` one way, or it may be a stroke of a title's letter. */
const shade = { wide: 11, deep: 12 }

/** How far apart what's on both sides of the edge may be and still be one letter's (points): between the dots of a printed figure, or the bars of a display's. */
const letterGap = 1

/** How far short of a part's edge a mark may stop and still leave some of what it's on beside the part (points), where that goes on through the edge. */
const farShort = 12

/**
 * Whether a person has to look at the page parts were moved from, because of marks on it that end at their edges.
 * @param pixels - the page, or as much of it as reaches past the marks
 * @param parts - the places parts were taken from
 */
export function hasToBeSeen(pixels: DrawnPage, parts: readonly UserRect[], marks: readonly UserRect[]): boolean {
	return marks.some((mark) => parts.some((part) => sides.some((side) => goesOnPast(pixels, mark, part, side))))
}

/** Whether something at a mark's edge goes on past a part's edge there. */
function goesOnPast(pixels: DrawnPage, mark: UserRect, part: UserRect, side: Side): boolean {
	const beyond = endsAt(mark, part, side, farShort)
	if (beyond === null) return false
	const edge = new Edge(pixels, mark, side)
	const cut = edge.crossing().letters
	if (beyond >= 0) return cut.length > 0
	if (beyond >= -near) {
		// (Stopping a little short: what the mark leaves in the part counts as well, and what begins past the mark.)
		const whole: UserRect = [...mark]
		whole[side] = part[side]
		return cut.length > 0 || new Edge(pixels, whole, side).crossing().letters.length > 0
	}
	return edge.goOn(cut, Math.ceil(-beyond * scaleOf(pixels)) + 2)
}

/**
 * What crosses the edge a mark ends at: letters, or what may be; only what plainly is none (a shaded area, a ruled line); or
 * nothing.
 */
export function whatCrosses(pixels: DrawnPage, mark: UserRect, side: Side): 'letters' | 'plain' | 'nothing' {
	const { letters, plain } = new Edge(pixels, mark, side).crossing()
	return letters.length ? 'letters' : plain.length ? 'plain' : 'nothing'
}

/** Pixels side by side along an edge that have ink in a row, and go on in the rows beside it. */
interface Run {
	start: number
	/** After its last one. */
	end: number
	row: number
}

/** A row of pixels along an edge. */
interface Row {
	/** Where each is in the page's data. */
	at: Uint32Array
	/** The colour the row mostly has around each, a channel at a time. */
	usual: Uint8Array[]
	/** How different each is from that. */
	ink: Uint8Array
}

/** How much of what's around it a colour still has to be to count as the usual one. */
const stillUsual = 0.4

/**
 * The colour a row mostly has around each of its pixels. One stays the usual one as long as much of the row has it: where
 * about half is ink (a bar code, a pattern), it isn't by turns the one and the other, each pixel as usual as the next.
 * @param row - its channels' values
 * @param around - how many pixels on both sides are looked at
 * @param apart - how different two colours have to be to be two
 */
function usualAlong(row: readonly Uint8Array[], around: number, apart: number): Uint8Array[] {
	const { length } = row[0]
	const found = row.map(() => new Uint8Array(length))
	const counts = row.map(() => new Uint32Array(256))
	const usual = [0, 0, 0]
	const isUsual = (i: number) => channels.every((c) => Math.abs(row[c][i] - usual[c]) <= apart)
	let [size, same] = [0, 0]
	const add = (i: number, times: 1 | -1) => {
		for (const c of channels) counts[c][row[c][i]] += times
		size += times
		if (isUsual(i)) same += times
	}
	for (let i = 0; i < Math.min(around, length); i++) add(i, 1)
	for (let i = 0; i < length; i++) {
		if (i + around < length) add(i + around, 1)
		if (i > around) add(i - around - 1, -1)
		if (!i || same < size * stillUsual) {
			for (const c of channels) {
				let seen = counts[c][0]
				for (usual[c] = 0; seen * 2 <= size && usual[c] < 255; ) seen += counts[c][++usual[c]]
			}
			same = 0
			for (let k = Math.max(0, i - around); k <= Math.min(length - 1, i + around); k++) if (isUsual(k)) same++
			// (It became usual where it began, a shaded row's edge, not only here.)
			for (let k = i - 1; k >= 0 && isUsual(k); k--) for (const c of channels) found[c][k] = usual[c]
		}
		for (const c of channels) found[c][i] = usual[c]
	}
	return found
}

/** What's drawn along an edge a mark ends at, a row of pixels at a time: those before 0 the mark takes, the rest it leaves. */
class Edge {
	readonly #scale: number
	/** How many rows there are past the edge, and before it. */
	readonly #past: number
	readonly #before: number
	/** Which pixels along the edge are looked at, 0 where the mark begins: some beside it too. */
	readonly #from: number
	readonly #length: number
	/** The mark's own. */
	readonly #own: number
	readonly #place: (row: number, along: number) => { x: number; y: number }
	readonly #rows = new Map<number, Row>()
	/** How different a pixel has to be from the paper to be ink. */
	readonly #apart: number

	constructor(
		private readonly pixels: DrawnPage,
		mark: UserRect,
		side: Side
	) {
		const { width, height, data } = pixels
		this.#scale = scaleOf(pixels)
		const strip = stripPast(pixels, mark, side, Infinity)
		const [across, along] = side % 2 ? [height, width] : [width, height]
		const { x, y } = strip.place(0, 0)
		const [begins, more] = [side % 2 ? x : y, Math.round(nearby * this.#scale)]
		this.#place = strip.place
		this.#past = strip.rows
		this.#before = across - strip.rows
		this.#own = strip.length
		this.#from = -Math.min(begins, more)
		this.#length = Math.max(0, Math.min(along - begins, strip.length + more) - this.#from)

		// (How speckled it is there, by the green, which carries most of the light.)
		const steps = new Uint32Array(256)
		let count = 0
		for (let row = Math.max(-8, -this.#before); row < Math.min(8, this.#past); row++) {
			const at = this.#places(row)
			for (let i = 1; i < at.length; i++) steps[Math.abs(data[at[i] + 1] - data[at[i - 1] + 1])]++
			count += Math.max(0, at.length - 1)
		}
		let step = 0
		for (let seen = steps[0]; seen * 2 <= count && step < 255; ) seen += steps[++step]
		this.#apart = Math.min(drawnApart.most, Math.max(drawnApart.least, step * drawnApart.noise))
	}

	/** Where a row's pixels are in the page's data. */
	#places(row: number): Uint32Array {
		const at = new Uint32Array(this.#length)
		for (let i = 0; i < at.length; i++) {
			const { x, y } = this.#place(row, this.#from + i)
			at[i] = (y * this.pixels.width + x) * 4
		}
		return at
	}

	/** A row of it, the last one there is for those off the page. */
	#row(number: number): Row {
		const row = Math.min(this.#past - 1, Math.max(-this.#before, number))
		const known = this.#rows.get(row)
		if (known) return known
		const { data } = this.pixels
		const at = this.#places(row)
		const values = channels.map((c) => {
			const channel = new Uint8Array(at.length)
			for (let i = 0; i < at.length; i++) channel[i] = data[at[i] + c]
			return channel
		})
		const usual = usualAlong(values, Math.round(nearby * this.#scale), this.#apart)
		const ink = new Uint8Array(at.length)
		for (let i = 0; i < at.length; i++) for (const c of channels) ink[i] = Math.max(ink[i], Math.abs(values[c][i] - usual[c][i]))
		const made = { at, usual, ink }
		this.#rows.set(row, made)
		return made
	}

	/** Whether a row, at a pixel along it, is in a line lying along the edge: what crosses it can't be seen there. */
	#isInLine(row: number, along: number): boolean {
		const thin = Math.ceil(thickest * this.#scale) + 1
		const here = this.#row(row).usual
		return [-thin, thin].every((away) => {
			const there = this.#row(row + away).usual
			return channels.some((c) => Math.abs(here[c][along] - there[c][along]) > this.#apart)
		})
	}

	/** The first row from one on that isn't in such a line. */
	#rowFrom(start: number, onwards: 1 | -1, along: number): number {
		const thin = Math.ceil(thickest * this.#scale) + 1
		let row = start
		while (Math.abs(row - start) <= thin && this.#isInLine(row, along)) row += onwards
		return row
	}

	/** Whether a row has ink in or right beside a run, as far as `room` pixels from it. */
	#hasInk(row: number, { start, end }: Run, room: number): boolean {
		if (row >= this.#past || row < -this.#before) return false
		const { ink } = this.#row(row)
		for (let i = Math.max(0, start - room); i < Math.min(ink.length, end + room); i++) if (ink[i] > this.#apart) return true
		return false
	}

	/** What crosses the edge where the mark is: what may be letters, and what plainly is none. */
	crossing(): { letters: Run[]; plain: Run[] } {
		const found: { letters: Run[]; plain: Run[] } = { letters: [], plain: [] }
		if (this.#past < 2) return found
		const first = Int32Array.from({ length: this.#length }, (_, along) => this.#rowFrom(0, 1, along))
		const inked: Run[] = []
		const crossing = new Set<Run>()
		// (The edge may be right in a gap of a letter.)
		const gaps = Math.round(letterGap * this.#scale)
		for (let gap = 0; gap <= gaps; gap++) {
			const isInk = (along: number) => this.#row(first[along] + gap).ink[along] > this.#apart
			for (let start = 0, end = 0; start < this.#length; start = end + 1) {
				end = start
				while (end < this.#length && isInk(end)) end++
				if (end === start) continue
				const centre = (start + end - 1) >> 1
				const run: Run = { start, end, row: first[centre] + gap }
				const last = this.#rowFrom(-1, -1, centre)
				// (Slanted, it goes on beside where it was; and a row further out, or nobody could read what's left.)
				const isBefore = Array.from({ length: gaps - gap + 1 }, (_, more) => last - more).some((row) => this.#hasInk(row, run, run.row - row))
				if (isBefore && this.#hasInk(run.row + 1, run, 1) && !this.#isSpeck(run)) crossing.add(run)
				inked.push(run)
			}
		}

		// (What's on a shaded area, or a ruled line along its side, is told by itself.)
		const told = (run: Run) => {
			const onShade = this.#onShade(run)
			return onShade && [{ run, isShade: true }, ...onShade.map((other) => ({ run: other, isShade: false }))]
		}
		const each = this.#together(inked).flatMap((runs) => {
			const cross = runs.filter((run) => crossing.has(run))
			return cross.length ? (told({ ...cross[0], start: runs[0].start, end: runs.at(-1)!.end }) ?? cross.flatMap((run) => told(run) ?? [{ run, isShade: false }])) : []
		})
		const lines = each.filter(({ run, isShade }) => !isShade && this.#thick(run) < shade.wide).map(({ run }) => (run.start + run.end) / 2 / this.#scale)
		const isMarked = (run: Run) => run.start + this.#from < this.#own && run.end + this.#from > 0
		const areas: Run[] = []
		for (const { run, isShade } of each) {
			const isPlain = isShade || this.#isRule(run, lines)
			if (isPlain && this.#thick(run) > thickest) areas.push(run)
			if (isMarked(run)) (isPlain ? found.plain : found.letters).push(run)
		}
		// (Between two pieces of one shaded area may be a white letter on it.)
		areas.sort((a, b) => a.start - b.start)
		for (const [i, { end, row }] of areas.entries()) {
			const between: Run = { start: end, end: areas[i + 1]?.start ?? end, row }
			if (between.end > end && this.#thick(between) < shade.wide && isMarked(between) && !this.#isRule(between, lines)) found.letters.push(between)
		}
		return found
	}

	/**
	 * Whether a run is only a speckle of a shade so light that most of it can't be told from the paper: right beside it is that
	 * shade, and it's hardly another colour. (A letter's stroke is, from what it's on.)
	 */
	#isSpeck({ start, end, row }: Run): boolean {
		const room = Math.round(letterGap * this.#scale)
		if (end - start > room) return false
		const { usual } = this.#row(row)
		const [colour, more] = [this.#colour(row, (start + end - 1) >> 1), room * 3]
		return [start - more, end].some((from) => {
			if (from < 0 || from + more > this.#length) return false
			const beside = channels.map((c) => middle(Uint8Array.from({ length: more }, (_, i) => this.#colour(row, from + i)[c])))
			return channels.every((c) => Math.abs(beside[c] - usual[c][start]) <= this.#apart * 1.25 && Math.abs(beside[c] - colour[c]) <= this.#apart)
		})
	}

	/** Runs of one row with hardly anything between them: on speckled paper, one light shade may be in pieces. */
	#together(runs: readonly Run[]): Run[][] {
		const groups: Run[][] = []
		for (const run of runs) {
			const before = groups.at(-1)?.at(-1)
			if (before?.row === run.row && run.start > before.end && run.start - before.end <= letterGap * this.#scale) groups.at(-1)!.push(run)
			else groups.push([run])
		}
		return groups
	}

	/** Whether some of the runs go on through the rows past the edge, as many as told, without a gap. */
	goOn(runs: readonly Run[], rows: number): boolean {
		let reached = new Uint8Array(this.#length)
		for (const { start, end } of runs) reached.fill(1, start, end)
		for (let row = 0; row < rows; row++) {
			if (!reached.includes(1) || row >= this.#past) return false
			const { ink } = this.#row(row)
			const next = new Uint8Array(this.#length)
			for (let i = 0; i < reached.length; i++) if (reached[i] && this.#isInLine(row, i)) next[i] = 1
			for (let start = 0, end = 0; start < ink.length; start = end + 1) {
				end = start
				while (end < ink.length && ink[end] > this.#apart) end++
				if (end > start && reached.subarray(Math.max(0, start - 1), end + 1).includes(1)) next.fill(1, start, end)
			}
			reached = next
		}
		return reached.includes(1)
	}

	/** How thick a run is, in points. (Its sides are soft: a pixel of them isn't counted.) */
	#thick({ start, end }: Run): number {
		return Math.max(0, end - start - 1) / this.#scale
	}

	/** How different the colour of a pixel in a row is from one. */
	#difference(row: number, along: number, colour: readonly number[]): number {
		const at = this.#row(row).at[along]
		return Math.max(...channels.map((c) => Math.abs(this.pixels.data[at + c] - colour[c])))
	}

	/** The colour of a pixel in a row. */
	#colour(row: number, along: number): number[] {
		const at = this.#row(row).at[along]
		return channels.map((c) => this.pixels.data[at + c])
	}

	/** How far something goes on both ways across the edge from a row, in points: what crosses it may be as thick as a line. */
	#goesFar(row: number, isSame: (row: number) => boolean): number {
		const way = (onwards: 1 | -1, end: number) => {
			let same = row
			for (let each = row; each !== end && Math.abs(each - same) <= thickest * this.#scale; each += onwards) if (isSame(each)) same = each
			return Math.abs(same - row)
		}
		return (way(1, this.#past) + way(-1, -this.#before - 1) + 1) / this.#scale
	}

	/** Whether a run is a ruled line by itself: its middle has one colour far across the edge, and no other is beside it. */
	#isRule(run: Run, lines: readonly number[]): boolean {
		const centre = (run.start + run.end - 1) >> 1
		const colour = this.#colour(run.row, centre)
		const beside = [run.start - 3, run.end + 2].filter((along) => along >= 0 && along < this.#length)
		const contrast = Math.max(0, ...beside.map((along) => this.#difference(run.row, along, colour)))
		const length = this.#goesFar(run.row, (row) => this.#difference(row, centre, colour) < contrast / 2)
		const thick = this.#thick(run)
		if (length < longestBar && (thick > thickest || !isLine(length, thick))) return false
		return !isOneOfMany((run.start + run.end) / 2 / this.#scale, length, lines)
	}

	/**
	 * What of a run has another colour than the shaded area it's of, one that goes on straight across: wide and far, whatever is
	 * written on it further on. Null when it's of none.
	 */
	#onShade(run: Run): Run[] | null {
		const thick = this.#thick(run)
		if (thick < shade.wide) return null
		const [start, end] = [run.start + 2, run.end - 2]
		const colour = channels.map((c) => {
			const { at } = this.#row(run.row)
			return Uint8Array.from({ length: end - start }, (_, i) => this.pixels.data[at[start + i] + c]).sort()[(end - start) >> 1]
		})
		const share = (row: number) => {
			let same = 0
			for (let i = start; i < end; i++) if (this.#difference(row, i, colour) <= this.#apart) same++
			return same / (end - start)
		}
		// (Nor is the paper between letters one.)
		const { usual } = this.#row(run.row)
		const centre = (start + end) >> 1
		if (share(run.row) < 0.5 || channels.every((c) => Math.abs(usual[c][centre] - colour[c]) <= this.#apart / 2)) return null
		// (One that goes on past what's looked at is longer than can be told. And there's some of it over and under any word on it.)
		const isLong = thick >= longestBar || (thick >= nearby && (run.start === 0 || run.end === this.#length))
		if (this.#goesFar(run.row, (row) => share(row) >= 0.2) < (isLong ? shade.deep : longestBar)) return null

		const others: Run[] = []
		for (let from = start, to = start; from < end; from = to + 1) {
			to = from
			while (to < end && this.#difference(run.row, to, colour) > this.#apart) to++
			if (to > from) others.push({ start: from, end: to, row: run.row })
		}
		return others
	}
}
