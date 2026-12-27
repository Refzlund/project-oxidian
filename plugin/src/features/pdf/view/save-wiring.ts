import { printPdf } from '../save/print'
import { openRedactDialog } from '../save/redact-every-match'
import type { SaveContext } from '../save/save-context'
import { openSaveCopyDialog, saveRedactedCopyDialog } from '../save/save-copy'
import { shownTexts, textsReady } from '../text-values/extension'
import { extensionExportComments, type PdfMenuItem, type PdfViewContext, type PdfViewExtension } from './extensions'
import { changeMarks } from './mark-history'

/*
	*Save a copy*, *Save a redacted copy*, *Print* and *Redact every match* (`features/pdf/save`) in the PDF
	view's more menu, through the extension API. They get the open PDF's narrow side (`SaveContext`).
	*Redact every match* is in the *PDF tools* menu instead, as the design puts it, after the tools
	(`tools-wiring.ts`, which also runs *Save a copy* and *Print* from the tools' list).
*/

/** The open PDF as the save tools see it; null while none is open. */
export function saveContext(ctx: PdfViewContext): SaveContext | null {
	const pdf = ctx.pdf
	if (!pdf) return null
	const { redactColour, redactLabel } = ctx.plugin.settings.data.pdf
	return {
		app: ctx.app,
		pdfFile: pdf.file,
		store: pdf.store,
		redaction: { color: redactColour, label: redactLabel },
		comments: () => extensionExportComments(ctx),
		shownTexts: () => shownTexts(ctx),
		textsReady: () => textsReady(ctx),
		mostlyPicture: (page) => pdf.layer.mostlyPicture(page),
		changeMarks: (edit) => changeMarks(() => ctx.pdf?.store, ctx.session, edit, () => ctx.refused()),
		...(ctx.password ? { password: ctx.password } : {})
	}
}

/** A menu item running a save tool on the open PDF, in the menu's `section`. */
const item = (id: string, title: string, icon: string, run: (save: SaveContext) => void, section = 'save'): PdfMenuItem => ({
	id,
	title,
	icon,
	section,
	when: (ctx) => !!ctx.pdf,
	run: (ctx) => {
		const save = saveContext(ctx)
		if (save) run(save)
	}
})

/** The save tools in every PDF view's more menu, and *Redact every match* in its *PDF tools* menu. */
export const saveExtension: PdfViewExtension = {
	id: 'pdf-save',
	moreMenu: [
		item('save-copy', 'Save a copy…', 'lucide-file-down', openSaveCopyDialog),
		item('save-redacted-copy', 'Save a redacted copy…', 'lucide-file-lock-2', saveRedactedCopyDialog),
		item('print', 'Print…', 'lucide-printer', printPdf)
	],
	toolsMenu: [item('redact-every-match', 'Redact every match…', 'lucide-search-x', openRedactDialog, 'redact')]
}
