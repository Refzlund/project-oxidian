/*
	──────────────────────────────
	   The same block, in a note that changed
	──────────────────────────────
	Which of a note's blocks is the one that is being edited here, once others changed the note: told by the texts of all
	its blocks before and after, and by what stands over each of them.

	→ KEY: blocks look alike. A week's sheet is a copy of the week before, a drawing is pasted to go on from. So a block that
	  was made from the same text isn't the one looked for just by that: it has to stand under the same heading, or among the
	  others where that one stood.
	→ KEY: not sure is an answer. The person is told then, with theirs to copy; put into another block, it would be gone for
	  her, and in the way there, and nobody would know.
	→ GOTCHA: one that reads as before may be a copy of it, and it the one that changed. So what was made from it always counts,
	  unless it has a heading or a line of its own over it.
	→ NOTE: the less changed between the two texts, the surer the answer. So it is asked at every text that is read (`BlockNote`).
*/

/** Whether a block's text was made from another: surely; maybe, as with an empty one, even from itself; or not, one taken out and another put in. */
export type Kin = 'surely' | 'maybe' | 'no'

/** A block as it stands in a note. */
export interface Standing {
	source: string
	/** The last heading between the block before it and this one, or ''. */
	heading: string
	/** The last line with a word in it there, or ''. */
	line: string
}

/**
 * Finds the block `was[mine]` among `now`.
 * @param was - every block, in order, when it was last known which one it is
 * @param now - every block now
 * @param kin - whether the second text was made from the first
 * @returns its index in `now`; 'gone' where one was taken out, this one as far as that tells; 'unsure' where another one may be
 *   meant; several where one just like it was put in and all of them read as before: it is one of those
 */
export function followed(was: readonly Standing[], mine: number, now: readonly Standing[], kin: (base: string, theirs: string) => Kin): number | 'gone' | 'unsure' | readonly number[] {
	const under = underTheSame(was, now, kin)
	const found = under.get(mine)
	if (found !== undefined) return found
	const lost = now.length < was.length ? 'gone' : 'unsure'

	// What is left of both, once those are out that are known by what stands over them.
	const source = was[mine].source
	const taken = new Set(under.values())
	const old = [...was.keys()].filter((n) => !under.has(n))
	const left = [...now.keys()].filter((n) => !taken.has(n))
	const alike = old.filter((n) => was[n].source === source)
	const same = left.filter((n) => now[n].source === source)
	const fresh = beyond(left, now, old, was)
	const missing = beyond(old, was, left, now)

	// What was made from it, as far as that tells: one that changed, or a copy. (A copy of another one wasn't.)
	const explained = (n: number) => missing.some((m) => was[m].source !== source && kin(was[m].source, now[n].source) === 'surely')
	const made = fresh.filter((n) => !was.some((one) => one.source === now[n].source)).map((n) => ({ n, kin: kin(source, now[n].source) }))
	const sure = made.filter((one) => one.kin === 'surely').map(({ n }) => n)
	const maybe = made.filter((one) => one.kin === 'maybe').map(({ n }) => n)

	if (same.length >= alike.length) {
		// (Beside a changed one, one that reads as before may be a copy put in. An empty one, or one beside an empty one, is just new.)
		if ([...sure, ...maybe.filter((n) => !isEmpty(source, kin) && !isEmpty(now[n].source, kin))].some((n) => !explained(n))) return lost
		/** Whether what stands over `now[n]` stood over `was[m]`. */
		const keeps = (m: number, n: number) => (['heading', 'line'] as const).some((key) => was[m][key] && was[m][key] === now[n][key])
		const another = (n: number) => !keeps(mine, n) && (alike.some((m) => keeps(m, n)) || same.some((one) => keeps(mine, one)))
		// As many as before: the same one of them, wherever they stand by now.
		if (same.length === alike.length) {
			const place = same[alike.indexOf(mine)]
			// (One that is new stands where this one stood, and may have been made from it: this one, in a place that is new, may just have been put in.)
			const stands = !was.some((_, m) => keeps(m, place)) && now.some((one, n) => !was.some((other) => other.source === one.source) && !isEmpty(one.source, kin) && keeps(mine, n) && kin(source, one.source) !== 'no')
			return stands || another(place) ? lost : place
		}
		// One like it put in: the others tell where, if they stand as they stood.
		const places = new Set(now.length === was.length + 1 ? without(now, was, source).map((put) => (mine < put ? mine : mine + 1)) : [])
		const [place] = places
		return places.size === 1 && !another(place) ? place : same
	}

	// One like it taken out, and nothing else: the others tell which.
	if (!fresh.length && missing.length === 1) {
		const places = new Set(without(was, now, source).map((out) => (out === mine ? null : mine < out ? mine : mine - 1)))
		const [place = null] = places
		return places.size === 1 && place !== null ? place : lost
	}

	// (Of several that read the same it has to be sure, but where they are empty: nothing was made from one of those surely.)
	const candidates = sure.length || (alike.length > 1 && !isEmpty(source, kin)) ? sure : maybe
	const [changed] = candidates
	if (candidates.length !== 1) return lost
	// (Another one that changed or went may be what it was made from.)
	if (explained(changed)) return lost
	if (!sure.length && (now.length !== was.length || missing.length > 1)) return lost
	// (Under another heading, and changed as well: another week's.)
	if (was[mine].heading && now[changed].heading && now[changed].heading !== was[mine].heading) return lost

	// One of those that read as `source` changed. The rest standing in the order they stood in, it is known which.
	const before = [...was.keys()].filter((n) => under.has(n) || was[n].source === source || !missing.includes(n))
	const after = [...now.keys()].filter((n) => taken.has(n) || n === changed || !fresh.includes(n))
	const at = after.indexOf(changed)
	const inOrder = before.length === after.length && before.every((n, place) => (place === at ? was[n].source === source : under.has(n) ? under.get(n) === after[place] : was[n].source === now[after[place]].source))
	return inOrder ? after[before.indexOf(mine)] : lost
}

