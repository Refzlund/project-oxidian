import { Modal } from 'obsidian'
import { mount, unmount } from 'svelte'
import type { CopyKind } from './copy-choices'
import { CopyDialogModel } from './copy-dialog.svelte'
import CopyDialog from './CopyDialog.svelte'
import type { SaveContext } from './save-context'
import { holdsWhileOpen } from '../../../shared/held-work'

/*
	──────────────────────────────
	   Save a copy, the entries
	──────────────────────────────
	What the PDF view's more menu and the PDF tools call (Docs/PDFs (design).md → Saving a copy, Redact).
	Each opens the copy dialog (`CopyDialog.svelte`) for its kind; Print is `print.ts`.
*/

/** Each dialog's title. */
const titles: Record<CopyKind, string> = {
	annotated: 'Save a copy with changes',
	redacted: 'Save a redacted copy',
	print: 'Print'
}

/** Opens the copy dialog of a kind over a PDF pane. */
export function openCopyDialog(ctx: SaveContext, kind: CopyKind): void {
	const modal = new Modal(ctx.app)
	modal.setTitle(titles[kind])
	modal.modalEl.addClass('oxidian-pdf-copy-modal')
	const close = () => modal.close()
	const model = new CopyDialogModel(ctx, kind, close)
	const component = mount(CopyDialog, { target: modal.contentEl, props: { model, cancel: close } })
	modal.onClose = () => void unmount(component)
	holdsWhileOpen(modal, 'a copy of a PDF being chosen')
	modal.open()
}

/**
 * *Save a copy with changes*: the companion's annotations, chosen by kind, in a new PDF next to the
 * original (`Paper (annotated).pdf`), which is then opened.
 */
export function openSaveCopyDialog(ctx: SaveContext): void {
	openCopyDialog(ctx, 'annotated')
}

/**
 * *Save a redacted copy*: the redaction marks applied in a new PDF (`Paper (redacted).pdf`), written only
 * when it passes its check, whose passed parts the dialog then lists.
 */
export function saveRedactedCopyDialog(ctx: SaveContext): void {
	openCopyDialog(ctx, 'redacted')
}
