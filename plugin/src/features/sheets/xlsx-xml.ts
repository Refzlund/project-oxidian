/*
	──────────────────────────────
	   Tiny XML for Excel files
	──────────────────────────────
	Just enough XML to read and write the parts of an `.xlsx` package: a scanner that turns text into
	a tree of elements, and escaping for writing. No DOMParser, so the same code runs in bun's tests
	and in Obsidian on desktop and phones.

	→ KEY: element names lose their namespace prefix (`x:c` reads as `c`): Excel writes the main
	  namespace unprefixed, other tools prefix it, and nothing here needs to tell namespaces apart.
	  Attribute names keep theirs (`r:id`); `attr` finds one by its local name.
	→ NOTE: no DTDs, no external entities, no namespace resolution: none of them occur in what
	  Excel, Google Sheets or LibreOffice write, and leaving them out means a file can't make this
	  reader fetch or expand anything.
*/

/** One XML element: its local name, its attributes as written, and its children in order. */
export interface XmlElement {
	/** The element's name without a namespace prefix (`c` for `<x:c>`). */
	name: string
	/** Attributes by their full written name (`r:id`, `t`), values unescaped. */
	attrs: Record<string, string>
	/** Child elements and text, in document order. Text is unescaped. */
	children: (XmlElement | string)[]
}

/** A limit on how many nodes parsing may create, shared by every document of a file. */
export interface XmlBudget {
	/** Nodes (elements and texts) still allowed; counted down. */
	nodes: number
	/** The error to stop with once it runs out. */
	tooLarge(): Error
}

/**
 * Reads an XML document into its root element.
 *
 * Lenient where it can be: an unknown entity is kept as written, a stray closing tag is skipped, and
 * elements left open at the end are closed.
 *
 * @param text - The document's text; a byte-order mark and an `<?xml …?>` declaration are skipped.
 * @param budget - How many nodes (elements and texts) may still be read; shared between documents and
 *   counted down. Past it, parsing stops with `budget.tooLarge()`.
 * @returns The root element, or an empty `#document` element when the text holds none.
 * @throws The budget's error when the text holds more nodes than it allows.
 */
export function parseXml(text: string, budget?: XmlBudget): XmlElement {
	const root: XmlElement = { name: '#document', attrs: {}, children: [] }
	const stack: XmlElement[] = [root]
	const spend = () => {
		if (budget && --budget.nodes < 0) throw budget.tooLarge()
	}
	const openCounts = new Map<string, number>()
	let at = 0

	while (at < text.length) {
		const open = text.indexOf('<', at)
		if (open === -1) {
			spend()
			addText(stack[stack.length - 1], text.slice(at))
			break
		}
		if (open > at) spend()
		if (open > at) addText(stack[stack.length - 1], text.slice(at, open))

		if (text.startsWith('<!--', open)) {
			at = skipPast(text, open, '-->')
			continue
		}
		if (text.startsWith('<![CDATA[', open)) {
			const end = text.indexOf(']]>', open)
			const stop = end === -1 ? text.length : end
			spend()
			stack[stack.length - 1].children.push(text.slice(open + 9, stop))
			at = stop + 3
			continue
		}
		if (text[open + 1] === '?' || text[open + 1] === '!') {
			at = skipPast(text, open, '>')
			continue
		}

		const close = tagEnd(text, open)
		const tag = text.slice(open + 1, close)
		at = close + 1
		if (tag.startsWith('/')) {
			closeElement(stack, openCounts, localName(tag.slice(1).trim()))
			continue
		}
		const selfClosing = tag.endsWith('/')
		spend()
		const element = readTag(selfClosing ? tag.slice(0, -1) : tag)
		stack[stack.length - 1].children.push(element)
		if (!selfClosing) {
			stack.push(element)
			openCounts.set(element.name, (openCounts.get(element.name) ?? 0) + 1)
		}
	}

	return root.children.find((child): child is XmlElement => typeof child !== 'string') ?? root
}

/** The first child element with a local name, or undefined. */
export function child(element: XmlElement | undefined, name: string): XmlElement | undefined {
	if (!element) return undefined
	for (const node of element.children) if (typeof node !== 'string' && node.name === name) return node
	return undefined
}

/** Every child element with a local name, in order. */
export function children(element: XmlElement | undefined, name: string): XmlElement[] {
	if (!element) return []
	return element.children.filter((node): node is XmlElement => typeof node !== 'string' && node.name === name)
}

/** An attribute by its local name (`id` finds `r:id`), or undefined. */
export function attr(element: XmlElement | undefined, name: string): string | undefined {
	if (!element) return undefined
	if (name in element.attrs) return element.attrs[name]
	for (const key of Object.keys(element.attrs)) if (key.endsWith(`:${name}`)) return element.attrs[key]
	return undefined
}

