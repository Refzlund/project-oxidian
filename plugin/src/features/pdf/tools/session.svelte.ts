/*
	──────────────────────────────
	   A tool dialog's live state
	──────────────────────────────
	What every tool dialog shares: the PDF it works on (read once, unlocked with its password when it has
	one) and the run of its action (busy, a progress line, the error a failure left). Dialog components
	show these; they hold no logic of their own.

	→ KEY: a failed run shows its error in the dialog and logs it with its cause; the dialog stays open
	  so the person can change an option and try again. No file is half-written (each is made in memory
	  first), but a tool that writes several files (Split, PDF to images) can stop partway, and the files
	  it already wrote stay; and *Apply* says so when the PDF changed but its annotations note couldn't
	  follow (`applyInPlace`).
*/

import type { App, TFile } from 'obsidian'
import type { PdfDocument } from '../render/pdfjs-types'
import { PasswordError, readEncryption, type EncryptionInfo } from '../write/load'
import { ToolCancelled } from './cancelled'
import { pdfShape } from './engine'
import { openPreview, type PreviewDocument } from './pdfjs-pages'
import { hasLimits, type KnownPasswords } from './in-place'
import { unlockingWith } from '../write/password-role'
import { knownPasswords, rememberPasswords } from './passwords'
import { readBytes } from './vault-io'
import { whileWorking } from '../../../shared/held-work'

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
	/**
	 * The owner password, when that is what was typed and the open password can't be worked out from it
	 * (AES-256). It opens the file but can't be what a rewritten file opens with, so the input stays
	 * locked until the open password is given too, unless the tool only reads it (`readOnly`).
	 */
	ownerOnly = $state<string | undefined>(undefined)

	/**
	 * @param readOnly - nothing the tool makes carries this PDF's password (pictures, a note, a copy with a
	 *   new password or none, pages inserted into another PDF), so its owner password alone is enough
	 */
	constructor(
		readonly file: TFile,
		readonly bytes: Uint8Array,
		readonly encryption: EncryptionInfo,
		readonly readOnly = false
	) {}

	/** Whether it still needs its password before anything can be done. */
	get locked(): boolean {
		return this.encryption.encrypted && !this.passwords && !(this.readOnly && this.ownerOnly !== undefined)
	}

	/** The password that opens it now (the owner password when given: it opens everything). */
	get password(): string | undefined {
		return this.passwords?.owner || this.passwords?.user || (this.readOnly ? this.ownerOnly : undefined)
	}

	/** What the password field asks, after what the last password did. */
	get prompt(): string {
		if (this.wrong) return 'That password isn’t right. Try again:'
		if (this.ownerOnly !== undefined) return 'That is its owner password. Type the password it opens with too, so what you make keeps it:'
		return `${this.file.name} is protected. Its password:`
	}

	/**
	 * Tries a password and, when it opens the PDF, keeps what it unlocks (`unlockingWith`; for this
	 * session too) and reads the pages. An owner password whose open password can't be worked out is kept
	 * as `ownerOnly` and leaves the input locked until the open password is given, unless the tool only
	 * reads it: tools write the open password back, and putting the owner password there instead would
	 * lock the file to everyone who only knows the real one.
	 *
	 * @returns whether the input is now unlocked
	 */
	async unlock(password: string): Promise<boolean> {
		const shape = await this.#shapeWith(password)
		this.wrong = !shape
		if (!shape) return false

		const unlocking = await unlockingWith(this.bytes, password, this.ownerOnly)
		if (unlocking.kind === 'owner-only') {
			this.ownerOnly = unlocking.owner
			if (!this.readOnly) return false
		} else {
			this.ownerOnly = undefined
			this.passwords = unlocking.passwords
			rememberPasswords(this.file.path, unlocking.passwords)
		}
		this.pages = shape.pages
		this.headings = shape.headings
		return true
	}

	/** The PDF's pages and headings read with a password, or null when it doesn't open with it. */
	async #shapeWith(password: string): Promise<Awaited<ReturnType<typeof pdfShape>> | null> {
		try {
			return await pdfShape(this.bytes, password)
		} catch (error) {
			if (!(error instanceof PasswordError)) throw error
			return null
		}
	}

	/**
	 * Reads the pages of an open PDF, or unlocks a protected one with the passwords already known.
	 *
	 * @param known - passwords this session already worked out (`passwords.ts`); trusted as they are
	 * @param given - a password from elsewhere (the PDF view's): checked like a typed one
	 */
	async open(known?: KnownPasswords, given?: string): Promise<void> {
		if (!this.encryption.encrypted) {
			const shape = await pdfShape(this.bytes)
			this.pages = shape.pages
			this.headings = shape.headings
			return
		}
		const shape = known && (await this.#shapeWith(known.owner || known.user))
		if (known && shape) {
			this.passwords = known
			this.pages = shape.pages
			this.headings = shape.headings
			return
		}
		if (given !== undefined && (await this.unlock(given))) return
		// A PDF that only limits printing or copying opens with an empty password: nothing to ask for.
		if (this.ownerOnly === undefined) await this.unlock('')
		// Nobody typed anything yet, so nothing was wrong.
		this.wrong = false
	}

	/** Whether it has permission limits that a copy can't keep, because its owner password isn't known. */
	get limitsAtRisk(): boolean {
		return this.encryption.encrypted && hasLimits(this.encryption.permissions) && !(this.passwords?.owner ?? this.ownerOnly)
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
 * @param password - the password the PDF view opened it with (either of its two), when the tool was
 *   started from the view
 * @param readOnly - the tool only reads it (`InputPdf`)
 */
export async function loadInput(app: App, file: TFile, password?: string, readOnly = false): Promise<InputPdf> {
	const bytes = await readBytes(app, file)
	const input = new InputPdf(file, bytes, await readEncryption(bytes), readOnly)
	await input.open(knownPasswords(file.path), password)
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
			await whileWorking('a PDF tool', action)
			return true
		} catch (error) {
			// The person cancelled before anything was written: said in the dialog, which stays open; not a failure.
			if (!(error instanceof ToolCancelled)) console.error(`[Oxidian] PDF tools: ${label} failed`, error)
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
 * @param ask - asks for the password (`pick.ts` `askPassword`), saying `input.prompt`
 * @param options - `readOnly`: the tool only reads it (`InputPdf`); `password`: the one the PDF view opened
 *   it with, tried first
 * @returns the input, unlocked; null when the person gave up
 */
export async function loadUnlocked(app: App, file: TFile, ask: (input: InputPdf) => Promise<string | null>, options: { readOnly?: boolean; password?: string } = {}): Promise<InputPdf | null> {
	const input = await loadInput(app, file, options.password, options.readOnly)
	while (input.locked) {
		const password = await ask(input)
		if (password === null) return null
		await input.unlock(password)
	}
	return input
}
