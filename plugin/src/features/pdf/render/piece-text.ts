import { applyMatrix, type Matrix } from '../core/coords'
import { coversOriginal, pieceMatrix, sourceOf, type PieceAnnotation, type PieceSource } from '../core/pieces'
import type { Annotation, PageNumber, UserRect } from '../core/types'
import { coverRects, type PageEdges, type PageText } from './page-text'
import { isTextItem, type TextContent } from './pdfjs-types'
import { letterSpans } from './text-fit'

/*
	──────────────────────────────
	   The text of moved parts
	──────────────────────────────
	Where parts of the pages were moved (`core/pieces.ts`), a page's text as it is SHOWN isn't the PDF's: words whose
	original is covered are no longer there, and a piece's words are where the piece is. This makes the shown text from
	the PDF's own, in the same form (PDF.js's text content, and its characters' edges), so the text layer, selecting,
	find and highlights read it as they read any page's.

	→ KEY: decided a character at a time (a letter as people see it, `letterSpans`), by its middle: one in a piece's
	  source is in the piece, and gone from its old place when that is covered. So a rectangle drawn a little into the
	  next line takes none of its words, and no character is ever in both places or in neither.
	→ KEY: a page's own runs keep their numbers and their length: Obsidian's `selection=` counts them. A run gone
	  whole is left empty; in one partly gone, blanks stand for the characters gone. The pieces' runs come after all
	  the page's own.
	→ KEY: a moved run says where the PDF has it (`TextItem.movedFrom`): what's marked for redaction has to be removed
	  there (`page-text.ts` `coverStretches`), and its number here names nothing in the PDF.
	→ NOTE: the pages' own text is asked for each time (`ShownText.of`) and compared, never kept: a page without any may
	  get some later (text recognition), and a piece taken from it then gets it too.
*/

/** What this needs of a text run: PDF.js's, or one recognised in a picture (`ocr/words.ts`). */
export interface Run {
	str: string
	/** `rtl` for right-to-left text, whose string is in reading order and its edges in drawing order. */
	dir?: string
	/** Text space to user space. */
	transform: number[]
	width: number
	height: number
	hasEOL?: boolean
	/** Set on the runs moved (`TextItem.movedFrom`). */
	movedFrom?: unknown
}

/** A run with where its characters sit, when that's known (`glyph-edges.ts`). */
export interface PlacedRun<T extends Run> {
	run: T
	edges: readonly number[] | null
}

/** Whether a point is in a rectangle. */
const within = (p: { x: number; y: number }, [left, bottom, right, top]: UserRect) => p.x >= left && p.x <= right && p.y >= bottom && p.y <= top

/** Where a character's middle is taken across its run, as a share of the type's size above the baseline. */
const middleHeight = 0.3

/** Where a run's characters sit along it: its edges, or its width spread evenly over them. */
const edgesOf = <T extends Run>({ run, edges }: PlacedRun<T>): readonly number[] => (edges?.length === run.str.length + 1 ? edges : Array.from({ length: run.str.length + 1 }, (_, i) => (i / (run.str.length || 1)) * run.width))

/** Which characters (UTF-16 units) of a run a test takes, by each letter's middle. */
function lettersIn<T extends Run>(placed: PlacedRun<T>, test: (middle: { x: number; y: number }) => boolean): boolean[] {
	const { run } = placed
	const [a, b, c, d, e, f] = run.transform
	const length = Math.hypot(a, b) || 1
	const edges = edgesOf(placed)
	const count = run.str.length
	const taken = new Array<boolean>(count).fill(false)
	for (const [from, to] of letterSpans(run.str)) {
		const [first, last] = run.dir === 'rtl' ? [count - to, count - from] : [from, to]
		const along = (edges[first] + edges[last]) / 2
		if (test({ x: e + (a / length) * along + c * middleHeight, y: f + (b / length) * along + d * middleHeight })) taken.fill(true, from, to)
	}
	return taken
}

/** The stretches of characters a test took (`lettersIn`), as offsets in their run. */
function stretchesOf(taken: readonly boolean[]): [number, number][] {
	const stretches: [number, number][] = []
	for (let from = taken.indexOf(true); from >= 0; from = taken.indexOf(true, from)) {
		const end = taken.indexOf(false, from)
		const to = end < 0 ? taken.length : end
		stretches.push([from, to])
		from = to
	}
	return stretches
}

