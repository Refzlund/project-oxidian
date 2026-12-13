import { Notice, type App, type TFile } from 'obsidian'
import { toolList } from '../tools/catalog'
import { registerViewActions, runTool } from '../tools/register'
import { PdfView } from './pdf-view'
import type { PdfMenuItem, PdfViewContext, PdfViewExtension } from './extensions'

/*
	The *PDF tools* (`features/pdf/tools`) in the PDF view's more menu, one item per tool in their own section,
	run on the PDF shown with the password the view opened it with. Also tells the tools how *Sign* and *Redact*
	open a PDF in the view: open it, then run the view's own command for the tool.

	→ NOTE: the design puts these in a *PDF tools* menu at the top right; until the view has a slot for a second
	  top-right menu they are a section of the more menu, which is the same click away.
*/

/** The view's command for a tool that works in the view (`sign-pdf` is the snippets' Sign; `redact-pdf` the Redact tool). */
const viewCommands = { sign: 'project-oxidian:sign-pdf', redact: 'project-oxidian:redact-pdf' } as const

/** The more-menu items: every tool except those already offered elsewhere in the menu. */
const items: PdfMenuItem[] = toolList.map((tool) => ({
	id: `pdf-tool-${tool.id}`,
	title: `${tool.name}…`,
	icon: tool.icon,
	section: 'pdf-tools',
	when: (ctx) => !!ctx.pdf,
	run: (ctx) => {
		const pdf = ctx.pdf
		if (!pdf) return
		const currentPage = pageInMiddle(ctx)
		void runTool(tool.id, ctx.app, [pdf.file], { ...(ctx.password ? { password: ctx.password } : {}), ...(currentPage ? { currentPage } : {}) })
	}
}))

/**
 * The page in the middle of the view, which crop, PDF to images and the page-numbers preview start from;
 * null when the middle is beside the pages.
 */
function pageInMiddle(ctx: PdfViewContext): number | null {
	const box = ctx.el.getBoundingClientRect()
	const world = ctx.worldAt(box.left + box.width / 2, box.top + box.height / 2)
	return world ? (ctx.pageAt(world)?.page ?? null) : null
}

/** The tools in every PDF view's more menu. */
export const toolsExtension: PdfViewExtension = { id: 'pdf-tools', moreMenu: items }

/**
 * Opens a PDF in Oxidian's view (in the active pane), then runs the view's command for a tool.
 * @returns whether the command ran; false when the view or the command isn't there (the plugin's
 *   feature that owns it is off), so the caller can say so
 */
async function openWith(app: App, file: TFile, command: string): Promise<boolean> {
	const leaf = app.workspace.getLeaf(false)
	await leaf.openFile(file)
	if (!(leaf.view instanceof PdfView)) return false
	app.workspace.setActiveLeaf(leaf, { focus: true })
	const commands = (app as unknown as { commands?: { executeCommandById?(id: string): boolean } }).commands
	return commands?.executeCommandById?.(command) ?? false
}

/** Lets *Sign* and *Redact* on the tools page and in commands open their PDF in the view. Returns a remover. */
export function registerToolViewActions(app: App): () => void {
	return registerViewActions({
		sign: async (file) => {
			if (!(await openWith(app, file, viewCommands.sign))) new Notice('Sign works in Oxidian’s PDF view, which isn’t showing this PDF.')
		},
		redact: async (file) => {
			if (!(await openWith(app, file, viewCommands.redact))) new Notice('Redact works in Oxidian’s PDF view, which isn’t showing this PDF.')
		}
	})
}
