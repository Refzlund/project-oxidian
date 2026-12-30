import { showsWriting, type LetterRow } from '../ocr/letters'
import { samePdf, type KeptPdf, type KeptText } from '../ocr/kept-text'
import type { OcrSession } from '../ocr/run'
import type { PagePicture } from '../ocr/searchable'
import type { OcrWord } from '../ocr/words'
import { recognisedText, type RecognisedText } from '../ocr/text-content'
import { pagesInWords } from '../core/link'
import type { PageGeometry, UserRect } from '../core/types'
import type { PageLayer } from '../render/page-layer'
import type { PdfDocument } from '../render/pdfjs-types'
import { holdsWork } from '../../../shared/held-work'

/*
	──────────────────────────────
	   Recognising text in the view
	──────────────────────────────
	A PDF whose pages have no text (a scan; a file from *Microsoft Print to PDF*, its letters drawn as shapes) opens
	and draws like any other, and then nothing can be selected, silently. Here the view says so when it matters and
	offers to read the words, on this device. The words then become the pages' text for everything in the view
	(`PageLayer.textContent`), and are kept (`ocr/kept-text.ts`), so the PDF opened again simply has its text.

	When it's offered (`tried`, `searched`): the person tried to select text on a page that has none, or searched a
	PDF some of whose pages have none, so weren't searched. Never for opening a file, drawing on it, or a page that has some text; nor for one
	that shows no writing (`ocr/letters.ts`: a blank page, a photo); nor again in that PDF this session once
	dismissed.

	How it's read (`start`): the page in view first, then those nearest to wherever the person is by then, in the
	background, until all are read, *Stop* is pressed or the PDF is closed. Each page's text shows as it's read.

	→ KEY: nothing is downloaded or read before the person says yes. The first time, the engine's files are
	  downloaded by `startOcr` with its own rules (it asks again on a connection paid by the byte).
	→ KEY: a PDF closed before it was all read is carried on without asking again, the next time text is wanted on a
	  page still to read, but only when the engine's files are all here (`toDownload`): that yes may have been given
	  in another vault, whose files aren't this one's. Not on opening it: reading is heavy.
	→ KEY: the mark for that is made once a run has read a page, and taken away as the next one starts. So a device
	  the reading is too much for is asked again, rather than starting what stopped it by itself each time.
	→ NOTE: two panes on one PDF hear of each other's pages through the kept text, and a page one has read isn't
	  read again by the other.
*/

/** What the bar over the pages shows; null when there's none. */
export type RecognitionBar =
	/** The offer. `why`: a page with no text, a PDF with none (`find`), or some pages with none. `size`: what has to be downloaded first, in words (`8.8 MB`); null when it's all here. */
	| { kind: 'offer'; why: 'select' | 'find' | 'find-some'; size: string | null }
	/** Reading: the stage in words, and pages done of all. */
	| { kind: 'reading'; stage: string; done: number; pages: number }
	/** It stopped on a problem, said in words. */
	| { kind: 'failed'; problem: string }

/** A PDF open in the view, as recognition reads it. */
export interface RecognisedPdf {
	/** Its vault path: what a dismissed offer is remembered by. */
	path: string
	doc: PdfDocument
	layer: Pick<PageLayer, 'hasOwnText' | 'textChanged'>
	/** What tells its kept text from others'; null when that can't be told (the file changed since it was opened). */
	kept: () => Promise<KeptPdf | null>
	/** Its length in bytes. */
	size: number
}

/** What recognition needs from the view and Obsidian. */
export interface RecognitionHost {
	/** The page in view, 1-based. */
	pageInView(): number
	/** Whether text can be recognised at all (`ocrAvailable`). */
	available(): boolean
	/** What a run would download into this vault, in words; null when every file it needs is here, as it should be. */
	toDownload(): Promise<string | null>
	/** Starts the engine (`startOcr`); null when the person declined its download. */
	engine(progress: (stage: string) => void): Promise<OcrSession | null>
	/** Pictures a page for the engine (`pagePicture`). */
	picture(doc: PdfDocument, page: number): Promise<PagePicture>
	/** The rows of letters a page shows (`letterRows`), their boxes in its user space (`y0` the lower edge). */
	rows(doc: PdfDocument, page: number): Promise<LetterRow[]>
	/** A page has new text: whatever the view keeps of its old one is forgotten. */
	textRead(page: number): void
	/** Tells the person something. */
	say(message: string): void
}

/** PDFs whose offer was dismissed, by path: not made again until Obsidian restarts. */
const dismissed = new Set<string>()

