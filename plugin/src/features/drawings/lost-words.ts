import { otherVersions, type ParsedDrawing } from './format'
import type { DrawingElement } from './model'

/*
	──────────────────────────────
	   Words that lost to others
	──────────────────────────────
	Two people wrote words in one shape at the same moment: the note has a line of each (`otherVersions`), everybody
	sees the first, and the other goes with the next change of the drawing, whoever makes it. What it said is told
	before it is gone: at once to whoever wrote it, or saw it here, and else to whoever's change takes it out.

	→ KEY: words that were there before both are not lost, though a line still has them (one person wrote others, the
	  other only moved the shape). So this keeps what each shape said here last and before that, and which were changed here.
	→ NOTE: a third person can't always tell the two apart. Whoever's change takes the words out is told then, rather than nobody.
*/

/** Words in a note that no one is shown: whose shape, what it shows instead, and what isn't shown. */
export interface HiddenWords {
	id: string
	shown: string
	hidden: string
}

/** Every line's words in `drawing` that its shape doesn't show. */
function hiddenIn(drawing: ParsedDrawing): HiddenWords[] {
	return drawing.elements.flatMap((el) =>
		otherVersions(el).flatMap(({ text = '' }) => (text.trim() && text !== el.text ? [{ id: el.id, shown: el.text ?? '', hidden: text }] : []))
	)
}

const nameOf = ({ id, hidden }: HiddenWords) => `${id} ${hidden}`

/** Says which words to tell of, once each, for one open drawing. */
export class LostWords {
	/** Each shape as it is here now, and what it said before it said that. */
	#now = new Map<string, DrawingElement>()
	#before = new Map<string, string>()
	/** What was last written here in a shape, till others' words replaced it. */
	#wrote = new Map<string, string>()
	/** What a shape said as it was last changed here in another way: a line of this person's has those words, though not as theirs. */
	#moved = new Map<string, string>()
	/** Hidden words that go with the next change made here. */
	#going: HiddenWords[] = []
	/** The hidden words told of, while the note has them. */
	#told = new Set<string>()

	/** A drawing was opened: all that is hidden in it is told of. */
	opened(drawing: ParsedDrawing): HiddenWords[] {
		for (const kept of [this.#now, this.#before, this.#wrote, this.#moved]) kept.clear()
		this.#told.clear()
		this.#see(drawing)
		return this.#tell(hiddenIn(drawing))
	}

	/** The drawing was changed here, and takes the hidden lines out as it is written: tells of what nobody here was told. */
	changed(drawing: ParsedDrawing): HiddenWords[] {
		this.#see(drawing, true)
		const going = this.#tell(this.#going)
		this.#going = []
		this.#told.clear()
		return going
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
		this.#going = all.filter((one) => !isMine(one) && !isOld(one))
		const there = new Set(all.map(nameOf))
		for (const name of this.#told) if (!there.has(name)) this.#told.delete(name)

		for (const { id, text } of theirs.elements) if (this.#wrote.has(id) && this.#wrote.get(id) !== text && !all.some((one) => one.id === id)) this.#wrote.delete(id)
		this.#see(next)
		return this.#tell(mine)
	}

	/** Those of `words` not told of yet, told of from now on. */
	#tell(words: readonly HiddenWords[]): HiddenWords[] {
		return words.filter((one) => {
			const name = nameOf(one)
			if (this.#told.has(name)) return false
			this.#told.add(name)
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
			if (said !== text) this.#wrote.set(id, text)
			else this.#moved.set(id, text)
		}
	}
}
