/*
	──────────────────────────────
	  The marked words elsewhere
	──────────────────────────────
	Before a redacted copy is saved, the person is asked when words they marked also stand where no mark covers them
	(`save/copy-dialog.svelte.ts`). This looks for them in what the PDF's pages draw, as the redaction engine gets it: a page
	with marks is a picture in the copy, where nothing can be searched any more. The check of the finished copy
	(`redact-check.ts`) refuses one that still has the very words as text; this asks about less certain ones too.

	→ KEY: rather too much is asked about than too little, but for letters that only make up the words across the borders of
	  others (`Eli` in `the line`): nobody reads those, and nobody can mark them.
	→ KEY: they are read in the order they're drawn, and in the order they stand on their line, from both sides where they
	  are read from the right: a PDF draws those from the left as well, and may draw any line in pieces.
	→ NOTE: what nobody can tell isn't asked about but named: pages with letters whose font doesn't say what they are or
	  how wide, and pages whose words may be drawn or in a picture.
*/

import { PDFDocument } from '@cantoo/pdf-lib'
import { areUnder, joined } from '../core/letters'
import type { UserRect } from '../core/types'
import { contains, intersection, pageContentBytes, walkContent, walkPage, type ContentEvent, type Matrix } from './content'
import { resourceUses } from './objects'
import type { RedactMark } from './redact-check'
import { squeezed } from './same-words'
import { couldStand, readLetters, type Drawn, type ReadGlyph } from './unread-letters'

/** Words found on a page (1-based). */
export interface FoundWords {
	page: number
	/** Where they are, a line's in one: none for those a pattern or a soft mask draws. */
	rects: UserRect[]
	/** The words, as they were marked. */
	text: string
}

/** What is told of the marked words on a PDF's pages (1-based). */
export interface Beside {
	/** Where they stand without marks over all of them. */
	elsewhere: FoundWords[]
	/** The pages where they could stand in letters nobody can tell. */
	unread: number[]
	/** The pages whose words may be in a picture, or drawn as shapes. */
	pictured: number[]
	/** Whether letters of these words are drawn at their place: a hidden layer's aren't, nor those outside the visible page. */
	isDrawn(words: FoundWords): boolean
}

/** Stands for a letter nobody can tell, which no phrase goes on across. */
const untold = '\0'

/** How much of a page its pictures cover when words may well be in them. */
const muchPicture = 0.1

/** Letters in a row, as phrases are looked for in them. */
interface Row {
	letters: ReadGlyph[]
	text: string
	/** For each character of `text`, the letter it's of. */
	of: number[]
	/** Where in `text` a space (or the gap to the next cell) stands before a character, where only a small gap or a line's end does, and where a word or a line begins. */
	spaces: Set<number>
	breaks: Set<number>
	begins: Set<number>
	hasUntold: boolean
}

/** How far within a letter's box it has to be covered, in shares of the box: its edges are blank, or nearly. */
const reaches = [0.1, 0.5, 0.9]

/** Whether marks cover a letter: nearly all of it, as half a letter can be read. */
const isCoveredBy = (rects: readonly UserRect[], [l, b, r, t]: UserRect): boolean =>
	reaches.every((across) =>
		reaches.every((up) => {
			const [x, y] = [l + (r - l) * across, b + (t - b) * up]
			return rects.some((rect) => contains(rect, [x, y, x, y], 0))
		})
	)

/** Lets the window go on: many pages and many phrases take a while. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The middle of a box. */
const middle = ([l, b, r, t]: UserRect): UserRect => [(l + r) / 2, (b + t) / 2, (l + r) / 2, (b + t) / 2]

/** How far apart letters have to be for a space to be between them, for them to be of two cells, and of two columns, in shares of their height. */
const [wideGap, cellGap, columnGap] = [0.2, 1, 2]

/** Letters of scripts that put no spaces between words, and go on in the next line anywhere. */
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}ー]/u

/** Whether two boxes are on one line: a letter as high as several lines, one across the page say, is on none of theirs. */
function isOneLine(a: UserRect, b: UserRect): boolean {
	const [low, high] = [a[3] - a[1], b[3] - b[1]].sort((one, other) => one - other)
	return high <= 2 * low && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) >= low / 2
}

