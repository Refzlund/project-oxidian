/*
	──────────────────────────────
	       The PDF tools page
	──────────────────────────────
	A pane listing every tool as a card, like iLovePDF's home page (Docs/PDFs (design).md → PDF tools).
	A card opens its tool; PDFs dragged from Obsidian's file list onto a card go to that tool, and photos
	dropped from the computer onto *Scan to PDF* start a scan with them.

	→ GOTCHA: Obsidian's own drags (files from the file list) don't carry the files in the drop's data;
	  Obsidian keeps them in its internal `dragManager`, read here with every step guarded.
*/

import { ItemView, Notice, type App, type TFile, type WorkspaceLeaf } from 'obsidian'
import { mount, unmount } from 'svelte'
import { tools, type ToolId } from './catalog'
import ToolsPage from './ToolsPage.svelte'
import { isPdfFile } from './vault-io'

/** The page's view type. */
export const pdfToolsViewType = 'oxidian-pdf-tools'

/** Starts a tool from the page: on PDFs from the vault, or (scan) photos from the computer. */
export type StartTool = (id: ToolId, files: TFile[], photos?: File[]) => void

/** What Obsidian's drag manager holds while files from its file list are dragged. */
interface Draggable {
	type?: string
	file?: unknown
	files?: unknown[]
}

/** The vault PDFs being dragged from Obsidian's file list, if any. */
export function draggedPdfs(app: App): TFile[] {
	const dragged = (app as unknown as { dragManager?: { draggable?: Draggable | null } }).dragManager?.draggable
	const files = dragged?.type === 'file' ? [dragged.file] : dragged?.type === 'files' ? (dragged.files ?? []) : []
	return files.filter((file): file is TFile => isPdfFile(file))
}

/** The *PDF tools* page. */
export class PdfToolsView extends ItemView {
	#page: ReturnType<typeof mount> | null = null

	constructor(
		leaf: WorkspaceLeaf,
		private readonly start: StartTool
	) {
		super(leaf)
	}

	getViewType() {
		return pdfToolsViewType
	}

	getDisplayText() {
		return 'PDF tools'
	}

	getIcon() {
		return 'lucide-file-cog'
	}

	async onOpen() {
		this.contentEl.addClass('oxidian-pdf-tools-page')
		this.#page = mount(ToolsPage, { target: this.contentEl, props: { run: (id: ToolId) => this.start(id, []), drop: (id: ToolId, event: DragEvent) => this.#drop(id, event) } })
	}

	async onClose() {
		if (this.#page) await unmount(this.#page)
		this.#page = null
		this.contentEl.empty()
	}

	/** Hands what was dropped on a card to its tool. */
	#drop(id: ToolId, event: DragEvent) {
		if (id === 'scan') {
			const photos = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith('image/'))
			if (photos.length) return this.start(id, [], photos)
		}
		const pdfs = draggedPdfs(this.app)
		if (!pdfs.length) {
			new Notice(id === 'scan' ? 'Drop photos of pages here.' : 'Drag PDFs here from Obsidian’s file list.')
			return
		}
		this.start(id, tools[id].input === 'many' ? pdfs : pdfs.slice(0, 1))
	}
}

/** Opens the *PDF tools* page in a new tab, or shows it where it is already open. */
export async function openToolsPage(app: App): Promise<void> {
	const leaf = app.workspace.getLeavesOfType(pdfToolsViewType)[0] ?? app.workspace.getLeaf('tab')
	await leaf.setViewState({ type: pdfToolsViewType, active: true })
	await app.workspace.revealLeaf(leaf)
}
