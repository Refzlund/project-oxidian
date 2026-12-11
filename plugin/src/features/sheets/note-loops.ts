/*
	──────────────────────────────
	   Notes that read each other
	──────────────────────────────
	A spreadsheet's workbook is built whole, and building it reads every other note its formulas name,
	which builds their workbooks in turn. Two notes can read each other without any cell depending on
	itself: Ping's B1 reads Pong's A1, which reads Ping's A1, a plain number. Asking for Ping builds Pong,
	which asks for Ping again while it is being built.

	That second ask gets a stand-in: Ping built once more, where a further ask for a note being built
	answers null (the loop's error). The stand-in's A1 is right, so Pong's A1 and Ping's B1 are too. A
	real loop between cells reaches the error and shows it. Only one stand-in level is built, so a chain
	that crosses back and forth more than once can show the error too.

	→ KEY: a workbook built inside another one's build while a loop was met holds values that depend on
	  which notes were being built at the time (its context). It is reused for the rest of the outermost
	  build in that same context only, and never kept. The outermost workbook is kept: it was built with
	  nothing else being built, so building it again would give the same values.
	→ GOTCHA: without that reuse, every cell naming the other note rebuilds it, and each rebuild builds
	  stand-ins for every cell naming back: thousands of builds for two sheets of 30 references. Reusing
	  it across contexts is wrong the other way: a note first built inside a stand-in (where the loop
	  answers null) would hand that error to cells read later, outside the stand-in.
*/

/** Builds workbooks for notes whose formulas may read each other, guarding against loops (see above). */
export class NoteLoops<W> {
	/** Notes whose workbook is being built now, outermost first. */
	#building = new Set<string>()
	/** Notes being built now whose build met a loop. */
	#tainted = new Set<string>()
	/** Whether a stand-in is being built (a loop inside it answers null). */
	#standIn = false
	/** Workbooks that met a loop, built during the current outermost build, by note and context (`#key`). */
	#built = new Map<string, W>()
	/** Stand-ins built during the current outermost build, by note and context. */
	#standIns = new Map<string, W>()

	/**
	 * The workbook of the note at `path`, built now; null for a loop that can't be followed.
	 *
	 * @param path - The note, as a key.
	 * @param build - Builds its workbook. May call `workbook` again for other notes (or this one).
	 * @param keep - Keeps a workbook that can be reused until values change (the caller's cache).
	 */
	workbook(path: string, build: () => W, keep: (workbook: W) => void): W | null {
		if (this.#building.has(path)) return this.#standInFor(path, build)
		const key = this.#key(path)
		// (Whoever reads it now is already marked: the same notes were being built when it met its loop.)
		const known = this.#built.get(key)
		if (known) return known

		const outermost = this.#building.size === 0
		this.#building.add(path)
		try {
			const workbook = build()
			if (outermost || !this.#tainted.has(path)) keep(workbook)
			else this.#built.set(key, workbook)
			return workbook
		} finally {
			this.#building.delete(path)
			this.#tainted.delete(path)
			if (outermost) {
				this.#built.clear()
				this.#standIns.clear()
			}
		}
	}

	/** The note was asked for while being built: every note being built met a loop; a stand-in answers once. */
	#standInFor(path: string, build: () => W): W | null {
		this.#taintBuilding()
		if (this.#standIn) return null
		const key = this.#key(path)
		const known = this.#standIns.get(key)
		if (known) return known
		this.#standIn = true
		try {
			const workbook = build()
			this.#standIns.set(key, workbook)
			return workbook
		} finally {
			this.#standIn = false
		}
	}

	/** A note in the current context: the notes being built now, and whether inside a stand-in. */
	#key(path: string): string {
		return [path, this.#standIn ? 'stand-in' : '', ...this.#building].join('\u0000')
	}

	/** Every note being built now has met a loop: its values may come from a stand-in. */
	#taintBuilding() {
		for (const building of this.#building) this.#tainted.add(building)
	}
}
