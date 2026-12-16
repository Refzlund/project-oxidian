/*
	──────────────────────────────
	   Areas selected in the view
	──────────────────────────────
	Which cleared areas and redaction marks are selected now (design → Clear an area): one clicked (its pop-up
	deletes it), or cleared areas caught by Select's marquee or added with Shift, beside the editor's own
	selection. `$state`, so the page layer's outlines and the gutter's markers follow it.
*/

/** The cleared areas and redaction marks selected in a view, by id, in the order they were selected. */
export class AreaSelection {
	ids: readonly string[] = $state.raw([])

	/** Whether an area is selected. */
	has(id: string): boolean {
		return this.ids.includes(id)
	}

	/** Selects these alone (none: lets every one go); `add` keeps those selected before. */
	set(ids: readonly string[], add = false): void {
		const next = add ? [...this.ids, ...ids.filter((id) => !this.ids.includes(id))] : [...new Set(ids)]
		if (next.length === this.ids.length && next.every((id, i) => id === this.ids[i])) return
		this.ids = next
	}

	/** Selects an area beside the others, or lets it go when it was selected (Shift and a click). */
	toggle(id: string): void {
		this.ids = this.has(id) ? this.ids.filter((each) => each !== id) : [...this.ids, id]
	}

	/** Keeps only the areas a test keeps (those still in the note, still shown). */
	keep(test: (id: string) => boolean): void {
		const kept = this.ids.filter(test)
		if (kept.length !== this.ids.length) this.ids = kept
	}
}