/** Forgets the dismissed offers (tests). */
export const forgetDismissed = () => dismissed.clear()

/** How many pages without text, nearest the one in view, are looked at for writing after a search. */
const pagesLookedAt = 12

/** Why a PDF whose file has other bytes now than those shown can't be read. */
const changedSince = 'This PDF changed since it was opened. Open it again first.'

/** How often the engine may fail on a page before it's left out (its text is then said not to have been read). */
const mostFailures = 2

/**
 * @description The page to read next: the one nearest the page in view, the later of two as near.
 * @returns null when none is left
 */
export function nextPage(left: ReadonlySet<number>, inView: number): number | null {
	let next: number | null = null
	for (const page of left) {
		const nearer = next === null ? -1 : Math.abs(page - inView) - Math.abs(next - inView)
		if (nearer < 0 || (nearer === 0 && page > next!)) next = page
	}
	return next
}

/** Whether a row of letters lies under a rectangle (both in a page's user space). */
const under = (row: LetterRow, [left, bottom, right, top]: UserRect) => row.x0 < right && row.x1 > left && row.y0 < top && row.y1 > bottom

/** A run of the engine over a PDF. */
interface Run {
	/** Ends it: resolves `ended`, which whatever it waits on is raced with. */
	end: () => void
	ended: Promise<void>
	over: boolean
}

/** Text recognition in one view (see the file's notes). */
export class Recognition {
	/** What the bar shows now. */
	bar: RecognitionBar | null = $state.raw(null)
	#pdf: RecognisedPdf | null = null
	#unlisten: (() => void) | null = null
	#run: Run | null = null
	/** The page the offer was made for: read first. */
	#asked: number | null = null
	/** Each page's rows of letters, looked at once. */
	#rows = new Map<number, Promise<LetterRow[]>>()
	/** How often the engine failed on a page: *Try again* starts with it, and leaves it out if it fails again. */
	#failures = new Map<number, number>()

	constructor(
		private host: RecognitionHost,
		private kept: KeptText
	) {}

	/** A PDF was opened in the view. */
	opened(pdf: RecognisedPdf): void {
		this.closed()
		this.#pdf = pdf
		// (Its pages read by this view, or another on the same PDF, show as they're read.)
		this.#unlisten = this.kept.onKept((read, page) => void this.#heard(pdf, read, page))
	}

	/** The PDF is closed: reading stops, to be carried on another time. */
	closed(): void {
		this.#pdf = null
		this.#unlisten?.()
		this.#unlisten = null
		this.#run?.end()
		this.#rows.clear()
		this.#failures.clear()
		this.#asked = null
		this.bar = null
	}

	/**
	 * The words kept for a page with no text of its own (`PageLayerOptions.recognised`); null when it hasn't been
	 * read. The PDF is hashed only when text is kept for one of its length.
	 * @param geometry - the page's boxes and turn, as the picture its words were read from showed it
	 */
	async recognised(pdf: Pick<RecognisedPdf, 'kept' | 'size'>, page: number, geometry: PageGeometry): Promise<RecognisedText | null> {
		if (!(await this.kept.mayHold(pdf.size))) return null
		const key = await pdf.kept()
		const read = key && (await this.kept.read(key, page))
		return read ? recognisedText(read.words, read.picture, geometry) : null
	}

