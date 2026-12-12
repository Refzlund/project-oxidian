/*
	──────────────────────────────
	   A tool dialog's live state
	──────────────────────────────
	What every tool dialog shares: the PDF it works on (read once, unlocked with its password when it has
	one) and the run of its action (busy, a progress line, the error a failure left). Dialog components
	show these; they hold no logic of their own.

	→ KEY: a failed run shows its error in the dialog and logs it with its cause; the dialog stays open
	  so the person can change an option and try again. Nothing half-written is left: every tool writes
	  its result only after it has been made in memory.
*/

import type { App, TFile } from 'obsidian'
import type { PdfDocument } from '../render/pdfjs-types'
import { PasswordError, readEncryption, type EncryptionInfo } from '../write/load'
import { pdfShape } from './engine'
import { openPreview, type PreviewDocument } from './pdfjs-pages'
import { hasLimits, type KnownPasswords } from './in-place'
import { knownPasswords, rememberPasswords } from './passwords'
import { readBytes } from './vault-io'

/** One input PDF: its bytes, how it is protected, and its passwords once given. */
export class InputPdf {
	/** Pages, once it is unlocked (0 before). */
	pages = $state(0)
	/** Top-level outline headings, for *Split at headings*. */
	headings = $state<{ title: string; page: number }[]>([])
	/** Its passwords, once they opened it; undefined for an open PDF. */
	passwords = $state<KnownPasswords | undefined>(undefined)
	/** The last password given was wrong. */
	wrong = $state(false)

	constructor(
		readonly file: TFile,
		readonly bytes: Uint8Array,
		readonly encryption: EncryptionInfo
	) {}

	/** Whether it still needs its password before anything can be done. */
	get locked(): boolean {
		return this.encryption.encrypted && !this.passwords
	}

	/** The password that opens it now (the owner password when given: it opens everything). */
	get password(): string | undefined {
		return this.passwords?.owner || this.passwords?.user
	}

	/**
	 * Tries a password and, when it opens the PDF, keeps it (for this session too) and reads the pages.
	 *
	 * @returns whether it opened
	 */
	async unlock(password: string): Promise<boolean> {
		try {
			const shape = await pdfShape(this.bytes, password)
			this.passwords = { user: password }
			rememberPasswords(this.file.path, this.passwords)
			this.pages = shape.pages
			this.headings = shape.headings
			this.wrong = false
			return true
		} catch (error) {
			if (!(error instanceof PasswordError)) throw error
			this.wrong = true
			return false
		}
	}

	/** Reads the pages of an open PDF (or one whose password is already known). */
	async open(known?: KnownPasswords): Promise<void> {
		if (!this.encryption.encrypted) {
			const shape = await pdfShape(this.bytes)
			this.pages = shape.pages
			this.headings = shape.headings
			return
		}
		if (known) {
			if (await this.unlock(known.owner || known.user)) this.passwords = known
			if (!this.locked) return
		}
		// A PDF that only limits printing or copying opens with an empty password: nothing to ask for.
		if (!(await this.unlock(''))) this.wrong = false
	}

	/** Whether it has permission limits that a copy can't keep, because its owner password isn't known. */
	get limitsAtRisk(): boolean {
		return this.encryption.encrypted && hasLimits(this.encryption.permissions) && !this.passwords?.owner
	}
}

/** What a tool's dialog says about an input whose limits a new file won't keep. */
export function limitsNote(input: InputPdf): string | null {
	if (!input.limitsAtRisk || input.locked) return null
	return input.passwords?.user
		? `${input.file.name} limits printing or copying. Without its owner password, the new PDF keeps its password but not those limits.`
		: `${input.file.name} opens without a password but limits printing or copying. Without its owner password, the new PDF has no limits.`
}

/**
 * Reads a PDF for a tool, unlocked when its password is known (given by the view, or typed earlier this
 * session).
 *
 * @param password - the password the PDF view opened it with, when the tool was started from the view
 */
export async function loadInput(app: App, file: TFile, password?: string): Promise<InputPdf> {
	const bytes = await readBytes(app, file)
	const input = new InputPdf(file, bytes, await readEncryption(bytes))
	await input.open(knownPasswords(file.path) ?? (password !== undefined ? { user: password } : undefined))
	return input
}

/** A dialog's run: busy while its action works, with a progress line and the error a failure left. */
export class ToolRun {
	busy = $state(false)
	progress = $state('')
	error = $state('')

	/**
	 * Runs an action, showing failures in the dialog.
	 *
	 * @param label - what failed, for the developer console: `compressing Paper.pdf`
	 * @returns whether it finished
	 */
	async run(label: string, action: () => Promise<void>): Promise<boolean> {
		if (this.busy) return false
		this.busy = true
		this.error = ''
		this.progress = ''
		try {
			await action()
			return true
		} catch (error) {
			console.error(`[Oxidian] PDF tools: ${label} failed`, error)
			this.error = error instanceof Error ? error.message : String(error)
			return false
		} finally {
			this.busy = false
			this.progress = ''
		}
	}
}

/** A button in a tool dialog's footer. */
export interface FrameAction {
	label: string
	/** The dialog's main action (Obsidian's accent button). */
	cta?: boolean
	/** A destructive action (Obsidian's warning button). */
	warning?: boolean
	disabled?: boolean
	onclick: () => void
}

/** A dialog's own PDF.js copy of its input, for previews: opened once the input is unlocked, closed with the dialog. */
export class PreviewHolder {
	/** Raw, not deeply reactive: PDF.js's document keeps private state a proxy would break. */
	doc = $state.raw<PdfDocument | null>(null)
	#opened: Promise<PreviewDocument> | null = null
	#closed = false

	/** Opens the preview of an unlocked input (once). */
	async open(input: InputPdf): Promise<void> {
		if (this.#opened || input.locked) return
		this.#opened = openPreview(input.bytes, input.password)
		const opened = await this.#opened
		if (this.#closed) opened.close()
		else this.doc = opened.doc
	}

	/** Closes it (the dialog closed). */
	close(): void {
		this.#closed = true
		this.doc = null
		this.#opened?.then(
			(opened) => opened.close(),
			// It never opened: the dialog already showed why.
			() => {}
		)
	}
}

/**
 * Reads a PDF and, when it is protected and its password isn't known, asks for it until it opens or the
 * person gives up.
 *
 * @param ask - asks for the password (`pick.ts` `askPassword`); `wrong` after a wrong one
 * @returns the input, unlocked; null when the person gave up
 */
export async function loadUnlocked(app: App, file: TFile, ask: (name: string, wrong: boolean) => Promise<string | null>): Promise<InputPdf | null> {
	const input = await loadInput(app, file)
	while (input.locked) {
		const password = await ask(file.name, input.wrong)
		if (password === null) return null
		await input.unlock(password)
	}
	return input
}
