import type { App, TFile } from 'obsidian'
import type { BoxElement } from '@oxidian/drawing/model'
import type { Companion } from '../core/types'
import type { PageTexts } from '../render/page-text'
import type { ExportComment } from '../write/annotations'

/*
	──────────────────────────────
	    What the save tools need
	──────────────────────────────
	The narrow view of a PDF pane that *Save a copy*, *Print* and *Redact* take, so they don't depend on the
	view itself (its extension API wires them in). A `CompanionStore` (`store/companion-store.svelte.ts`) is
	a `SaveStore` as it is.
*/

/** The parts of a PDF's companion store the save tools use. */
export interface SaveStore {
	/** The annotations now (replaced on every change, never mutated). */
	readonly companion: Companion
	/** Changes are refused (the annotations wait for their PDF, or are still being read). */
	readonly readOnly: boolean
	/** The PDF's page texts, from a pane showing it; null when none can read them. */
	readonly texts: PageTexts | null
	/** Writes unsaved changes now. */
	flush(): Promise<void>
	/** Changes the companion (one save for the whole change); false when changes are refused. */
	change(edit: (companion: Companion) => Companion, origin?: unknown): boolean
}

/** A text box or shape label as the pane shows it. */
export interface ShownText {
	/** Its text, plain, its `{{variables}}` and answers worked out. */
	text: string
	/** Every value in it is there: none is still being read or worked out, or gave up. */
	ready: boolean
	/** Some of what it says is read from another note. */
	fromOtherNotes: boolean
}

/** A PDF pane, as the save tools see it. */
export interface SaveContext {
	app: App
	/** The original PDF; never changed. */
	pdfFile: TFile
	store: SaveStore
	/**
	 * The password the view opened the PDF with, when it asked for one: its open password OR its owner
	 * password (either opens it). The save tools sort out which (`copy-passwords.ts`).
	 */
	password?: string
	/** The comment threads on the PDF's pages, from the shared comments system, for the copy. */
	comments?: () => ExportComment[]
	/**
	 * The text boxes and shape labels as the pane shows them at the call, their `{{variables}}` and answers worked out:
	 * ask as `store.companion` is read, so both are of one moment. Without it they are copied as typed.
	 */
	shownTexts?(): ((element: BoxElement) => ShownText) | undefined
	/** Waits, a few seconds at most, for values `shownTexts` would find not ready. */
	textsReady?(): Promise<void>
	/**
	 * The box colour (`#rrggbb`) and label new redaction marks get (Settings → PDFs → Redaction), which *Redact
	 * every match* starts from; black and unlabelled when not given.
	 */
	redaction?: { color: string; label: string }
	/** Whether pictures cover most of a page (1-based), whatever text it has: words in them can't be searched. */
	mostlyPicture?(page: number): Promise<boolean>
	/**
	 * Changes the companion as one step of the pane's undo (`view/mark-history.ts`), as `store.change` otherwise
	 * does: what *Redact every match* marks is undone by Ctrl/Cmd+Z in the pane. False when changes are refused.
	 * Absent where there is no pane's undo: `store.change` is used.
	 */
	changeMarks?(edit: (companion: Companion) => Companion): boolean
}
