/**
 * Classes this feature put on elements, so it can change or take away exactly those and never one the element
 * already had (Obsidian's own `bases-embed`, or a class some other code added).
 *
 * → NOTE: elements are held weakly. A closed tab's or embed's element is let go of with it, and one not on the
 *   page yet (a ```base block is drawn before Obsidian inserts it) is still remembered.
 */
export class AddedClasses {
	/** For each element, the classes on it because of this, and only those. */
	private added = new WeakMap<HTMLElement, string[]>()
	/** Every element in `added`, to reach them all again in `clear()`. */
	private elements = new Set<WeakRef<HTMLElement>>()

	/**
	 * @description Makes `classes` the ones `el` carries because of this: adds the new ones, takes away the ones it
	 *   added before that are no longer wanted. A wanted class `el` already had is left alone and never counted as
	 *   added, so taking the classes away later leaves it there.
	 * @param el - the element a base's classes go on
	 * @param classes - the classes it should now carry because of this; empty takes all of them away
	 */
	set(el: HTMLElement, classes: readonly string[]) {
		const before = this.added.get(el)
		const ours = classes.filter((name) => before?.includes(name) || !el.classList.contains(name))

		if (before) el.classList.remove(...before.filter((name) => !ours.includes(name)))
		el.classList.add(...ours)

		if (!before) {
			for (const ref of this.elements) if (!ref.deref()) this.elements.delete(ref)
			this.elements.add(new WeakRef(el))
		}
		this.added.set(el, ours)
	}

	/** Takes every class this added off every element still around, and forgets them all. */
	clear() {
		for (const ref of this.elements) {
			const el = ref.deref()
			if (el) el.classList.remove(...(this.added.get(el) ?? []))
		}
		this.added = new WeakMap()
		this.elements = new Set()
	}
}
