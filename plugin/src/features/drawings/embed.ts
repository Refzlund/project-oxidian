import { newId, type EmbedElement } from './model'
import type { Point } from './geometry'

/*
	──────────────────────────────
	     Embeds on the canvas
	──────────────────────────────
	The pure parts of an `embed` element: a note, a heading or block of one, a spreadsheet, or a website,
	shown live in a box that scrolls. `src` is a web address or a vault link written as inside `[[…]]`;
	`DrawingEmbed.svelte` draws it (vault links through Obsidian's own embeds, so a spreadsheet note shows
	as its grid), `web-embed.ts` turns well-known sites into the address they allow framing at.

	→ KEY: with the select tool, its CONTENT is live: the wheel scrolls a note that can scroll (the view
	  otherwise), presses play, tick and select text there, and a press there selects the embed too. Its
	  title bar, caption and edges are the canvas's: pressed, they select and drag it. Other tools draw
	  over it (a cover keeps its content from the pointer).
*/

/** The size a new note, block or sheet first gets, in drawing units. */
export const defaultEmbedSize = { w: 480, h: 360 } as const

/** The content scales an embed offers (its `zoom`), as fractions of its normal size. */
export const embedZooms = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

/** What an embed written as Markdown shows: its `src`, and its caption when one was written. */
export interface WrittenEmbed {
	/** A vault link as inside `[[…]]`, or a web address. */
	src: string
	/** `![[Note|caption]]`'s alias or `![caption](url)`'s text; missing when blank. */
	caption?: string
}

/** File names that are pictures (they become image elements, not embeds). */
const picture = /\.(png|jpe?g|gif|webp|svg|bmp|avif)(?:[#?]|$)/i

/**
 * An embed written as Markdown, alone in a text (typed or pasted; blank space around it allowed):
 * `![[Note#^block]]`, `![[Budget|My budget]]`, or `![caption](https://…)` / `![](<https://…>)`. Null for
 * anything else, a plain link (no `!`) and pictures (`![[pic.png]]`, `![](…/pic.png)`) included.
 */
export function writtenEmbed(text: string): WrittenEmbed | null {
	const vault = /^\s*!\[\[([^\[\]\n|]+)(?:\|([^\[\]\n]*))?\]\]\s*$/.exec(text)
	if (vault) {
		const src = vault[1].trim()
		if (!src || picture.test(src)) return null
		// (A size, `![[Note|400]]` or `|400x300`, is no caption.)
		return withCaption(src, /^\s*\d+(?:x\d+)?\s*$/.test(vault[2] ?? '') ? undefined : vault[2])
	}
	const web = /^\s*!\[([^\[\]\n]*)\]\(\s*<?(https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)>?\s*\)\s*$/i.exec(text)
	if (!web || picture.test(web[2])) return null
	return withCaption(web[2], web[1])
}

/** `src` with `caption` when it has words. */
function withCaption(src: string, caption: string | undefined): WrittenEmbed {
	const words = caption?.trim()
	return words ? { src, caption: words } : { src }
}

/**
 * An embed as Markdown, the way it's typed: `![[src|caption]]` for a vault link, `![caption](url)` for a
 * web address (a caption's brackets dropped, as they'd end it early).
 */
export function embedMarkdown(el: { src: string; caption?: string }): string {
	const caption = el.caption?.trim() ?? ''
	if (isWebSrc(el.src)) return `![${caption.replace(/[\[\]\n]/g, ' ')}](${el.src.trim()})`
	return caption ? `![[${el.src}|${caption.replace(/[\[\]|\n]/g, ' ')}]]` : `![[${el.src}]]`
}

/**
 * Whether an embed's vault link can be drawn as `![[link]]` and mean only that: no brackets, pipes or line
 * breaks that would end the link early and let the rest be read as Markdown.
 */
export const isSafeVaultLink = (src: string) => !!src.trim() && !/[\[\]|\n\r]/.test(src)

/**
 * A note's text with a block id added, for linking a block that has none (as Obsidian does): ` ^id` at the
 * end of a paragraph or list item, or `^id` on a line of its own after a table, code block, callout or the
 * like, with a blank line kept between it and whatever follows.
 * @param at - the offset where the block ends
 * @param ownLine - whether the id goes on its own line (blocks that can't end with it on their last line)
 */
export function withBlockId(text: string, at: number, ownLine: boolean, id: string): string {
	const after = text.slice(at)
	if (!ownLine) return `${text.slice(0, at)} ^${id}${after}`
	const gap = after === '' || after === '\n' || after.startsWith('\n\n') || after.startsWith('\r\n\r\n') ? '' : after.startsWith('\n') || after.startsWith('\r\n') ? '\n' : '\n\n'
	return `${text.slice(0, at)}\n\n^${id}${gap}${after}`
}

/** Whether an embed's `src` is a web address (otherwise it's a vault link). */
export const isWebSrc = (src: string) => /^https?:\/\//i.test(src.trim())

/**
 * What an embed's title bar says: the note's name and the part shown (`Plans › Budget`, `Plans › ^a1b2`),
 * or for a website the service and the address's host.
 * @param provider - the service a web address belongs to (`web-embed.ts`), when known
 */
export function embedTitle(src: string, provider?: string): string {
	if (isWebSrc(src)) {
		let host = src
		try {
			host = new URL(src.trim()).hostname.replace(/^www\./, '')
		} catch {
			// (Recovered: an address the browser can't read is titled as written.)
		}
		return provider && provider !== host ? `${provider} · ${host}` : host
	}
	const hash = src.indexOf('#')
	const path = hash < 0 ? src : src.slice(0, hash)
	const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '') || path
	const part = hash < 0 ? '' : src.slice(hash + 1).split('#').filter(Boolean).join(' › ')
	return part ? `${name} › ${part}` : name
}

/**
 * A new embed, centred on `at`.
 * @param src - a web address, or a vault link as inside `[[…]]`
 * @param size - its first size (`defaultEmbedSize`, or a site's own shape)
 * @param random - for tests: the id's randomness
 * @param caption - the line shown under it, when it has one
 */
export function newEmbed(src: string, at: Point, size: { w: number; h: number } = defaultEmbedSize, random?: () => number, caption?: string): EmbedElement {
	const el: EmbedElement = { id: newId(random), type: 'embed', x: Math.round(at.x - size.w / 2), y: Math.round(at.y - size.h / 2), w: size.w, h: size.h, src }
	if (caption?.trim()) el.caption = caption.trim()
	return el
}

/** An embed's content scale: its `zoom` when it's one of `embedZooms`, else 1. */
export function zoomOf(el: { zoom?: unknown }): number {
	return typeof el.zoom === 'number' && (embedZooms as readonly number[]).includes(el.zoom) ? el.zoom : 1
}
