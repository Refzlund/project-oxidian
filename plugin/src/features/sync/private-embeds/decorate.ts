import { getLinkpath } from 'obsidian'

/*
	──────────────────────────────
	"Embed is private or missing"
	──────────────────────────────
	Draws "Embed is private or missing" in place of every embed whose file isn't on this device. The element keeps
	what Obsidian put into it, hidden by styles.css, so all of it is there again once the mark goes.

	→ KEY: nothing is asked of the server, and every embed that can't be opened looks the same, whatever the reason.
	→ GOTCHA: Obsidian fills an embed's element after a note's post-processors ran, and may do so again later. So the mark
	  is on the element itself, and is put back when it's gone (`#mark`).
	→ NOTE: an editor needn't be told that an embed's height has changed: CodeMirror measures again after any change of the
	  page inside it.
*/

/** The class of an embed that shows the words (styles.css). */
export const MARKED = 'oxidian-embed-private'
/** The class of the label drawn in it. */
const LABEL = 'oxidian-embed-private-label'
/** What it says. */
export const WORDS = 'Embed is private or missing'

/** What marking needs from Obsidian. */
export interface MarkPorts {
	/** Whether embeds are marked at all now; while not, every mark goes. */
	isOn(): boolean
	/** Whether this device has a file for a link's path, from this note. */
	finds(path: string, sourcePath: string): boolean
	/** Draws the lock into `el`. */
	icon(el: HTMLElement): void
	/** What is open now, to look for copies of a marked embed in. */
	open(): Iterable<HTMLElement>
}

/** Up to this many embeds nothing is let go while notes are drawn (`#sweepAt`). */
const MANY = 1000

/** The embeds of the notes drawn so far, each with its mark while its file isn't here. */
export class Embeds {
	/** Every embed met, until its element is gone. (Weakly, and not looked up in the page: Reading view takes the parts of a long note out of it while they're out of sight.) */
	readonly #met = new Set<WeakRef<HTMLElement>>()
	/** The path of the note each is written in, as it is now. */
	readonly #notes = new WeakMap<HTMLElement, () => string>()
	/** What waits for each marked one to be filled anew. */
	readonly #marks = new WeakMap<HTMLElement, MutationObserver>()
	/** Past how many in `#met` those that are gone are let go next. (`look` does that too, but it may never run.) */
	#sweepAt = MANY
	/** Whether an embed was marked at the last look, or since. */
	hasMarks = false

	constructor(private readonly ports: MarkPorts) {}