/** How far apart two boxes of a line are, in shares of the height of the lower. */
const gapOf = (a: UserRect, b: UserRect) => (Math.max(a[0], b[0]) - Math.min(a[2], b[2])) / (Math.min(a[3] - a[1], b[3] - b[1]) || 1)

/** A letter's box as lines are made out by it. */
const lineOf = ({ level, box }: ReadGlyph) => level ?? box

/** A letter's `level` and `turn`: none on a level line. */
function levelled({ place }: Extract<ContentEvent, { kind: 'glyph' }>): Pick<ReadGlyph, 'level' | 'turn'> {
	const [from, to] = [place(0, 0), place(1, 0)]
	const angle = Math.atan2(to.y - from.y, to.x - from.x)
	const turn = Math.round((angle * 180) / Math.PI)
	if (!turn) return {}
	const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
	const corners = [from, to, place(0, 1), place(1, 1)].map(({ x, y }) => [x * cos + y * sin, y * cos - x * sin])
	const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)]
	return { turn, level: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }
}

/** Letters, in a row. */
function rowOf(letters: ReadGlyph[]): Row {
	const row: Row = { letters, text: '', of: [], spaces: new Set(), breaks: new Set(), begins: new Set([0]), hasUntold: false }
	let before: ReadGlyph | undefined
	letters.forEach((letter, i) => {
		const { says, isBlank } = letter
		const at = row.text.length
		// (Many PDFs draw no spaces, and leave a gap.)
		const isNextLine = !!before && !!lineOf(before) && !!lineOf(letter) && (before.turn !== letter.turn || !isOneLine(lineOf(before)!, lineOf(letter)!))
		const gap = before && !isNextLine && lineOf(before) && lineOf(letter) ? gapOf(lineOf(before)!, lineOf(letter)!) : 0
		if (isBlank || gap > cellGap) row.spaces.add(at)
		else if (isNextLine || gap > wideGap) row.breaks.add(at)
		if (says === '' || isNextLine || gap > wideGap) row.begins.add(at)
		if (says === null) row.hasUntold = true
		before = letter
		const written = says ?? untold
		row.text += written
		for (let k = 0; k < written.length; k++) row.of.push(i)
	})
	row.begins.add(row.text.length)
	// (Numbers stand by themselves right beside letters as well: `DK12 34 56 78`.)
	for (const { index } of row.text.matchAll(/(?<=\p{L})\p{N}|(?<=\p{N})\p{L}/gu)) row.begins.add(index)
	return row
}

/** Letters read from the right. */
const fromRight = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u

/** A page's letters as they stand on its lines: each once, though it's drawn twice for a bold look. */
function rowsByPlace(letters: readonly ReadGlyph[]): Row[] {
	const lines: { box: UserRect; own: { letter: ReadGlyph; box: UserRect }[] }[] = []
	const placed = letters.flatMap((letter) => (letter.box ? [{ letter, box: lineOf(letter)! }] : [])).sort((a, b) => (a.letter.turn ?? 0) - (b.letter.turn ?? 0) || b.box[3] - a.box[3] || a.box[0] - b.box[0])
	for (const each of placed) {
		// (From the top down: only the last few lines can be this letter's.)
		const line = lines.slice(-6).reverse().find(({ box, own }) => own[0].letter.turn === each.letter.turn && isOneLine(box, each.box))
		if (line) line.own.push(each)
		else lines.push({ box: each.box, own: [each] })
	}
	return lines.flatMap(({ own }) => {
		own.sort((a, b) => a.box[0] - b.box[0])
		const parts: ReadGlyph[][] = [[]]
		let before: UserRect | undefined
		for (const { letter, box } of own) {
			const part = parts.at(-1)!
			const last = part.at(-1)
			if (before && last?.says === letter.says && Math.abs(before[0] - box[0]) < (box[2] - box[0]) / 3) {
				// (Drawn twice: it can be read until marks cover both.)
				part[part.length - 1] = { ...last, isCovered: last.isCovered && letter.isCovered }
				continue
			}
			if (before && gapOf(before, box) > columnGap) parts.push([letter])
			else part.push(letter)
			before = box
		}
		return parts.flatMap((part) => [rowOf(part), ...(part.some(({ says }) => says && fromRight.test(says)) ? [rowOf([...part].reverse())] : [])])
	})
}