	/**
	 * The person tried to select text on a page: text is offered to be recognised when the page has none and shows
	 * writing.
	 * @param area - where they dragged (the page's user space), when that may not have been for text (Select's
	 *   marquee): writing must be under it
	 */
	async tried(page: number, area: UserRect | null = null): Promise<void> {
		const pdf = this.#wanted()
		if (!pdf || (await pdf.layer.hasOwnText(page)) || (await this.#wasRead(pdf, page))) return
		const rows = await this.#rowsOf(pdf, page)
		if (area ? !rows.some((row) => under(row, area)) : !showsWriting(rows)) return
		await this.#offer(pdf, page, 'select')
	}

	/**
	 * The person searched the PDF, and these pages had no text to search: recognising it is offered when one of them,
	 * near the page in view, shows writing.
	 */
	async searched(textless: readonly number[]): Promise<void> {
		const pdf = this.#wanted()
		if (!pdf) return
		const left = new Set(textless)
		for (let looked = 0; looked < pagesLookedAt; ) {
			const page = nextPage(left, this.host.pageInView())
			if (page === null) return
			left.delete(page)
			// (Read already, with nothing on it.)
			if (await this.#wasRead(pdf, page)) continue
			looked++
			if (!showsWriting(await this.#rowsOf(pdf, page))) continue
			await this.#offer(pdf, page, textless.length < pdf.doc.numPages ? 'find-some' : 'find')
			return
		}
	}

	/** ×: the offer isn't made again in this PDF this session; a problem's message just goes. */
	dismiss(): void {
		if (this.bar?.kind === 'offer' && this.#pdf) dismissed.add(this.#pdf.path)
		if (this.bar?.kind !== 'reading') this.bar = null
	}

	/** *Stop*: what was read stays, the rest is asked about again when it's wanted. */
	async stop(): Promise<void> {
		const pdf = this.#pdf
		this.#run?.end()
		this.bar = null
		const key = await pdf?.kept()
		if (key) await this.#remember(key, false)
	}

	/** *Recognise text*: reads the pages that have none (see the file's notes). Resolves when it's over. */
	async start(): Promise<void> {
		const pdf = this.#pdf
		if (!pdf || this.#run) return
		let end = () => {}
		const ended = new Promise<void>((resolve) => (end = resolve))
		const run: Run = { end: () => ((run.over = true), end()), ended, over: false }
		this.#run = run
		const notRunning = holdsWork('the text of a PDF being recognised')
		const pages = pdf.doc.numPages
		this.bar = { kind: 'reading', stage: 'Starting', done: 0, pages }
		let session: OcrSession | null = null
		try {
			const key = await pdf.kept()
			if (!key) throw new Error(changedSince)
			const stage = (text: string) => {
				if (!run.over && this.bar?.kind === 'reading') this.bar = { ...this.bar, stage: text }
			}
			const starting = this.host.engine(stage)
			session = await until(run, starting)
			// (Stopped while it started, perhaps in the middle of a download: it's let go once it's there.)
			if (!session) void starting.then((late) => late?.stop(), () => {})
			if (run.over || !session) return
			// (Made again once this run has read a page: see the file's notes.)
			await this.#remember(key, false)

			const { words, unread } = await this.#readPages(pdf, key, run, session, stage)
			if (run.over) return
			await this.#remember(key, false)
			if (unread.length) this.host.say(`The text on ${pagesInWords(unread.sort((a, b) => a - b))} couldn’t be read.`)
			else if (!words) this.host.say('No text was found in this PDF.')
		} catch (error) {
			console.error('[Oxidian] PDFs: text recognition stopped', error)
			const key = await pdf.kept().catch(() => null)
			if (key && !run.over) await this.#remember(key, false)
			if (!run.over) this.bar = { kind: 'failed', problem: error instanceof Error ? error.message : String(error) }
		} finally {
			run.over = true
			if (this.#run === run) this.#run = null
			// (A bar left by a run that's over, unless another PDF has its own, or this one stopped on a problem.)
			if (this.#pdf === pdf && this.bar?.kind === 'reading') this.bar = null
			notRunning()
			await session?.stop().catch((error: unknown) => console.error('[Oxidian] PDFs: text recognition could not be shut down', error))
		}
	}

	/**
	 * Reads each page without text, nearest first.
	 * @returns `words`: 0 when the pages read have none, nor any page text of its own; `unread`: the pages that
	 *   couldn't be read (not drawn, or the engine failed on them time and again)
	 */
	async #readPages(pdf: RecognisedPdf, key: KeptPdf, run: Run, session: OcrSession, stage: (text: string) => void): Promise<{ words: number; unread: number[] }> {
		const pages = pdf.doc.numPages
		const left = new Set(Array.from({ length: pages }, (_, i) => i + 1))
		let words = 0
		const unread: number[] = []
		let marked = false
		// (The page asked about first, wherever the person has scrolled to since.)
		let first = this.#asked
		for (;;) {
			const page = first ?? nextPage(left, this.host.pageInView())
			first = null
			if (page === null || run.over) return { words, unread }
			left.delete(page)
			const own = await pdf.layer.hasOwnText(page)
			const before = own ? null : await this.kept.read(await this.#placed(pdf, key), page)
			if (own) words++
			else if (before) words += before.words.length
			else if ((this.#failures.get(page) ?? 0) >= mostFailures) unread.push(page)
			else {
				stage(`Reading page ${page}`)
				const picture = await until(run, this.#pictureOf(pdf, page, run))
				if (run.over) return { words, unread }
				const read = picture && (await until(run, this.#recognise(session, picture, page)))
				if (run.over) return { words, unread }
				if (picture && read) {
					const now = await this.#placed(pdf, key)
					if (run.over) return { words, unread }
					await this.kept.keep(now, page, { words: read, picture: { width: picture.width, height: picture.height } })
					words += read.length
					if (!marked && !run.over && left.size) await this.#remember(now, true)
					marked = true
				} else unread.push(page)
			}
			if (!run.over && this.bar?.kind === 'reading') this.bar = { ...this.bar, done: pages - left.size }
		}
	}

	/**
	 * The PDF being read, with the name its file has now: renamed since the run started, its text would be kept for a
	 * file that isn't there, and stay when the PDF is deleted.
	 * @throws when the file has other bytes than those being read: nothing could show, nor should keep, their text
	 */
	async #placed(pdf: RecognisedPdf, key: KeptPdf): Promise<KeptPdf> {
		const now = await pdf.kept()
		if (!now) throw new Error(changedSince)
		return { ...key, place: now.place }
	}

	/** A picture's words. A failure ends the run, and is counted against its page: *Try again* starts with that one. */
	async #recognise(session: OcrSession, picture: PagePicture, page: number): Promise<OcrWord[]> {
		try {
			return await session.recognise(picture.png)
		} catch (error) {
			this.#failures.set(page, (this.#failures.get(page) ?? 0) + 1)
			this.#asked = page
			throw error
		}
	}

	/** A page's picture; null (reported) for one that can't be drawn: the others are read without it. */
	async #pictureOf(pdf: RecognisedPdf, page: number, run: Run): Promise<PagePicture | null> {
		try {
			return await this.host.picture(pdf.doc, page)
		} catch (error) {
			// (A PDF closed while a page of it is drawn fails so: nobody waits for it.)
			if (!run.over) console.error(`[Oxidian] PDFs: page ${page} couldn't be drawn to recognise its text`, error)
			return null
		}
	}

	/** A page was read, in this view or another: shown when it's this PDF's. */
	async #heard(pdf: RecognisedPdf, read: KeptPdf, page: number): Promise<void> {
		try {
			if (read.size !== pdf.size) return
			const key = await pdf.kept()
			if (!key || !samePdf(key, read) || this.#pdf !== pdf) return
			pdf.layer.textChanged(page)
			this.host.textRead(page)
		} catch (error) {
			console.error(`[Oxidian] PDFs: the words recognised on page ${page} couldn't be shown`, error)
		}
	}

	/** The open PDF, while an offer could be made for it: none shown, nothing being read, not dismissed. */
	#wanted(): RecognisedPdf | null {
		const pdf = this.#pdf
		return pdf && this.host.available() && !this.bar && !this.#run && !dismissed.has(pdf.path) ? pdf : null
	}

	/** Whether a page was read already (then it has its text, or had none to read). */
	async #wasRead(pdf: RecognisedPdf, page: number): Promise<boolean> {
		if (!(await this.kept.mayHold(pdf.size))) return false
		const key = await pdf.kept()
		return !!key && (await this.kept.read(key, page)) !== null
	}

	/**
	 * Makes the offer; a PDF the person already asked for, closed before it was all read, is carried on instead, when
	 * nothing has to be downloaded for it (see the file's notes).
	 */
	async #offer(pdf: RecognisedPdf, page: number, why: 'select' | 'find' | 'find-some'): Promise<void> {
		const key = (await this.kept.mayHold(pdf.size)) ? await pdf.kept() : null
		const unfinished = !!key && (await this.kept.unfinished(key))
		const size = await this.host.toDownload()
		// (Something else came of it while that was found out.)
		if (this.#wanted() !== pdf) return
		this.#asked = page
		if (unfinished && size === null) await this.start()
		else this.bar = { kind: 'offer', why, size }
	}

	#rowsOf(pdf: RecognisedPdf, page: number): Promise<LetterRow[]> {
		let rows = this.#rows.get(page)
		if (!rows) {
			rows = this.host.rows(pdf.doc, page)
			this.#rows.set(page, rows)
			rows.catch(() => this.#rows.delete(page))
		}
		return rows
	}

	/** Remembers whether the PDF is still to be read to its end; a failure only means the person is asked again. */
	async #remember(key: KeptPdf, unfinished: boolean): Promise<void> {
		await this.kept.setUnfinished(key, unfinished).catch((error: unknown) => console.error('[Oxidian] PDFs: how far text recognition got could not be remembered', error))
	}
}

/** What `work` gives, or null as soon as the run is over (its engine, stopped, may never answer). */
function until<T>(run: Run, work: Promise<T>): Promise<T | null> {
	// (Its failure once the run is over is nobody's.)
	work.catch(() => {})
	return Promise.race([work, run.ended.then(() => null)])
}
