import { newId } from '@oxidian/drawing/model'
import { Notice } from 'obsidian'
import { areUnder } from '../core/letters'
import { pagesInWords } from '../core/link'
import { placedPieces } from '../core/pieces'
import type { Companion } from '../core/types'
import type { CopyInclude, CopyResult } from '../write/copy'
import { isOwnerPassword, openForWrite, PasswordError, readEncryption } from '../write/load'
import { redactionsFromMatches, type TextMatchRects } from '../write/redaction-marks'
import { comparedWith, holds, type Compared } from '../write/same-words'
import { checkSummary, cleanFileName, copyOptions, defaultChoices, elsewhereNote, freePath, passwordProblem, picturedNote, printNotice, textNotes, unreadNote, type CopyChoices, type CopyKind, type SeenPages } from './copy-choices'
import { copyRuntime } from './copy-deps'
import { sortPasswords } from './copy-passwords'
import { pagesShowing, unmarkedWords } from './redact-search'
import type { SaveContext } from './save-context'
import { whileWorking } from '../../../shared/held-work'

/*
	──────────────────────────────
	  The copy dialogs' state
	──────────────────────────────
	One model for *Save a copy*, *Save a redacted copy* and *Print*: what the original is (protected, how),
	the person's choices, and what came of the save. The dialog (`CopyDialog.svelte`) draws it.

	→ KEY: the writing layer (`write/copy.ts`, pdf-lib) is imported when the person presses Save or Print,
	  never when the plugin starts or the dialog opens. Only `write/load.ts` (which loads pdf-lib itself, on
	  first use) and `write/same-words.ts` (which needs nothing) are imported here; `encrypt.ts`'s errors are told apart by name for that reason.
*/

/** Where the dialog is: reading the PDF, asking, working, asking about marked words that stand elsewhere too, showing what came of it. */
export type CopyPhase = 'loading' | 'asking' | 'working' | 'elsewhere' | 'done'

/** What the original's protection asks of the dialog. */
export interface OriginalProtection {
	encrypted: boolean
	/** It needs an open password (a protected file that opens without one only limits what can be done). */
	needsOpenPassword: boolean
	/** Its limits forbid printing (when opened without the owner password). */
	printingRefused: boolean
}

/** What a finished run shows. */
export interface CopyOutcome {
	/** The copy written (not for a print). */
	path?: string
	notes: string[]
	/** The redaction check's parts in words, when something was redacted. */
	passed: string[]
	failed: { title: string; problems: string[] }[]
	/** The pages of the copy the person has to read themselves, in words: those the check couldn't, and those that show marked words elsewhere. */
	toRead: string[]
}

/** The errors `encrypt.ts` refuses a password choice with: their words are for the person as they are. */
const passwordErrors = new Set(['OwnerPasswordNeededError', 'PasswordChoiceError'])

export class CopyDialogModel {
	phase: CopyPhase = $state('loading')
	choices: CopyChoices = $state() as CopyChoices
	protection: OriginalProtection = $state({ encrypted: false, needsOpenPassword: false, printingRefused: false })
	/** Why the last try failed, in words; null when it didn't. */
	error: string | null = $state(null)
	outcome: CopyOutcome | null = $state(null)
	/** The pages that show marked words in another place too, which is asked about before the copy is written. */
	elsewhere: number[] = $state.raw([])
	/** Why those words can't be marked there, in words; null when they can be. */
	unmarkable: string | null = $state(null)
	/** Redaction marks in the companion, for the dialog's words. */
	marks: number = $state(0)
	/** Cleared areas in it. */
	readonly covers: number
	/** Whether parts of its pages were moved. */
	readonly moved: boolean

	#bytes: Uint8Array | null = null
	/** The copy that waits for an answer (`elsewhere`). */
	#waiting: { bytes: Uint8Array; outcome: CopyOutcome; found: TextMatchRects[]; map: number } | null = null
	#closed = false
	/** The words marked for redaction. */
	readonly #marked: Compared[]
	/** Whether a mark is on an area, which keeps no words. */
	readonly #hasAreas: boolean