/** A phrase as it's looked for: its letters, and where between them it has something else. */
interface Phrase {
	text: string
	gaps: Set<number>
	/** As it was marked. */
	marked: string
}

/** @returns null for one too short to look for: so few letters occur by chance in any text */
function phraseOf(phrase: string): Phrase | null {
	const gaps = new Set<number>()
	let text = ''
	for (const part of phrase.split(/[^\p{L}\p{M}\p{N}]+/u)) {
		text += squeezed(part)
		gaps.add(text.length)
	}
	return text.length < 3 ? null : { text, gaps, marked: phrase }
}

/**
 * Where a phrase stands in a row without marks over all of it.
 *
 * → KEY: one that is covered only in part counts, as the rest of it can be read. What it shares with one that is covered
 *   whole doesn't make it one: with the first `12-12` of `12-12-12` covered, what is left doesn't say it.
 *
 * @returns the letters of each, with the spaces and signs between them
 */
function standing({ letters, text, of, spaces, breaks, begins }: Row, { text: phrase, gaps }: Phrase): ReadGlyph[][] {
	if (!text.includes(phrase)) return []
	const places: { from: number; to: number; own: ReadGlyph[]; isWhole: boolean }[] = []
	for (let from = text.indexOf(phrase); from >= 0; from = text.indexOf(phrase, from + 1)) {
		const to = from + phrase.length
		// (Spaced apart where the phrase isn't, it's read as the phrase only when it stands by itself; with a small gap or a
		// line's end within it, when it begins or ends as words do: `Ander-` and `sens` say `Andersen`,
		// or stands beside or within letters that need no spaces around words.)
		const isWithin = (apart: Set<number>) => Array.from({ length: phrase.length - 1 }, (_, k) => k + 1).some((k) => apart.has(from + k) && !gaps.has(k))
		const ends = Number(begins.has(from)) + Number(begins.has(to))
		const isUnspaced = [from, to].some((at) => unspaced.test(text.slice(Math.max(0, at - 2), at + 2)))
		if (ends < 2 && (isWithin(spaces) || (!ends && !isUnspaced && isWithin(breaks)))) continue
		const own = letters.slice(of[from], of[to - 1] + 1)
		places.push({ from, to, own, isWhole: own.every(({ says, isCovered }) => !says || isCovered) })
	}
	const whole = places.filter(({ isWhole }) => isWhole)
	return places.filter(({ from, to, isWhole }) => !isWhole && !whole.some((each) => each.from < to && from < each.to)).map(({ own }) => own)
}

/**
 * Looks for the phrases beside the marks, on every page.
 *
 * @param stripped - the PDF as the redaction engine gets it
 * @param marks - all that is removed from it
 * @param phrases - the redacted text
 */
