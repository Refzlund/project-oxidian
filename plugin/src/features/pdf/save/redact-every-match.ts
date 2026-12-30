import { Modal } from 'obsidian'
import { mount, unmount } from 'svelte'
import { RedactDialogModel } from './redact-dialog.svelte'
import RedactDialog from './RedactDialog.svelte'
import type { SaveContext } from './save-context'
import { holdsWhileOpen } from '../../../shared/held-work'

/**
 * *Redact every match*: marks every match of words or a pattern in the PDF for redaction (one change of
 * the companion note). The marks are applied only by *Save a redacted copy* (`save-copy.ts`).
 */
export function openRedactDialog(ctx: SaveContext): void {
	const modal = new Modal(ctx.app)
	modal.setTitle('Redact every match')
	const close = () => modal.close()
	const model = new RedactDialogModel(ctx, close)
	const component = mount(RedactDialog, { target: modal.contentEl, props: { model, cancel: close } })
	modal.onClose = () => void unmount(component)
	holdsWhileOpen(modal, 'words to redact')
	modal.open()
}
