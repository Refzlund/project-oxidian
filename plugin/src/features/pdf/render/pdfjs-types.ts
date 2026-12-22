/*
	──────────────────────────────
	       PDF.js, as we use it
	──────────────────────────────
	The few parts of PDF.js's public API the PDF view uses, declared by hand: Obsidian ships PDF.js and
	hands it over untyped (`loadPdfJs()`), and `pdfjs-dist` isn't a dependency. Shapes follow PDF.js 4.2 to
	5.3 (5.3.34 in Obsidian 1.15.1).

	→ GOTCHA: only what a version from 4.2.67 on has. Anything newer must be feature-detected where it's used.
*/

/** The library object `loadPdfJs()` resolves to (`window.pdfjsLib`). */
export interface PdfJsLib {
	/** `5.3.34`. */
	version: string
	getDocument(params: DocumentParams): LoadingTask
	TextLayer: new (options: { textContentSource: TextContent; container: HTMLElement; viewport: PageViewport }) => TextLayerTask
	/** Operator names to their numbers (`paintImageXObject` → 85). */
	OPS: Record<string, number>
}

/** What `getDocument` is given. Everything that can run code is off. */
export interface DocumentParams {
	data: Uint8Array
	password?: string
	isEvalSupported: false
	enableXfa: false
	cMapUrl?: string
	cMapPacked?: boolean
	standardFontDataUrl?: string
	wasmUrl?: string
	iccUrl?: string
}

/** A document being opened. */
export interface LoadingTask {
	promise: Promise<PdfDocument>
	/** Asked for a password: `reason` 1 when one is needed, 2 when the last was wrong. */
	onPassword: ((update: (password: string) => void, reason: number) => void) | null
	destroy(): Promise<void>
}

/** A reference to a PDF object, as destinations carry pages. */
export interface ObjectRef {
	num: number
	gen: number
}

/** One entry of the PDF's own table of contents. */
export interface OutlineNode {
	title: string
	dest: string | unknown[] | null
	url?: string | null
	items: OutlineNode[]
}

export interface PdfDocument {
	numPages: number
	fingerprints: (string | null)[]
	getPage(pageNumber: number): Promise<PdfPage>
	getOutline(): Promise<OutlineNode[] | null>
	getMetadata(): Promise<{ info: Record<string, unknown>; metadata: { get(name: string): string | null } | null }>
	getDestination(id: string): Promise<unknown[] | null>
	getPageIndex(ref: ObjectRef): Promise<number>
	destroy(): Promise<void>
}

export interface PdfPage {
	/** 1-based. */
	pageNumber: number
	/** `/Rotate` in degrees, clockwise. */
	rotate: number
	/** The visible box (crop box, clipped to the media box) in user space: x1, y1, x2, y2. */
	view: number[]
	/** The page's `/UserUnit`: how many points its unit is (1 nearly always). `getViewport` multiplies by it (`point-viewport.ts`). */
	userUnit?: number
	getViewport(options: { scale: number; rotation?: number; offsetX?: number; offsetY?: number; dontFlip?: boolean }): PageViewport
	render(params: RenderParams): RenderTask
	/**
	 * `includeChars` is Obsidian's own PDF.js option (5.3.34 in Obsidian 1.15.1, not upstream): its runs then carry
	 * their glyphs' boxes (`TextItem.chars`). Other builds ignore it.
	 */
	getTextContent(options?: { includeChars?: boolean }): Promise<TextContent>
	getAnnotations(options?: { intent?: string }): Promise<PdfAnnotation[]>
	getOperatorList(): Promise<OperatorList>
	/** What the document's pages share (their fonts), by PDF.js's names: `get` calls back once one has arrived. */
	commonObjs: { get(id: string, callback: (data: unknown) => void): unknown }
	/** Frees the page's resources; false while it's still rendering. */
	cleanup(): boolean
}

/** Maps user space to a rendered page: points × scale, turned, y down. */
export interface PageViewport {
	width: number
	height: number
	scale: number
	rotation: number
	transform: number[]
	/** The page's box unturned and unscaled (user space): its size and its lower left corner. */
	rawDims: { pageWidth: number; pageHeight: number; pageX: number; pageY: number }
	convertToViewportPoint(x: number, y: number): number[]
	convertToViewportRectangle(rect: number[]): number[]
	convertToPdfPoint(x: number, y: number): number[]
}

export interface RenderParams {
	canvasContext: CanvasRenderingContext2D
	viewport: PageViewport
	/** Applied after the viewport: shifts a tile's part of the page into its canvas. */
	transform?: number[] | null
	background?: string
	/** `display` draws annotations' appearances (Acrobat's comments and stamps), as Obsidian's viewer does. */
	intent?: string
	/** PDF.js's `AnnotationMode`: none (0), all (1, when left out), or all but form fields (2). */
	annotationMode?: number
}

export interface RenderTask {
	promise: Promise<void>
	cancel(): void
}

export interface TextLayerTask {
	render(): Promise<void>
	cancel(): void
}

/** A run of text on a page. */
export interface TextItem {
	str: string
	dir: string
	/** Text space to user space: a, b, c, d, e, f. */
	transform: number[]
	width: number
	height: number
	fontName: string
	hasEOL: boolean
	/**
	 * Its glyphs, in drawing order, when the text content was asked for with `includeChars` and the PDF.js has it
	 * (Obsidian's): absent otherwise, and on the runs PDF.js makes up itself (a space put in a gap).
	 */
	chars?: TextChar[]
	/** Oxidian's own: it's in a part of a page moved here (`piece-text.ts`), and this is where the PDF has it. */
	movedFrom?: OwnPlace
}

/** Where the PDF itself has the characters of a moved run. */
export interface OwnPlace {
	/** 1-based. */
	page: number
	/** The run they're from, whole, and where its characters sit (null when that's not known). */
	run: TextItem
	edges: readonly number[] | null
	/** Which of its characters the moved run begins with. */
	from: number
}

/**
 * One glyph of a run, as Obsidian's PDF.js gives it (`pushChar` in its evaluator): its text, and the bounding box
 * (user space: x1, y1, x2, y2) of its advance across the font's ascent and descent, turned as the run is.
 */
export interface TextChar {
	c: string
	u?: string
	r: number[]
}

export interface TextContent {
	/** Text runs, and marked-content markers (which have no `str`). */
	items: (TextItem | { type: string })[]
	styles: Record<string, unknown>
	/**
	 * Oxidian's own: the words were read from a picture of a page with no text (`ocr/text-content.ts`), so its runs
	 * are only this device's reading of it, and their numbers mean nothing to another reader (`selection=`).
	 */
	recognised?: boolean
}

/** An annotation as PDF.js reads it; only links' fields are used. */
export interface PdfAnnotation {
	subtype: string
	/** User space: x1, y1, x2, y2. */
	rect: number[]
	/** A web address PDF.js judged safe to show. */
	url?: string
	/** The address as written in the PDF, unchecked. */
	unsafeUrl?: string
	/** An internal destination: a name, or an explicit `[page, {name}, …]` array. */
	dest?: string | unknown[] | null
}

/** A page's drawing operations (`OPS` numbers and their arguments). */
export interface OperatorList {
	fnArray: number[]
	argsArray: unknown[]
}

/** Type guard: a text run rather than a marked-content marker. */
export function isTextItem(item: TextItem | { type: string }): item is TextItem {
	return typeof (item as TextItem).str === 'string'
}
