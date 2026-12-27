import { Notice } from 'obsidian'
import type { CopyInclude } from '../write/copy'
import { isOwnerPassword, openForWrite, PasswordError, readEncryption } from '../write/load'
import { comparedWith, holds, type Compared } from '../write/same-words'
import { checkSummary, cleanFileName, copyOptions, defaultChoices, freePath, passwordProblem, printNotice, textNotes, unreadNote, type CopyChoices, type CopyKind } from './copy-choices'
import { copyRuntime } from './copy-deps'
import { sortPasswords } from './copy-passwords'
import type { SaveContext } from './save-context'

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

/** Where the dialog is: reading the PDF, asking, working, showing what came of it. */
export type CopyPhase = 'loading' | 'asking' | 'working' | 'done'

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
	/** The pages the check couldn't read, in words; null when it read all. */
	unread: string | null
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
	/** Redaction marks and cleared areas in the companion, for the dialog's words. */
	readonly marks: number
	readonly covers: number
	/** Whether parts of its pages were moved. */
	readonly moved: boolean

	#bytes: Uint8Array | null = null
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

	/** Writes the copy (or prints it), and shows what came of it. */
	async submit(): Promise<void> {
		const bytes = this.#bytes
		if (this.blocked || !bytes) return
		this.phase = 'working'
		this.error = null
		const { app, store, pdfFile } = this.ctx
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
			try {
				const result = await buildCopy(bytes, store.companion, options, runtime.deps)
				const summary = result.redactionReport ? checkSummary(result.redactionReport.check) : { passed: [], failed: [] }
				// (Once each: the dialog tells them apart by their words.)
				const notes = [...new Set([...runtime.notes, ...(result.bytes ? textNotes(this.kind, runtime.texts(result.leftOut)) : []), ...result.notes, ...(result.redactionReport?.check.notes ?? [])])]
				const problems = result.redactionReport?.finishProblems ?? []
				const unread = result.redactionReport ? unreadNote(result.redactionReport.check) : null
				if (!result.bytes) {
					if (problems.length) summary.failed.push({ title: 'The finished copy', problems })
					this.outcome = { notes, unread, ...summary }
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
				const folder = pdfFile.parent?.path ?? ''
				const path = freePath(folder, cleanFileName(this.choices.fileName), (p) => app.vault.getAbstractFileByPath(p) !== null)
				const file = await app.vault.createBinary(path, result.bytes.slice().buffer)
				await app.workspace.getLeaf('tab').openFile(file)
				this.outcome = { path, notes, unread, ...summary }
				if (!notes.length && !summary.passed.length) {
					new Notice(`Saved “${file.name}”.`)
					this.close()
					return
				}
				this.phase = 'done'
			} finally {
				await runtime.close()
			}
		} catch (error) {
			this.#fail(error)
			this.phase = 'asking'
		}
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
	}
}
