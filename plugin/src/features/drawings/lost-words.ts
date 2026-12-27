import { hasWords, otherVersions, type ParsedDrawing } from './format'
import type { DrawingElement } from './model'

/*
	──────────────────────────────
	   Words that lost to others
	──────────────────────────────
	Two people wrote words in one shape at the same moment: the note has a line of each (`otherVersions`), everybody
	sees the first, and the other goes with the next change of that shape, whoever makes it. What it said is told
	before it is gone: at once to whoever wrote it, or saw it here, and else to whoever's change takes it out.

	→ KEY: words that were there before both are not lost, though a line still has them (one person wrote others, the
	  other only moved the shape). So this keeps what each shape said here last and before that, and which were changed here.
	→ NOTE: a third person can't always tell the two apart. Whoever's change takes the words out is told then, rather than nobody.
*/

/** Words in a note that no one is shown: whose shape, what it shows instead, and what isn't shown. */
export interface HiddenWords {
	id: string
	/** Null once the shape is deleted. */
	shown: string | null
	hidden: string
}

/** Every line's words in `drawing` that its shape doesn't show. (Another program can have written anything as a shape's text.) */
export function hiddenIn(drawing: ParsedDrawing): HiddenWords[] {
	return drawing.elements.flatMap((el) => {
		const hidden = new Set(otherVersions(el).flatMap(({ text }) => (hasWords(text) && text !== el.text ? [text] : [])))
		return [...hidden].map((text) => ({ id: el.id, shown: hasWords(el.text) ? el.text : '', hidden: text }))
	})
}

/**
 * Words that others wrote and that go as this device's own are written over them. No line of theirs is left then (`otherVersions`), as
 * when two write at the same moment: these were written here before what the others wrote was here, just before the drawing was bound
 * live say. So who wrote over them is told, as of any words a change here takes out.
 * @param base - the drawing that both changed
 * @param next - theirs with the changes made here, as it is written now
 */
export function replacedIn(base: ParsedDrawing, theirs: ParsedDrawing, next: ParsedDrawing): HiddenWords[] {
	const textsOf = (drawing: ParsedDrawing) => new Map(drawing.elements.map(({ id, text }) => [id, text]))
	const [was, now] = [textsOf(base), textsOf(next)]
	return theirs.elements.flatMap(({ id, text }) => (hasWords(text) && text !== was.get(id) && now.has(id) && text !== now.get(id) ? [{ id, shown: now.get(id) ?? '', hidden: text }] : []))
}

/** One of them, told apart from the others of its drawing. */
export const nameOf = ({ id, hidden }: HiddenWords) => `${id} ${hidden}`

/** Says which words to tell of, once each, for one open drawing. */
export class LostWords {
	/** Each shape as it is here now, and what it said before it said that. */
	#now = new Map<string, DrawingElement>()
	#before = new Map<string, string>()
	/** What was last written here in a shape, till others' words replaced it. */
	#wrote = new Map<string, string>()
	/** The same for all panes of this drawing, and for the next time it is opened (`opened`). */
	#kept: Map<string, string> = new Map()
	/** What a shape said as it was last changed here in another way: a line of this person's has those words, though not as theirs. */
	#moved = new Map<string, string>()
	/** Hidden words that nobody here was told of: they go with the next change of their shape. */
	#going: HiddenWords[] = []
	/** The hidden words told of, while the note has them. */
	#told = new Map<string, HiddenWords>()

