/*
	──────────────────────────────
	        The PDF tools list
	──────────────────────────────
	Every PDF tool once: its id, name, icon, one-line description and what it takes. The commands, the
	*PDF tools* page's cards and the PDF view's *PDF tools* menu are all built from this list, so a tool
	added here appears in all three (Docs/PDFs (design).md → PDF tools).
*/

/** Every tool's id, in the order the page shows them. */
export const toolIds = ['organise', 'merge', 'split', 'crop', 'rotate', 'page-numbers', 'watermark', 'password', 'compress', 'images', 'markdown', 'searchable', 'scan', 'sign', 'redact', 'save-copy', 'print'] as const
export type ToolId = (typeof toolIds)[number]

/** What a tool works on. */
export type ToolInput =
	/** One PDF (the active one, or one picked). */
	| 'one'
	/** One or more PDFs, in an order (merge). */
	| 'many'
	/** Pictures, not PDFs (scan). */
	| 'images'

/** One tool as the page, the commands and the view's menu show it. */
export interface ToolSpec {
	id: ToolId
	name: string
	/** A Lucide icon name, with Obsidian's `lucide-` prefix. */
	icon: string
	/** One line on the tool's card. */
	description: string
	input: ToolInput
	/** Rewrites the original in place on *Apply* (page tools); every other tool writes a new file. */
	inPlace?: boolean
	/** Runs in the PDF view, which opens the PDF first: a tool of the view (sign, redact), or one that needs its annotations (save a copy, print). */
	inView?: boolean
	/** Nothing it makes carries the input's password (pictures, a note, a new password or none): the owner password alone opens the input. */
	readsOnly?: boolean
}

/** The tools, by id. */
export const tools: Record<ToolId, ToolSpec> = {
	organise: { id: 'organise', name: 'Organise pages', icon: 'lucide-layout-grid', description: 'Move, delete, duplicate, rotate and insert pages.', input: 'one', inPlace: true },
	merge: { id: 'merge', name: 'Merge PDFs', icon: 'lucide-combine', description: 'Join PDFs in the order you choose, with a page range for each.', input: 'many' },
	split: { id: 'split', name: 'Split PDF', icon: 'lucide-split', description: 'Split by ranges, every few pages, or at the headings of the outline.', input: 'one' },
	crop: { id: 'crop', name: 'Crop pages', icon: 'lucide-crop', description: 'Draw the visible box on a page and apply it to that page, all, odd or even pages.', input: 'one', inPlace: true },
	rotate: { id: 'rotate', name: 'Rotate pages', icon: 'lucide-rotate-cw', description: 'Turn pages a quarter at a time.', input: 'one', inPlace: true },
	'page-numbers': { id: 'page-numbers', name: 'Add page numbers', icon: 'lucide-list-ordered', description: 'Number pages at a position, from a first page and number, in a format.', input: 'one' },
	watermark: { id: 'watermark', name: 'Add a watermark', icon: 'lucide-stamp', description: 'Text or a picture over or under the pages, once or tiled.', input: 'one' },
	password: { id: 'password', name: 'Password', icon: 'lucide-lock', description: 'Add a password (AES-256) or remove a known one.', input: 'one', readsOnly: true },
	compress: { id: 'compress', name: 'Compress PDF', icon: 'lucide-file-down', description: 'Shrink pictures and pack the file. Shows the size before and after.', input: 'one' },
	images: { id: 'images', name: 'PDF to images', icon: 'lucide-image', description: 'Pages as PNG or JPEG at a chosen resolution, into a folder.', input: 'one', readsOnly: true },
	markdown: { id: 'markdown', name: 'PDF to Markdown', icon: 'lucide-file-text', description: 'A note from the PDF’s text: headings, paragraphs, lists, links and pictures.', input: 'one', readsOnly: true },
	searchable: { id: 'searchable', name: 'Make searchable', icon: 'lucide-scan-text', description: 'Read the text of scanned pages, so they can be searched, selected and quoted.', input: 'one' },
	scan: { id: 'scan', name: 'Scan to PDF', icon: 'lucide-scan-line', description: 'A PDF from photos or the camera, straightened and cleaned up.', input: 'images' },
	sign: { id: 'sign', name: 'Sign', icon: 'lucide-signature', description: 'Open the PDF with your signatures ready to place.', input: 'one', inView: true },
	redact: { id: 'redact', name: 'Redact', icon: 'lucide-square-slash', description: 'Open the PDF with the Redact tool: what you mark is really removed, in a copy.', input: 'one', inView: true },
	'save-copy': { id: 'save-copy', name: 'Save a copy', icon: 'lucide-file-down', description: 'A new PDF with your annotations in it: editable, or drawn into the pages.', input: 'one', inView: true },
	print: { id: 'print', name: 'Print', icon: 'lucide-printer', description: 'Print the PDF with your annotations, choosing what to include.', input: 'one', inView: true }
}

/** The tools in page order. */
export const toolList: ToolSpec[] = toolIds.map((id) => tools[id])

/** Whether a string names a tool. */
export const isToolId = (value: string): value is ToolId => (toolIds as readonly string[]).includes(value)