/** All text inside an element, its descendants' included, in document order. */
export function textOf(element: XmlElement | undefined): string {
	if (!element) return ''
	let text = ''
	for (const node of element.children) text += typeof node === 'string' ? node : textOf(node)
	return text
}

/** Text escaped for an element's content or a double-quoted attribute. */
export function escapeXml(text: string): string {
	return text.replace(/[&<>"]/g, (ch) => (ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : '&quot;')).replace(invalidXmlChars, '')
}

/** Characters XML 1.0 can't hold at all, even escaped; dropped when writing. */
const invalidXmlChars = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g

/** An element as text: `<name a="1">content</name>`, or self-closing when there is no content. */
export function xmlElement(name: string, attrs: Record<string, string | number | boolean | undefined>, content = ''): string {
	let text = `<${name}`
	for (const [key, value] of Object.entries(attrs)) {
		if (value === undefined || value === false) continue
		text += ` ${key}="${escapeXml(value === true ? '1' : String(value))}"`
	}
	return content ? `${text}>${content}</${name}>` : `${text}/>`
}

/** The declaration every part starts with. */
export const xmlDeclaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

/** Appends text to an element, unescaped; whitespace between elements is kept too (callers ignore it). */
function addText(element: XmlElement, raw: string) {
	element.children.push(unescapeXml(raw))
}

/** The index just past the next `marker` from `from`, or the end of the text. */
function skipPast(text: string, from: number, marker: string): number {
	const end = text.indexOf(marker, from)
	return end === -1 ? text.length : end + marker.length
}

/** The index of the `>` closing a tag that opens at `open`, skipping `>` inside quoted attribute values. */
function tagEnd(text: string, open: number): number {
	let quote: string | null = null
	for (let i = open + 1; i < text.length; i++) {
		const ch = text[i]
		if (quote) {
			if (ch === quote) quote = null
		} else if (ch === '"' || ch === "'") quote = ch
		else if (ch === '>') return i
	}
	return text.length
}

/** An opening tag's inside (`c r="A1" t="s"`) as an element without children. */
function readTag(tag: string): XmlElement {
	const space = tag.search(/\s/)
	const name = localName(space === -1 ? tag : tag.slice(0, space))
	return { name, attrs: space === -1 ? {} : readAttributes(tag, space), children: [] }
}

/**
 * A tag's attributes (`name="value"` or `name='value'`), read in one pass from `from`. Text that isn't
 * an attribute is skipped.
 *
 * → GOTCHA: a regex here (`([^\s=]+)\s*=…`) retries from every character of a run without `=`, which
 *   is quadratic: a hostile file with one 40,000-character tag would stall the import for seconds.
 */
function readAttributes(tag: string, from: number): Record<string, string> {
	// No prototype, so an attribute named __proto__ or constructor is just an attribute.
	const attrs: Record<string, string> = Object.create(null)
	let at = from
	while (at < tag.length) {
		while (at < tag.length && isSpace(tag[at])) at++
		const nameStart = at
		while (at < tag.length && tag[at] !== '=' && !isSpace(tag[at])) at++
		const name = tag.slice(nameStart, at)
		while (at < tag.length && isSpace(tag[at])) at++
		if (tag[at] !== '=') {
			// A bare word: skip it (and anything up to the next space) and go on.
			if (at === nameStart) at++
			continue
		}
		at++
		while (at < tag.length && isSpace(tag[at])) at++
		const quote = tag[at]
		if (quote !== '"' && quote !== "'") continue
		const end = tag.indexOf(quote, at + 1)
		const stop = end === -1 ? tag.length : end
		if (name && !Object.hasOwn(attrs, name)) attrs[name] = unescapeXml(tag.slice(at + 1, stop))
		at = stop + 1
	}
	return attrs
}

/** XML whitespace. */
const isSpace = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'

/**
 * Closes the innermost open element with this name, and any left open inside it. A closing tag with no
 * open element of its name is skipped without looking through the stack (`open` counts them), so stray
 * closing tags cost nothing however deep the document is.
 */
function closeElement(stack: XmlElement[], open: Map<string, number>, name: string) {
	if (!open.get(name)) return
	while (stack.length > 1) {
		const element = stack.pop()!
		open.set(element.name, (open.get(element.name) ?? 1) - 1)
		if (element.name === name) return
	}
}

/** A name without its namespace prefix. */
function localName(name: string): string {
	const colon = name.indexOf(':')
	return colon === -1 ? name : name.slice(colon + 1)
}

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

/** XML text with its entities and character references replaced. */
function unescapeXml(text: string): string {
	if (!text.includes('&')) return text
	return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, ref: string) => {
		if (ref[0] !== '#') return Object.hasOwn(entities, ref) ? entities[ref] : whole
		const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
		return code <= 0x10ffff ? String.fromCodePoint(code) : whole
	})
}