/** Whether nothing is in a block that reads `source`. */
const isEmpty = (source: string, kin: (base: string, theirs: string) => Kin) => kin(source, source) !== 'surely'

/**
 * The blocks known by what stands over them: a heading, or a line, that no other block has, before and after. Not one under which
 * another block was put, nor one with another just below it that may be it, as a copy pasted above it stands under its heading;
 * nor one that changed, where another reads as it did, or another one that is gone may have become it.
 * @returns the index in `now` for each index in `was` that is known so
 */
function underTheSame(was: readonly Standing[], now: readonly Standing[], kin: (base: string, theirs: string) => Kin): Map<number, number> {
	const known = new Map<number, number>()
	/** Where each stands by its heading, and by its line: the blocks of `now` that have it, if no other one has. */
	const places = was.map((over) =>
		(['heading', 'line'] as const).flatMap((key) => {
			const [before, after] = [was, now].map((blocks) => blocks.flatMap((one, at) => (over[key] && one[key] === over[key] ? [at] : [])))
			return before.length === 1 && after.length === 1 ? after : []
		})
	)
	const reads = (blocks: readonly Standing[], source: string) => blocks.some((one) => one.source === source)
	const bare = (blocks: readonly Standing[], source: string) => blocks.filter((one) => !one.heading && !one.line && one.source === source).length

	const count = (blocks: readonly Standing[], source: string) => blocks.filter((one) => one.source === source).length

	for (const [n, { source }] of was.entries()) {
		const [place] = places[n]
		if (place === undefined || places[n].some((one) => one !== place) || [...known.values()].includes(place)) continue
		const text = now[place].source
		if (text !== source) {
			if (reads(was, text) || kin(source, text) === 'no') continue
			// (As many still read as it did: it may be one of those, and this one new under its heading.)
			if (count(now, source) >= count(was, source)) continue
			// (Another one that isn't there any more as it was may be this one, where this one was taken out with the heading below it.)
			const rival = was.some((other, m) => {
				if (m <= n || reads(now, other.source) || (places[m].length && !places[m].includes(place))) return false
				const kinship = kin(other.source, text)
				return kinship === 'surely' || (kinship === 'maybe' && kin(source, text) === 'maybe')
			})
			if (rival) continue
		}

		const another = now.some((one, at) => {
			if (at === place || one.heading || one.line) return false
			if (one.source === source) return bare(now, source) > bare(was, source)
			if (reads(was, one.source) || kin(source, one.source) === 'no' || isEmpty(one.source, kin) || (text === source && isEmpty(source, kin))) return false
			return !was.some((other, m) => m !== n && !reads(now, other.source) && kin(other.source, one.source) === 'surely')
		})
		if (!another) known.set(n, place)
	}
	return known
}

/** Which of the blocks in `more` that read `source` can be left out, so that the rest reads as `fewer`. */
function without(more: readonly Standing[], fewer: readonly Standing[], source: string): number[] {
	return more.flatMap((one, out) => (one.source === source && fewer.every((other, n) => other.source === more[n < out ? n : n + 1].source) ? [out] : []))
}

/** Which of the blocks `ones` of `all` read as none of the blocks `others` of `rest`: of several alike, the last ones. */
function beyond(ones: readonly number[], all: readonly Standing[], others: readonly number[], rest: readonly Standing[]): number[] {
	const left = others.map((n) => rest[n].source)
	return ones.filter((n) => {
		const at = left.indexOf(all[n].source)
		if (at !== -1) left.splice(at, 1)
		return at === -1
	})
}

/** The blocks of a note, each with what stands over it. */
export function standing(text: string, blocks: readonly { from: number; to: number; source: string }[], plain: (source: string) => string): Standing[] {
	return blocks.map(({ from, source }, n) => {
		const [heading, line] = over(text.slice(n ? blocks[n - 1].to : 0, from))
		return { source: plain(source), heading, line }
	})
}

/** The last heading, and the last line with a word in it, of the text between two blocks: '' for none. Other code blocks are left out. */
function over(between: string): [heading: string, line: string] {
	let [heading, line, fence] = ['', '', '']
	for (const one of between.split('\n').map((each) => each.trim())) {
		const mark = /^(?:`{3,}|~{3,})/.exec(one)?.[0] ?? ''
		if (fence) {
			if (mark.startsWith(fence)) fence = ''
			continue
		}
		if (mark) {
			// (Right below another block, no line stands over it.)
			;[fence, line] = [mark, '']
			continue
		}
		if (/^#{1,6}\s/.test(one)) heading = one
		if (/[\p{L}\p{N}]/u.test(one)) line = one
	}
	return [heading, line]
}