/**
 * The rectangles that hide the letters in an area of a page whole (`coverRects`), also where they reach out of it: a
 * letter is in the area when its middle is.
 */
export const lettersWhole = (text: PageText, area: UserRect): UserRect[] =>
	text.runs.flatMap((run) => stretchesOf(lettersIn({ run: run.item, edges: run.edges ?? null }, (p) => within(p, area))).flatMap(([from, to]) => coverRects(text, run.start + from, run.start + to)))

/**
 * A page's own run without the characters whose original is covered: the same object when none is, an empty run when
 * all are, else blanks in their places.
 */
function without<T extends Run>(placed: PlacedRun<T>, taken: readonly UserRect[]): PlacedRun<T> {
	if (!placed.run.str) return placed
	const gone = lettersIn(placed, (p) => taken.some((rect) => within(p, rect)))
	if (!gone.includes(true)) return placed
	if (!gone.includes(false)) return { run: { ...placed.run, str: '' }, edges: null }
	return { run: { ...placed.run, str: [...gone].map((g, i) => (g ? ' ' : placed.run.str[i])).join('') }, edges: placed.edges }
}

/** A piece's part of one of its source's runs: a run per stretch of characters it shows, at their new place. */
function moved<T extends Run>(placed: PlacedRun<T>, source: Pick<PieceSource, 'page' | 'rect' | 'blanks'>, matrix: Matrix): PlacedRun<T>[] {
	const { run } = placed
	const shown = lettersIn(placed, (p) => within(p, source.rect) && !source.blanks.some((blank) => within(p, blank.rect)))
	if (!shown.includes(true)) return []
	const edges = edgesOf(placed)
	const [a, b, c, d, e, f] = run.transform
	const length = Math.hypot(a, b) || 1
	// The matrix without its shift: how directions and lengths turn.
	const turned = (x: number, y: number) => ({ x: matrix.a * x + matrix.c * y, y: matrix.b * x + matrix.d * y })
	const along = turned(a / length, b / length)
	const across = turned(a, b)
	const up = turned(c, d)
	const stretch = Math.hypot(along.x, along.y)
	const height = Math.hypot(c, d) || 1

	return stretchesOf(shown).map(([from, to]) => {
		const [first, last] = run.dir === 'rtl' ? [shown.length - to, shown.length - from] : [from, to]
		const start = edges[first]
		const origin = applyMatrix(matrix, { x: e + (a / length) * start, y: f + (b / length) * start })
		const part = {
			...run,
			str: run.str.slice(from, to),
			transform: [across.x, across.y, up.x, up.y, origin.x, origin.y],
			width: (edges[last] - start) * stretch,
			height: run.height * (Math.hypot(up.x, up.y) / height),
			// (Cut short by the piece's edge, its line ends there.)
			hasEOL: to === shown.length ? run.hasEOL : true,
			movedFrom: { page: source.page, run, edges: placed.edges, from }
		}
		return { run: part, edges: placed.edges ? edges.slice(first, last + 1).map((edge) => (edge - start) * stretch) : null }
	})
}

/** A piece on a page, as its text needs it: where it puts its source, and what's blank in it. */
export interface PlacedPiece {
	piece: PieceAnnotation
	source: PieceSource
}

/**
 * A page's runs as shown: its own, without what is covered, then those of the pieces on it.
 * @param own - the page's own runs
 * @param taken - the parts of this page whose original is covered
 * @param pieces - the pieces on this page, each with its source page's own runs
 */
export function shownRuns<T extends Run>(own: readonly PlacedRun<T>[], taken: readonly UserRect[], pieces: readonly { matrix: Matrix; source: Pick<PieceSource, 'page' | 'rect' | 'blanks'>; runs: readonly PlacedRun<T>[] }[]): PlacedRun<T>[] {
	const kept = taken.length ? own.map((placed) => without(placed, taken)) : [...own]
	for (const { matrix, source, runs } of pieces) {
		const added = runs.flatMap((placed) => moved(placed, source, matrix))
		if (!added.length) continue
		// (Its words are a passage of their own: the text before them ends its line.)
		const before = kept.at(-1)
		if (before && !before.run.hasEOL) kept[kept.length - 1] = { ...before, run: { ...before.run, hasEOL: true } }
		kept.push(...added)
	}
	return kept
}

/** Reads the pages' own text and where its characters sit (`PageLayer.textContent`, `charEdges`). */
export interface OwnText {
	text(page: PageNumber): Promise<TextContent>
	edges(page: PageNumber): Promise<PageEdges>
}