export async function besideMarks(stripped: Uint8Array, marks: readonly RedactMark[], phrases: readonly string[]): Promise<Beside> {
	const found = { elsewhere: [] as FoundWords[], unread: [] as number[], pictured: [] as number[] }
	const drawn = new Map<number, ReadGlyph[]>()
	const isDrawn: Beside['isDrawn'] = ({ page, rects, text }) => {
		const there = (drawn.get(page) ?? []).filter(({ box, isOutside }) => box && !isOutside && rects.some((rect) => contains(rect, middle(box), 0)))
		const says = there.map(({ says }) => says ?? untold).join('')
		// (Letters nobody can tell may be these, and those whose place is a guess may be here.)
		return says.includes(untold) || !!drawn.get(page)?.some(({ isGuessed }) => isGuessed) || [...squeezed(text)].every((letter) => says.includes(letter))
	}
	const wanted = [...new Map(phrases.flatMap((phrase) => phraseOf(phrase) ?? []).map((phrase) => [phrase.text, phrase])).values()]
	if (!wanted.length) return { ...found, isDrawn }

	const doc = await PDFDocument.load(stripped, { updateMetadata: false })
	for (const [i, page] of doc.getPages().entries()) {
		await pause()
		const number = i + 1
		const { x, y, width, height } = page.getCropBox()
		const seen: UserRect = [x, y, x + width, y + height]
		const rects = marks.filter((mark) => mark.page === number).map(({ rect }) => rect)
		const rows: Row[] = []
		let isUnreadable = false
		/** How much of the page is picture, and whether shapes are drawn that may be letters. */
		let [picture, hasShapes] = [0, false]
		/** Reads one content; only the page's own is where the marks are. */
		const read = (walk: (visit: (event: ContentEvent) => void) => void, isPlaced: boolean) => {
			const glyphs: ReadGlyph[] = []
			walk((event) => {
				if (event.kind === 'problem' && !event.measuring) isUnreadable = true
				// (A pattern may paint a picture, or any shapes.)
				const painted = event.kind === 'image' ? event.box : event.kind === 'path' ? event.tiled : null
				if (painted && isPlaced && !rects.some((rect) => contains(rect, painted, 0))) {
					const [l, b, r, t] = intersection(painted, seen) ?? [0, 0, 0, 0]
					picture += ((r - l) * (t - b)) / (width * height)
				}
				if ((event.kind === 'path' && !event.rectangle) || event.kind === 'shading') hasShapes = true
				if (event.kind !== 'glyph') return
				// (A font that says no height has flat boxes.)
				const box = event.box[3] - event.box[1] > 0.01 ? event.box : event.type
				const isOutside = !contains(seen, middle(box), 0)
				glyphs.push({
					says: event.isKnown ? event.unicode : null,
					isBlank: event.blank || (event.isKnown && !!event.unicode && !event.unicode.trim()),
					// (Outside the visible page it's as gone as under a mark: of words cut by the page's edge, the rest shows.)
					...(isPlaced ? { box, type: event.type, ...levelled(event), isGuessed: event.isGuessed, isOutside, isCovered: isOutside || isCoveredBy(rects, box) } : {})
				})
			})
			rows.push(rowOf(readLetters(glyphs, squeezed)))
		}
		read((visit) => walkPage(page, visit), true)
		const { reached, problems } = resourceUses(doc, page.node, page.node.Resources(), pageContentBytes(page), `Page ${number}`)
		if (problems.length) isUnreadable = true
		for (const content of reached) if (content.kind !== 'form') read((visit) => walkContent(doc, content.contents, content.resources, [1, 0, 0, 1, 0, 0] as Matrix, visit), false)
		drawn.set(number, rows[0].letters)

		const here: UserRect[] = []
		const own = rows[0].letters
		// (Letters outside the visible page may be drawn between two lines of it.)
		if (own.some(({ isOutside }) => isOutside)) rows.push(rowOf(own.filter(({ isOutside }) => !isOutside)))
		for (const [k, row] of [...rows, ...rowsByPlace(own)].entries()) {
			if (k % 20 === 19) await pause()
			for (const phrase of wanted) {
				for (const letters of standing(row, phrase)) {
					const boxes = letters.flatMap(({ type, isOutside }) => (type && !isOutside ? [type] : []))
					// (Where they are is a guess, so whether a mark covers them is as well.)
					if (letters.some(({ isGuessed }) => isGuessed)) isUnreadable = true
					else if (!boxes.length || !areUnder(boxes, here)) {
						const rects = joined(boxes)
						found.elsewhere.push({ page: number, rects, text: phrase.marked })
						here.push(...rects)
					}
				}
			}
		}
		for (const row of rows) {
			if (!row.hasUntold || isUnreadable) continue
			const letters: Drawn = row.letters.map(({ says, isCovered }) => (isCovered ? untold : says))
			for (const [k, phrase] of wanted.entries()) {
				if (k % 100 === 99) await pause()
				if (!couldStand(letters, phrase.text)) continue
				isUnreadable = true
				break
			}
		}
		if (isUnreadable) found.unread.push(number)
		const hasWords = rows.some(({ letters }) => letters.some(({ says, isOutside }) => says !== '' && !isOutside))
		if (picture >= muchPicture || (!hasWords && (picture > 0 || hasShapes))) found.pictured.push(number)
	}
	return { ...found, isDrawn }
}