	constructor(
		private ctx: SaveContext,
		readonly kind: CopyKind,
		/** Closes the dialog. */
		private close: () => void
	) {
		this.choices = defaultChoices(kind, ctx.pdfFile.name, ctx.password ?? '')
		const annotations = ctx.store.companion.annotations
		this.marks = annotations.filter((a) => a.type === 'redaction').length
		this.#hasAreas = annotations.some((a) => a.type === 'redaction' && !a.text)
		this.#marked = annotations.flatMap((a) => (a.type === 'redaction' && a.text ? [comparedWith(a.text)] : [])).filter((phrase) => phrase !== null)
		this.covers = annotations.filter((a) => a.type === 'cover').length
		this.moved = annotations.some((a) => a.type === 'piece')
	}

	/** Reads the original and how it is protected. */
	async load(): Promise<void> {
		try {
			this.#bytes = new Uint8Array(await this.ctx.app.vault.readBinary(this.ctx.pdfFile))
			const encryption = await readEncryption(this.#bytes)
			let needsOpenPassword = false
			if (encryption.encrypted) {
				try {
					await openForWrite(this.#bytes, '')
				} catch (error) {
					// The one expected failure: it needs its open password, which the dialog then asks for.
					if (!(error instanceof PasswordError)) throw error
					needsOpenPassword = true
				}
			}
			this.protection = { encrypted: encryption.encrypted, needsOpenPassword, printingRefused: encryption.permissions?.printing === false }
			// The view's password may be the owner password: the fields show each where it belongs.
			if (encryption.encrypted) this.choices.password = await sortPasswords(this.#bytes, this.choices.password)
			this.phase = 'asking'
		} catch (error) {
			this.#fail(error)
			this.phase = 'asking'
		}
	}

	/** Sets one *What to include* choice. */
	include(key: keyof CopyInclude, on: boolean) {
		this.choices.include = { ...this.choices.include, [key]: on }
	}

	/** Why Save or Print can't run yet, in words; null when it can. */
	get blocked(): string | null {
		if (this.phase !== 'asking' || !this.#bytes) return 'Reading the PDF…'
		if (this.kind !== 'print' && !cleanFileName(this.choices.fileName)) return 'Give the copy a file name.'
		const password = passwordProblem(this.kind, this.protection.needsOpenPassword, this.choices.password)
		if (password) return password
		if (this.kind === 'redacted' && !this.marks) return 'Nothing is marked for redaction.'
		if (this.kind === 'print' && this.protection.printingRefused && !this.choices.password.owner) return 'This PDF’s owner doesn’t allow printing it; its owner password lifts that.'
		return null
	}

	/** That the marks are left out, when they are; null when they're applied, or there are none. */
	get unappliedNote(): string | null {
		if (!this.marks || this.choices.include.redactions) return null
		const [marks, cover] = this.marks === 1 ? ['Your redaction mark isn’t', 'it covers'] : [`Your ${this.marks} redaction marks aren’t`, 'they cover']
		const where = this.kind === 'print' ? 'on paper. To print without it, save a redacted copy and print that' : 'in the copy'
		return `${marks} applied: what ${cover} can be read ${where}.`
	}

	/** What a mark on an area does and doesn't do, when such marks are applied; null when none is. */
	get areaNote(): string | null {
		if (!this.choices.include.redactions || !this.#hasAreas) return null
		return 'A mark drawn over an area removes what lies under it there. It doesn’t look for the same words elsewhere: mark those too, for example with Redact every match.'
	}

	/** What to say of the copy's file name: that it repeats words marked in the PDF; null when it doesn't. */
	get nameNote(): string | null {
		if (!this.choices.include.redactions || !holds([this.choices.fileName], this.#marked)) return null
		return 'This name repeats words you marked for redaction.'
	}

	/** Writes the copy (or prints it), and shows what came of it. It goes on when the dialog is closed. */
	submit(): Promise<void> {
		return whileWorking('a copy of a PDF', () => this.#submit())
	}

	async #submit(): Promise<void> {
		const bytes = this.#bytes
		if (this.blocked || !bytes) return
		this.phase = 'working'
		this.error = null
		const { store } = this.ctx
		try {
			if (this.protection.encrypted) {
				// What was typed may be the other password than its field says: sorted, and asked again if need be.
				this.choices.password = await sortPasswords(bytes, this.choices.password)
				const problem = passwordProblem(this.kind, this.protection.needsOpenPassword, this.choices.password)
				if (problem) {
					this.error = problem
					this.phase = 'asking'
					return
				}
			}
			await this.#checkOwnerPassword(bytes)
			const { include } = this.choices
			if (include.text || include.shapes || include.snippets) await this.ctx.textsReady?.()
			await store.flush()
			const options = copyOptions(this.kind, this.choices, this.protection.encrypted, this.ctx.comments?.())
			const redacting = (options.include.redactions && this.marks > 0) || (options.include.covers && options.covers === 'redact' && this.covers > 0)
			const { buildCopy } = await import('../write/copy')
			// (Last before the annotations are read: it takes the text boxes' values as they are now.)
			const runtime = await copyRuntime(this.ctx, redacting)
			const { companion } = store
			try {
				const result = await buildCopy(bytes, companion, options, runtime.deps)
				const { found, map, ...seen } = await this.#look(result, companion)
				const summary = result.redactionReport ? checkSummary(result.redactionReport.check, seen) : { passed: [], failed: [] }
				// (Once each: the dialog tells them apart by their words.)
				const notes = [...new Set([...runtime.notes, ...(result.bytes ? textNotes(this.kind, runtime.texts(result.leftOut)) : []), ...result.notes, ...(result.redactionReport?.check.notes ?? [])])]
				const problems = result.redactionReport?.finishProblems ?? []
				const check = result.redactionReport?.check
				const toRead = check ? [elsewhereNote(seen), unreadNote(check), picturedNote(seen)].filter((note) => note !== null) : []
				if (!result.bytes) {
					if (problems.length) summary.failed.push({ title: 'The finished copy', problems })
					this.outcome = { notes, toRead, ...summary }
					this.phase = 'done'
					return
				}
				if (this.kind === 'print') {
					const { printPages } = await import('./print')
					// (The dialog closes on printing: what the paper won't have, a signature say, is said before it's printed.)
					const missing = printNotice(notes)
					if (missing) new Notice(missing, 0)
					await printPages(result.bytes)
					this.close()
					return
				}
				const outcome = { notes, toRead, ...summary }
				if (seen.elsewhere.length) {
					this.#waiting = { bytes: result.bytes, outcome, found, map }
					this.elsewhere = seen.elsewhere
					// (A pattern draws them, say, and may draw them often.)
					this.unmarkable = found.length ? null : 'They can’t be marked from here, as nobody can tell where on the page they are drawn. Look at it, and mark an area over them there.'
					this.phase = 'elsewhere'
					if (this.#closed) new Notice(`No copy was made: the words you marked also stand unmarked on ${pagesInWords(this.elsewhere)}. Save it again to choose what happens there.`, 0)
					return
				}
				await this.#write(result.bytes, outcome)
			} finally {
				await runtime.close()
			}
		} catch (error) {
			this.#fail(error)
			this.phase = 'asking'
		}
	}

	/**
	 * What a redacted copy shows of the marked words, looked for in the text the pane reads as well: it has them in the
	 * order they're read, and the words recognised in a picture.
	 *
	 * @returns also where that search found them, to mark them there, and the `pageMap` that is of
	 */
	async #look({ redactionReport }: CopyResult, { annotations, header }: Companion): Promise<SeenPages & { found: TextMatchRects[]; map: number }> {
		const seen = { elsewhere: [] as number[], pictured: [] as number[], isUnsearched: false, found: [] as TextMatchRects[], map: header.pageMap }
		const beside = redactionReport?.beside
		if (!beside || !this.choices.include.redactions || !this.#marked.length) return seen
		const recognised = new Set<number>()
		try {
			const { texts } = this.ctx.store
			const pages = (await texts?.pages()) ?? []
			pages.forEach((page, i) => page.recognised && recognised.add(i + 1))
			// (A search reads what the copy doesn't have as well: hidden layers, and what is outside the visible page.)
			if (texts) seen.found = (await unmarkedWords(texts, annotations, redactionReport.areas)).filter((words) => recognised.has(words.page) || beside.isDrawn(words))
		} catch (error) {
			// (The copy is made: what the pane can't tell any more, its tab closed say, the person is told to read.)
			console.error('[Oxidian] PDFs: the pages’ text couldn’t be searched for marked words', error)
			seen.isUnsearched = true
		}
		// (Where a search doesn't find them, or not where they're drawn, the very letters left are marked.)
		seen.found.push(...beside.elsewhere.filter(({ page, rects }) => rects.length && !areUnder(rects, seen.found.filter((words) => words.page === page).flatMap((words) => words.rects))))
		seen.elsewhere = pagesShowing([...seen.found, ...beside.elsewhere], this.choices.include.pieces ? placedPieces(annotations) : [])
		seen.pictured = [...new Set([...beside.pictured, ...recognised])].sort((a, b) => a - b)
		return seen
	}

	/** Writes the finished copy beside the original, opens it, and shows what came of it. */
	async #write(bytes: Uint8Array, outcome: CopyOutcome): Promise<void> {
		const { app, pdfFile } = this.ctx
		const path = freePath(pdfFile.parent?.path ?? '', cleanFileName(this.choices.fileName), (p) => app.vault.getAbstractFileByPath(p) !== null)
		const file = await app.vault.createBinary(path, bytes.slice().buffer)
		await app.workspace.getLeaf('tab').openFile(file)
		this.outcome = { ...outcome, path }
		if (this.#closed && outcome.toRead.length) new Notice([`Saved “${file.name}”.`, ...outcome.toRead].join(' '), 0)
		if (!outcome.notes.length && !outcome.passed.length) {
			new Notice(`Saved “${file.name}”.`)
			this.close()
			return
		}
		this.phase = 'done'
	}

	/** Writes the copy that waits, marked words standing elsewhere in it (`elsewhere`). */
	async saveAsItIs(): Promise<void> {
		const waiting = this.#waiting
		if (this.phase !== 'elsewhere' || !waiting) return
		this.phase = 'working'
		try {
			await whileWorking('a copy of a PDF', () => this.#write(waiting.bytes, waiting.outcome))
		} catch (error) {
			this.#fail(error)
			this.phase = 'asking'
		}
		this.#waiting = null
	}

	/** Marks the marked words where they were found, and makes the copy again. Where that can't be done, it says so and asks on. */
	async markElsewhere(): Promise<void> {
		const waiting = this.#waiting
		if (this.phase !== 'elsewhere' || this.unmarkable || !waiting) return
		this.phase = 'working'
		const { store, redaction } = this.ctx
		try {
			const marks = redactionsFromMatches(waiting.found, { map: waiting.map, newId, color: redaction?.color, label: redaction?.label.trim() || undefined })
			// (One undo step in the pane, when it has one.)
			const change = this.ctx.changeMarks ?? ((edit: (companion: Companion) => Companion) => store.change(edit))
			if (store.companion.header.pageMap !== waiting.map) this.unmarkable = 'The PDF’s pages changed meanwhile. Cancel, and save the copy again.'
			else if (!change((c) => ({ ...c, annotations: [...c.annotations, ...marks] }))) this.unmarkable = 'The annotations can’t be changed right now.'
			else {
				this.marks += marks.length
				this.#waiting = null
				this.phase = 'asking'
				await this.submit()
				return
			}
		} catch (error) {
			console.error('[Oxidian] PDFs: marking the marked words elsewhere failed', error)
			this.unmarkable = `They couldn’t be marked: ${error instanceof Error ? error.message : String(error)}`
		}
		this.phase = 'elsewhere'
	}

	/** The dialog was closed: a question it comes to, or what goes wrong, is told in a notice. */
	dispose() {
		this.#closed = true
	}

	/**
	 * A typed owner password that doesn't open the original is refused before any work: for a copy that
	 * keeps the protection (it would silently lose the limits), and for printing a PDF that refuses it.
	 */
	async #checkOwnerPassword(bytes: Uint8Array) {
		const { password } = this.choices
		const printing = this.kind === 'print' && this.protection.printingRefused
		if (!this.protection.encrypted || !password.owner || !(printing || password.keep)) return
		if (await isOwnerPassword(bytes, password.owner, password.open)) return
		throw new Error(printing ? 'That owner password is wrong.' : 'That owner password is wrong. Leave it empty to keep only the open password (the copy then has no limits).')
	}

	/** Shows why it failed: words for what the person can fix, the error's own words otherwise. */
	#fail(error: unknown) {
		if (error instanceof PasswordError) this.error = error.reason === 'wrong' ? 'The password is wrong.' : 'Type the PDF’s password.'
		else if (error instanceof Error && passwordErrors.has(error.name)) this.error = error.message
		else {
			console.error('[Oxidian] PDFs: saving a copy failed', error)
			this.error = `The copy couldn’t be made: ${error instanceof Error ? error.message : String(error)}`
		}
		if (this.#closed) new Notice(this.error, 0)
	}
}