	/**
	 * Takes in every embed under `root`, and marks those whose file isn't here. An embed in a note that is itself embedded
	 * under `root` is left alone: its link counts from that note's folder, and Obsidian draws that note by itself.
	 * @param root - a drawn note, or a part of one
	 * @param note - the path of the note whose embeds they are ('' while there is none)
	 */
	add(root: HTMLElement, note: () => string): void {
		for (const el of root.querySelectorAll<HTMLElement>('.internal-embed[src]')) {
			const outer = el.parentElement?.closest('.internal-embed, .markdown-embed')
			if (outer && outer !== root && root.contains(outer)) continue
			if (!this.#notes.has(el)) {
				this.#met.add(new WeakRef(el))
				this.#notes.set(el, note)
			}
			this.#check(el)
		}
		if (this.#met.size <= this.#sweepAt) return
		for (const ref of this.#met) if (!ref.deref()) this.#met.delete(ref)
		this.#sweepAt = Math.max(MANY, this.#met.size * 2)
	}

	/** Looks at every embed again: a file has come or gone, or `isOn` has changed. */
	look(): void {
		this.hasMarks = false
		for (const ref of this.#met) {
			const el = ref.deref()
			if (el) this.#check(el)
			else this.#met.delete(ref)
		}
	}

	/** Gives an embed its mark, or takes it off, as its file is or isn't here. */
	#check(el: HTMLElement): void {
		const note = this.ports.isOn() ? this.#notes.get(el)!() : ''
		const isMissing = !!note && !isHere(el.getAttribute('src') ?? '', note, this.ports)
		if (!isMissing) return this.#unmark(el)
		this.hasMarks = true
		if (!this.#marks.has(el)) this.#mark(el)
	}

	/** Marks an embed, and again whenever Obsidian fills its element anew, until the mark is taken off. */
	#mark(el: HTMLElement): void {
		// (Of the element's own window, for a note in a window of its own.)
		const Observer = el.ownerDocument.defaultView?.MutationObserver ?? MutationObserver
		const refilled = new Observer(() => {
			this.#check(el)
			if (this.#marks.has(el)) this.#draw(el)
		})
		this.#marks.set(el, refilled)
		this.#draw(el)
		refilled.observe(el, { childList: true })
		for (const type of CLICKS) el.addEventListener(type, passBy, true)
	}

	/**
	 * Takes the mark off an embed, and off the copies of it that are shown: a spreadsheet's cells show copies of what was
	 * drawn once out of the page, and nothing else reaches those.
	 */
	#unmark(el: HTMLElement): void {
		if (!el.classList.contains(MARKED) && !this.#marks.has(el)) return
		this.#marks.get(el)?.disconnect()
		this.#marks.delete(el)
		for (const type of CLICKS) el.removeEventListener(type, passBy, true)
		const id = el.getAttribute('aria-labelledby')
		el.classList.remove(MARKED)
		el.removeAttribute('role')
		el.removeAttribute('aria-labelledby')
		labelIn(el)?.remove()
		// (A copy names the same label. One that was taken in itself is looked at by itself.)
		for (const root of id ? this.ports.open() : []) {
			for (const copy of root.querySelectorAll<HTMLElement>(`.${MARKED}[aria-labelledby="${id}"]`)) if (!this.#marks.has(copy)) this.#unmark(copy)
		}
	}

	/** Puts the label into a marked embed, if it isn't there. */
	#draw(el: HTMLElement): void {
		if (labelIn(el)) return
		const words = el.ownerDocument.createElement('span')
		words.className = LABEL
		// (The same one each time: copies are found by it.)
		words.id = el.getAttribute('aria-labelledby') ?? `${LABEL}-${++labels}`
		const icon = el.ownerDocument.createElement('span')
		icon.className = `${LABEL}-icon`
		this.ports.icon(icon)
		words.append(icon, WORDS)
		el.prepend(words)
		el.classList.add(MARKED)
		// A screen reader says the label alone, not the words hidden beside it. (Not by `aria-label`: Obsidian shows a tooltip for that.)
		el.setAttribute('role', 'img')
		el.setAttribute('aria-labelledby', words.id)
	}
}

/** How many labels were drawn, for an id for each. */
let labels = 0

const labelIn = (el: HTMLElement) => el.querySelector(`:scope > .${LABEL}`)

/** The clicks a marked embed doesn't react to: Obsidian makes a new note at one on a note it doesn't find, and its words that say so are hidden. */
const CLICKS = ['click', 'auxclick']

/**
 * Ends a click at a marked embed, and gives what is around it the same one: a link the embed is in, or a callout.
 * → GOTCHA: not the text of an editor. Obsidian follows the link at the place of a click there, unless the click comes from
 *   something in the text that isn't edited, as the embed itself is.
 */
function passBy(this: HTMLElement, e: Event): void {
	e.preventDefault()
	e.stopImmediatePropagation()
	const around = this.parentElement
	const edited = around?.closest('[contenteditable]')?.getAttribute('contenteditable') ?? 'false'
	if (edited !== 'false') return
	// (Of the event's own kind and window. An event has all that one is made from.)
	around?.dispatchEvent(new (e.constructor as typeof MouseEvent)(e.type, e as MouseEvent))
}

/** A web address, or data in the link itself. (A colon alone may be part of a file's name.) */
const ELSEWHERE = /^([a-z][a-z\d+.-]*:\/\/|data:[^\s,]*,|blob:)/i

/** Whether an embed shows something this device has: a file, as it's written or with `%20` for a space (a Markdown link), a part of the note itself, or a web address. */
function isHere(src: string, sourcePath: string, { finds }: MarkPorts): boolean {
	if (ELSEWHERE.test(src)) return true
	const path = getLinkpath(src)
	// (A `%23` is a `#` in the name, or the one before a heading.)
	const paths = new Set([path, decoded(path), getLinkpath(decoded(src))])
	return [...paths].some((each) => !each || finds(each, sourcePath))
}

function decoded(src: string): string {
	try {
		return decodeURIComponent(src)
	} catch {
		// (A name with a `%` of its own.)
		return src
	}
}