	/**
	 * A drawing was opened: all that is hidden in it is told of.
	 * @param kept - what was written in its shapes on this device while it was open before, or is in another pane, kept by the caller: others'
	 *   words can arrive only now, and what they hide was written here all the same
	 */
	opened(drawing: ParsedDrawing, kept: Map<string, string> = new Map()): HiddenWords[] {
		for (const known of [this.#now, this.#before, this.#moved, this.#told]) known.clear()
		this.#going = []
		this.#kept = kept
		this.#wrote = new Map(kept)
		// → GOTCHA: only here, not in what is kept: the file this pane was opened from can be older than what another pane just wrote.
		this.#forgetReplaced(drawing, this.#wrote)
		this.#see(drawing)
		return this.#tell(hiddenIn(drawing))
	}

	/** The drawing was changed here. */
	changed(drawing: ParsedDrawing) {
		this.#see(drawing, true)
	}

	/**
	 * The note was written here. Tells of the words that went with that, if nobody here was told of them.
	 * @param read - gives the drawing as the note has it now (read only while words are hidden in it)
	 */
	wrote(read: () => ParsedDrawing): HiddenWords[] {
		if (!this.#going.length && !this.#told.size) return []
		const drawing = read()
		const there = new Set(hiddenIn(drawing).map(nameOf))
		const says = new Map(drawing.elements.map(({ id, text }) => [id, text ?? '']))
		const went = this.#going.filter((one) => !there.has(nameOf(one)))
		this.#going = this.#going.filter((one) => there.has(nameOf(one)))
		for (const name of [...this.#told.keys()]) if (!there.has(name)) this.#told.delete(name)
		// (Written again here, they are shown.)
		return went.filter(({ id, hidden }) => says.get(id) !== hidden).map((one) => ({ ...one, shown: says.get(one.id) ?? null }))
	}

	/**
	 * Another version of the note arrived.
	 * @param theirs - the drawing in it
	 * @param next - the drawing shown from now on (with changes here that it hasn't yet)
	 */
	arrived(theirs: ParsedDrawing, next: ParsedDrawing): HiddenWords[] {
		const all = hiddenIn(theirs)
		const isHere = ({ id, hidden }: HiddenWords) => this.#now.get(id)?.text === hidden
		const isMine = (one: HiddenWords) => this.#wrote.get(one.id) === one.hidden || (isHere(one) && this.#before.get(one.id) === one.shown)
		// (Said here since the drawing was opened, or before what is said now, or in a line of this person's own.)
		const isOld = (one: HiddenWords) => (isHere(one) && !this.#before.has(one.id)) || [this.#before.get(one.id), this.#moved.get(one.id)].includes(one.hidden)
		const mine = all.filter(isMine)
		this.#going = all.filter((one) => !isMine(one) && !isOld(one) && !this.#told.has(nameOf(one)))
		const there = new Set(all.map(nameOf))
		for (const name of [...this.#told.keys()]) if (!there.has(name)) this.#told.delete(name)

		for (const wrote of [this.#wrote, this.#kept]) this.#forgetReplaced(theirs, wrote)
		this.#see(next)
		return this.#tell(mine)
	}

	/** What was written here and others replaced since, seeing it, is lost to nobody. */
	#forgetReplaced(drawing: ParsedDrawing, wrote: Map<string, string>) {
		if (!wrote.size) return
		const hiding = new Set(hiddenIn(drawing).map(({ id }) => id))
		for (const { id, text } of drawing.elements) if (wrote.has(id) && wrote.get(id) !== text && !hiding.has(id)) wrote.delete(id)
	}

	/** Those of `words` not told of yet, told of from now on. */
	#tell(words: readonly HiddenWords[]): HiddenWords[] {
		return words.filter((one) => {
			const name = nameOf(one)
			if (this.#told.has(name)) return false
			this.#told.set(name, one)
			return true
		})
	}

	/** Notes the shapes of `drawing` as they are here now; `changed`: by a change made here. */
	#see(drawing: ParsedDrawing, changed = false) {
		for (const el of drawing.elements) {
			const { id, text = '' } = el
			const was = this.#now.get(id)
			this.#now.set(id, el)
			const said = was?.text ?? ''
			if (was && said !== text) this.#before.set(id, said)
			if (!changed || was === el) continue
			if (said === text) this.#moved.set(id, text)
			else for (const wrote of [this.#wrote, this.#kept]) wrote.set(id, text)
		}
	}
}