/** One page's shown text: its content in PDF.js's form, and its runs' edges. */
export interface ShownPageText {
	content: TextContent
	edges: PageEdges
}

/** The pages' text as shown, given the moved parts (see the file's notes). */
export class ShownText {
	#pieces: readonly PlacedPiece[] = []
	/** What each page's shown text depends on, as text: compared to know which pages changed. */
	#keys = new Map<PageNumber, string>()
	/** The text made last for a page, and the own text it was made from. */
	#made = new Map<PageNumber, { from: readonly TextContent[]; key: string; shown: ShownPageText }>()

	constructor(private own: OwnText) {}

	/** Whether a page shows other text than its own. */
	differs(page: PageNumber): boolean {
		return this.#keys.has(page)
	}

	/**
	 * The moved parts shown now.
	 * @param annotations - the companion's (for the cleared areas in the pieces)
	 * @returns the pages whose shown text changed
	 */
	set(pieces: readonly PieceAnnotation[], annotations: readonly Annotation[]): PageNumber[] {
		this.#pieces = pieces.map((piece) => ({ piece, source: sourceOf(piece, annotations) }))
		const keys = new Map<PageNumber, string>()
		const add = (page: PageNumber, key: string) => keys.set(page, `${keys.get(page) ?? ''}\n${key}`)
		for (const { piece, source } of this.#pieces) {
			if (coversOriginal(piece)) add(source.page, `- ${source.rect.join()}`)
			add(piece.page, `+ ${source.page} ${source.rect.join()} ${source.blanks.map((blank) => blank.rect.join()).join(';')} ${Object.values(pieceMatrix(piece)).join()}`)
		}
		const changed = [...new Set([...keys.keys(), ...this.#keys.keys()])].filter((page) => keys.get(page) !== this.#keys.get(page))
		this.#keys = keys
		for (const page of changed) this.#made.delete(page)
		return changed
	}

	/** Where the characters of a page's shown text sit, if that text has been made; else null. */
	edgesIfMade(page: PageNumber): PageEdges | null {
		return this.#made.get(page)?.shown.edges ?? null
	}

	/** The pages a page's text shows on: itself, and those with a piece taken from it. */
	shownOn(page: PageNumber): PageNumber[] {
		return [...new Set([page, ...this.#pieces.filter(({ source }) => source.page === page).map(({ piece }) => piece.page)])]
	}

	/** A page's shown text: null when it shows its own (`differs`). */
	async of(page: PageNumber): Promise<ShownPageText | null> {
		const key = this.#keys.get(page)
		if (key === undefined) return null
		const here = this.#pieces.filter(({ piece }) => piece.page === page)
		const taken = this.#pieces.filter(({ piece, source }) => source.page === page && coversOriginal(piece)).map(({ source }) => source.rect)
		const pages = [...new Set([page, ...here.map(({ source }) => source.page)])]
		const texts = await Promise.all(pages.map((each) => this.own.text(each)))
		const made = this.#made.get(page)
		if (made && made.key === key && made.from.every((text, i) => text === texts[i])) return made.shown

		const edges = await Promise.all(
			pages.map((each) =>
				this.own.edges(each).catch((error: unknown): PageEdges => {
					// (Recovered: its characters are taken as spread evenly over their runs, as marks take them then.)
					console.error(`[Oxidian] PDFs: where page ${each}'s characters sit couldn't be read; the parts moved from it take each run's width as spread evenly`, error)
					return []
				})
			)
		)
		const runsOf = (each: PageNumber) => {
			const at = pages.indexOf(each)
			return texts[at].items.filter(isTextItem).map((run, i) => ({ run, edges: edges[at][i] ?? null }))
		}
		const runs = shownRuns(
			runsOf(page),
			taken,
			here.map(({ piece, source }) => ({ matrix: pieceMatrix(piece), source, runs: runsOf(source.page) }))
		)
		const shown: ShownPageText = {
			// (Markers among the runs are left out: nothing counts them, `page-text.ts`. What else the texts say of
			// themselves holds for the text made of them.)
			content: { ...(Object.assign({}, ...texts) as TextContent), items: runs.map(({ run }) => run), styles: Object.assign({}, ...texts.map((text) => text.styles).reverse()) as Record<string, unknown> },
			edges: runs.map((placed) => placed.edges)
		}
		if (this.#keys.get(page) === key) this.#made.set(page, { from: texts, key, shown })
		return shown
	}
}
