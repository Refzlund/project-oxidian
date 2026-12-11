/**
 * Measures how wide cell text is drawn, with a canvas (no layout), for overflowing text, wrapped rows
 * and auto-fitting columns. Widths are cached by font and text; the cache is dropped when it grows big.
 */
export class TextMeasure {
	#context: CanvasRenderingContext2D | null
	#cache = new Map<string, number>()

	/**
	 * @param font - The cells' CSS font (`13px "Inter", sans-serif`), as the grid's computed style gives it.
	 * @param lineHeight - Pixels per line of cell text.
	 */
	constructor(
		doc: Document,
		readonly font: string,
		readonly lineHeight: number
	) {
		this.#context = doc.createElement('canvas').getContext('2d')
	}

	/** How wide a line of text is, in pixels; bold and italic as asked. */
	width(text: string, bold = false, italic = false): number {
		const font = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${this.font}`
		const key = `${font}|${text}`
		let width = this.#cache.get(key)
		if (width !== undefined) return width
		if (!this.#context) return text.length * 7
		this.#context.font = font
		width = this.#context.measureText(text).width
		if (this.#cache.size > 20_000) this.#cache.clear()
		this.#cache.set(key, width)
		return width
	}

	/** How many lines text takes in a box this wide: its own line breaks, plus wrapping when asked. */
	lines(text: string, boxWidth: number, wrap: boolean, bold = false, italic = false): number {
		const paragraphs = text.split('\n')
		if (!wrap) return paragraphs.length
		const room = Math.max(10, boxWidth)
		let lines = 0
		for (const paragraph of paragraphs) {
			if (!paragraph) {
				lines++
				continue
			}
			// Word by word, as the browser wraps: a word longer than the box takes lines of its own.
			let line = 0
			for (const word of paragraph.split(/(?<=\s)/)) {
				const w = this.width(word, bold, italic)
				if (line > 0 && line + w > room) {
					lines++
					line = 0
				}
				if (w > room) {
					lines += Math.floor(w / room)
					line = w % room
				} else line += w
			}
			lines++
		}
		return lines
	}
}
