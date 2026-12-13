/*
	──────────────────────────────
	   Mermaid git graphs to shapes
	──────────────────────────────
	Reads a Mermaid `gitGraph` into the canvas's own shapes: each branch as a lane (its name in a label
	box at the lane's start, a faint dashed guide along it), each commit as a small shape on its branch's
	lane in the order written, and plain lines attached to the commits they join.

	→ KEY: the history is replayed as Mermaid's own model replays it (`GitHistory`): `branch` starts at
	  the current head and checks the new branch out, `merge` adds a merge commit with two parents,
	  `cherry-pick` a commit whose second parent is the one it copies. What Mermaid refuses (checking
	  out a branch that doesn't exist, merging a branch into itself …) throws `MermaidError`, since
	  Mermaid draws nothing for that code either.
	→ NOTE: a line from a commit on another lane bends once, as Mermaid's do: a branch's first commit is
	  reached straight across from where it branched off and then along its lane; a merged (or
	  cherry-picked) commit is reached along the merged branch's lane and then straight across. Where
	  that leg would run through another commit, it bends the other way.
	→ NOTE: commits show the ids written for them (`id:`) and their tags; the ids Mermaid makes up for
	  the others are random, so they're left out.
	→ Shapes: a commit is a circle in its branch's colour, a merge a ring, `REVERSE` a circle with a
	  cross, `HIGHLIGHT` a square. `gitGraph LR:` (the default) runs left to right, `TB:` top down,
	  `BT:` bottom up; branches are ordered by `order:`, as in Mermaid.
*/

import { attachPoint, type Point, type Rect } from './geometry'
import { fontSize, labelText, MermaidError, plainLabel, quoteOf, Shapes, statementsOf, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { settingValue } from './mermaid-common'
import type { BoxElement } from './model'

/*
	──────────────────────────────
	        Replaying history
	──────────────────────────────
*/

/** How a commit is drawn: the type written (`type:`), or what it is (a merge, a cherry-pick). */
type CommitLook = 'NORMAL' | 'REVERSE' | 'HIGHLIGHT' | 'MERGE' | 'CHERRY_PICK'

/** One commit of the history. */
interface Commit {
	/** Its id: the one written, or one made up (`custom` false). */
	id: string
	/** Whether its id was written in the code (only those are shown). */
	custom: boolean
	/** Its place in the order the commits were made. */
	seq: number
	/** How it's drawn (see `CommitLook`). */
	look: CommitLook
	/** Its tags, in the order written. */
	tags: string[]
	/** The ids of the commits it follows: the branch's previous head first, then what was merged or picked. */
	parents: string[]
	/** The branch it was made on. */
	branch: string
}

/** One branch of the history. */
interface Branch {
	name: string
	/** Its place among the lanes as written (`order:`, or the main branch's setting); none when not given. */
	order?: number
	/** When it was made, the main branch first. */
	made: number
}

/** The commit types `type:` takes. */
const writtenTypes = new Set(['NORMAL', 'REVERSE', 'HIGHLIGHT'])

/**
 * Mermaid's git model, replayed statement by statement: the branches, their heads, the current branch
 * and the commits. Each operation checks what Mermaid checks and throws `MermaidError` (the person's
 * fault, named in plain words) where Mermaid would refuse the diagram.
 */
class GitHistory {
	/** Commits by id; a later commit with the same id replaces the earlier one, as in Mermaid. */
	readonly commits = new Map<string, Commit>()
	/** Each branch's head commit's id, null while it has none; in the order made. */
	readonly heads = new Map<string, string | null>()
	readonly branches: Branch[] = []
	/** Whether a written id was used twice. */
	repeated = false
	/** The checked-out branch's name. */
	#current: string
	/** How many commits have been made. */
	#seq = 0

	/** @param main - The branch there is before the first statement (Mermaid's `mainBranchName`). */
	constructor(main: string, mainOrder: number | undefined) {
		this.#current = main
		this.heads.set(main, null)
		this.branches.push({ name: main, made: 0, ...(mainOrder !== undefined ? { order: mainOrder } : {}) })
	}

	/** The current branch's head commit, if it has one. */
	get #head(): Commit | undefined {
		const id = this.heads.get(this.#current)
		return id ? this.commits.get(id) : undefined
	}

	/** Adds a commit on the current branch, which becomes its head. */
	#add(commit: Omit<Commit, 'seq' | 'branch' | 'id' | 'custom'>, id: string | undefined): void {
		if (id && this.commits.has(id)) this.repeated = true
		// (A made-up id has a character no written id can have, so the two never meet.)
		const made = id || `\u0000${this.#seq}`
		this.commits.delete(made)
		this.commits.set(made, { ...commit, id: made, custom: !!id, seq: this.#seq++, branch: this.#current })
		this.heads.set(this.#current, made)
	}

	/** `commit`: a commit on the current branch after its head. */
	commit(id: string | undefined, look: CommitLook, tags: string[]): void {
		const head = this.#head
		this.#add({ look, tags, parents: head ? [head.id] : [] }, id)
	}

	/** `branch`: a new branch at the current head, checked out. */
	branch(name: string, order: number | undefined): void {
		if (this.heads.has(name)) throw new MermaidError(`The branch “${name}” already exists: give the new branch another name, or write “checkout ${name}” to switch to it.`)
		this.heads.set(name, this.#head?.id ?? null)
		this.branches.push({ name, made: this.branches.length, ...(order !== undefined ? { order } : {}) })
		this.#current = name
	}

	/** `checkout` (and `switch`): another branch becomes the current one. */
	checkout(name: string): void {
		if (!this.heads.has(name)) throw new MermaidError(`There’s no branch “${name}” to check out: make it first with “branch ${name}”.`)
		this.#current = name
	}

	/** `merge`: a merge commit on the current branch, joining the head of `other`, after Mermaid's checks. */
	merge(other: string, id: string | undefined, look: CommitLook, tags: string[]): void {
		const current = this.#current
		const head = this.#head
		const otherId = this.heads.get(other)
		const otherHead = otherId ? this.commits.get(otherId) : undefined
		// (Mermaid checks the head's branch first; a branch merged into itself gets the plainer message here.)
		if (current === other) throw new MermaidError(`“${other}” can’t be merged into itself: check out the branch to merge it into first.`)
		if (head && otherHead && head.branch === other) throw new MermaidError(`“${other}” can’t be merged into “${current}”: “${current}” ends at a commit of “${other}”, so the branch would be merged into itself. Add a commit on “${current}” first.`)
		if (!head) throw new MermaidError(`Nothing can be merged into “${current}” yet: it has no commits. Add a commit on it first.`)
		if (!this.heads.has(other)) throw new MermaidError(`There’s no branch “${other}” to merge: make it with “branch ${other}” and commit on it first.`)
		if (!otherHead) throw new MermaidError(`“${other}” can’t be merged: it has no commits yet.`)
		if (head === otherHead) throw new MermaidError(`“${other}” can’t be merged into “${current}”: both end at the same commit, so there’s nothing to merge.`)
		if (id && this.commits.has(id)) throw new MermaidError(`The id “${id}” is already a commit’s: a merge needs an id of its own.`)
		this.#add({ look, tags, parents: [head.id, otherHead.id] }, id)
	}

	/** `cherry-pick`: a copy of commit `id` on the current branch; Mermaid's checks in its order. */
	cherryPick(id: string | undefined, parent: string | undefined, tags: string[] | undefined): void {
		const current = this.#current
		const source = id ? this.commits.get(id) : undefined
		if (!source) throw new MermaidError(id ? `There’s no commit “${id}” to cherry-pick: give the commit that id (id: "${id}") before the cherry-pick.` : 'A cherry-pick needs the id of the commit it copies, as in cherry-pick id: "A".')
		if (parent && !source.parents.includes(parent)) throw new MermaidError(`“${parent}” isn’t a parent of “${source.id}”, so it can’t be the parent a cherry-pick follows.`)
		if (source.look === 'MERGE' && !parent) throw new MermaidError(`“${source.id}” is a merge: say which of its parents to follow with parent: "…".`)
		if (source.branch === current) throw new MermaidError(`“${source.id}” is already on “${current}”: check out another branch before cherry-picking it.`)
		const head = this.#head
		if (!head) throw new MermaidError(`Nothing can be cherry-picked onto “${current}” yet: it has no commits. Add a commit on it first.`)
		const tag = `cherry-pick:${source.id}${source.look === 'MERGE' ? `|parent:${parent}` : ''}`
		this.#add({ look: 'CHERRY_PICK', tags: tags ?? [tag], parents: [head.id, source.id] }, undefined)
	}
}

/*
	──────────────────────────────
	        Reading the code
	──────────────────────────────
*/

/** Which way the commits run: left to right (Mermaid's default), top down, or bottom up. */
type GitDirection = 'LR' | 'TB' | 'BT'

/** A git graph as read from the code. */
interface GitGraph {
	/** From the header line (`gitGraph TB:`); left to right when it names none. */
	direction: GitDirection
	/** Its title as written, if it has one. */
	title?: string
	/** The history the statements made. */
	history: GitHistory
}

/** A quoted string or a bare word. */
const valuePattern = `"[^"]*"|'[^']*'|[^\\s"']+`
/** One option of a statement (`id: "A"`, `order: 2`, …) or a bare quoted message, from where the last one ended. */
const optionPattern = new RegExp(`\\s*(?:(id|msg|tag|type|order|parent)\\s*:\\s*(${valuePattern})|("[^"]*"|'[^']*'))`, 'y')

/** A value as written, its quotes taken off and its character codes read. */
const unquoted = (value: string) => labelText(/^'.*'$/.test(value) ? value.slice(1, -1) : value)

/** A statement's options, in order: `[key, value]`, a bare message as `msg`. */
type Options = [string, string][]

/**
 * The options written after a statement's keyword (and its branch name).
 * @returns Null when something in `text` isn't an option.
 */
function optionsOf(text: string): Options | null {
	const options: Options = []
	optionPattern.lastIndex = 0
	while (optionPattern.lastIndex < text.length) {
		const found = optionPattern.exec(text)
		if (!found) return /^\s*$/.test(text.slice(optionPattern.lastIndex)) ? options : null
		options.push(found[1] ? [found[1], unquoted(found[2])] : ['msg', unquoted(found[3])])
	}
	return options
}

/**
 * Plays one statement on the history.
 * @returns False when it couldn't be read (an option the statement doesn't take, a bad type …).
 * @throws MermaidError for an operation Mermaid refuses.
 */
function play(history: GitHistory, keyword: string, rest: string): boolean {
	const named = keyword === 'branch' || keyword === 'checkout' || keyword === 'switch' || keyword === 'merge'
	const name = named ? new RegExp(`^(${valuePattern})`).exec(rest) : null
	if (named && !name) return false
	const options = optionsOf(named ? rest.slice(name![0].length) : rest)
	if (!options) return false
	const allowed: Record<string, string[]> = { commit: ['id', 'msg', 'tag', 'type'], branch: ['order'], merge: ['id', 'tag', 'type'], 'cherry-pick': ['id', 'tag', 'parent'] }
	if (options.some(([key]) => !(allowed[keyword] ?? []).includes(key))) return false
	const last = (key: string) => options.filter(([k]) => k === key).pop()?.[1]
	const tags = options.filter(([key]) => key === 'tag').map(([, value]) => value)
	const type = last('type')
	if (type !== undefined && !writtenTypes.has(type)) return false
	const order = last('order')
	if (order !== undefined && !/^\d+$/.test(order)) return false
	const branchName = name ? unquoted(name[1]) : ''
	if (keyword === 'commit') history.commit(last('id'), (type as CommitLook) ?? 'NORMAL', tags)
	else if (keyword === 'branch') history.branch(branchName, order === undefined ? undefined : Number(order))
	else if (keyword === 'merge') history.merge(branchName, last('id'), (type as CommitLook) ?? 'MERGE', tags)
	else if (keyword === 'cherry-pick') history.cherryPick(last('id'), last('parent'), tags.length ? tags : undefined)
	else history.checkout(branchName)
	return true
}

/**
 * Reads the code into its history, replaying each statement.
 * @param warnings - Gets a sentence for each line skipped and each thing drawn otherwise than in Mermaid.
 * @throws MermaidError for an operation Mermaid refuses, or when there's nothing to draw.
 */
function readGitGraph(source: string, warnings: Set<string>): GitGraph {
	const [header = '', ...statements] = statementsOf(source)
	const direction = (/\b(LR|TB|BT)\s*:/.exec(header)?.[1] as GitDirection | undefined) ?? 'LR'
	const mainOrder = settingValue(source, 'mainBranchOrder')
	const history = new GitHistory(settingValue(source, 'mainBranchName') || 'main', mainOrder && /^\d+$/.test(mainOrder) ? Number(mainOrder) : undefined)
	let title = settingValue(source, 'title')
	for (const statement of statements) {
		const titled = /^title\s+(.+)$/.exec(statement)
		if (titled) {
			title = titled[1]
			continue
		}
		// Accessibility text isn't drawn.
		if (/^acc(?:Title|Descr)\s*[:{]/.test(statement) || statement === '}') continue
		const found = /^(commit|branch|checkout|switch|merge|cherry-pick)(?=\s|$)\s*(.*)$/.exec(statement)
		if (!found || !play(history, found[1], found[2])) warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
	}
	if (history.repeated) warnings.add('A commit id used twice was drawn once, at its last commit, as Mermaid draws it.')
	if (!history.commits.size && history.branches.length === 1) throw new MermaidError('This git graph has no commits to draw.')
	return { direction, ...(title ? { title } : {}), history }
}

/*
	──────────────────────────────
	            Layout
	──────────────────────────────
	Placed along two axes first: `t` along the history (commit after commit) and `l` across the lanes.
	`Axes.rect` / `Axes.point` turn them into the canvas's x and y for the direction.
*/

/** A commit's circle's width. */
const commitSize = 24
/** A `HIGHLIGHT` commit's square's width. */
const squareSize = 22
/** The font size of commit ids, tags and branch names. */
const smallFont = 13
/** The least space from one commit to the next along the history. */
const leastStep = 56
/** Space along the history between neighbouring commits' labels. */
const labelGap = 16
/** Space between a commit and its id or tags. */
const besideGap = 6
/** Space between neighbouring lanes' labels and tags. */
const laneGap = 24
/** Space between a branch's name and its lane's first commit place. */
const nameGap = 28
/** How far the lanes' guides run past the last commit. */
const tail = 40
/** Room inside a tag's or a branch name's box around its text. */
const tagPad = { w: 8, h: 4 }
/** Branch colours, cycled through by lane (strong, so lines in them read; white text reads on them). */
const laneColours = ['#2f6fdf', '#d9480f', '#2b8a3e', '#c2255c', '#7048e8', '#0c8599', '#e67700', '#5c940d']

/** The fill and outline of tags. */
const tagLook = { fill: '#fff4c2', stroke: '#b08900' }

/** A size along the history (`t`) and across the lanes (`l`). */
interface Span {
	t: number
	l: number
}

/** A box's size along the history and across the lanes: left to right has the history along x, the others along y. */
const spanOf = (direction: GitDirection, size: { w: number; h: number }): Span => (direction === 'LR' ? { t: size.w, l: size.h } : { t: size.h, l: size.w })

/** Turns places along the history (`t`) and across the lanes (`l`) into the canvas's coordinates. */
interface Axes {
	/** A box spanning `t0`…`t1` along the history and `l0`…`l1` across the lanes. */
	rect(t0: number, t1: number, l0: number, l1: number): Rect
	point(t: number, l: number): Point
}

/**
 * The axes for a direction: left to right puts the history along x; top down and bottom up put it
 * along y, bottom up running from the bottom.
 * @param first - The smallest place along the history anything takes (where the branch names start).
 * @param last - The largest (where the lanes' guides end).
 * @param top - Room kept above everything, for the title.
 */
function axesFor(direction: GitDirection, first: number, last: number, top: number): Axes {
	const rect = (t0: number, t1: number, l0: number, l1: number): Rect => {
		if (direction === 'LR') return { x: t0 - first, y: l0 + top, w: t1 - t0, h: l1 - l0 }
		const y = direction === 'TB' ? t0 - first : last - t1
		return { x: l0, y: y + top, w: l1 - l0, h: t1 - t0 }
	}
	return {
		rect,
		point: (t, l) => {
			const at = rect(t, t, l, l)
			return { x: at.x, y: at.y }
		}
	}
}

/** A label at the small font with its box's size. */
interface Label {
	text: string
	w: number
	h: number
}

/** A label at the small font, sized (`padded` adds a box's room around the text). */
function smallLabel(text: string, measure: MeasureLabel, padded: boolean): Label {
	const size = measure(text, smallFont)
	const pad = padded ? tagPad : { w: 0, h: 0 }
	// Even sizes, so a label centred on a commit lands on whole pixels, as the shapes' corners do.
	const even = (length: number) => Math.ceil(length / 2) * 2
	return { text, w: even(size.w + 2 * pad.w), h: even(size.h + 2 * pad.h) }
}

/** Branches in Mermaid's lane order: by `order:`; one without comes after order 0 and before order 1, in the order made. */
function laneOrder(branches: Branch[]): Branch[] {
	const key = (branch: Branch) => branch.order ?? (branch.made + 1) / (branches.length + 2)
	return [...branches].sort((a, b) => key(a) - key(b) || a.made - b.made)
}

/** Where everything of a git graph goes, along the history and across the lanes. */
interface Plan {
	/** The commits in the order made. */
	commits: Commit[]
	/** Each commit's place along the history. */
	times: number[]
	/** Each commit's id label (null when not shown) and tags label (null when it has none). */
	ids: (Label | null)[]
	tags: (Label | null)[]
	/** The branches in lane order. */
	lanes: Branch[]
	/** Each branch's lane, by name. */
	laneOf: Map<string, number>
	/** Each lane's middle, across the lanes. */
	places: number[]
	/** Each lane's name label. */
	names: Label[]
	/** Where the branch names end along the history (they sit before it). */
	namesEnd: number
	/** Where the branch names start: the least place along the history anything takes. */
	first: number
	/** Where the lanes' guides end: the most. */
	last: number
}

/**
 * Places the commits along the history, each far enough from the one before for both their labels,
 * and the lanes across, each far enough from the one before for their tags, ids and names.
 */
function planOf(history: GitHistory, direction: GitDirection, measure: MeasureLabel, show: { ids: boolean; branches: boolean }): Plan {
	const commits = [...history.commits.values()].sort((a, b) => a.seq - b.seq)
	const ids = commits.map((commit) => (show.ids && commit.custom ? smallLabel(plainLabel(commit.id), measure, false) : null))
	const tags = commits.map((commit) => (commit.tags.length ? smallLabel(commit.tags.map(plainLabel).join('\n'), measure, true) : null))
	const span = (label: Label | null) => (label ? spanOf(direction, label) : { t: 0, l: 0 })

	const extent = commits.map((_, i) => Math.max(commitSize, span(ids[i]).t, span(tags[i]).t))
	const times: number[] = []
	commits.forEach((_, i) => times.push(i === 0 ? 0 : times[i - 1] + Math.ceil(Math.max(leastStep, (extent[i - 1] + extent[i]) / 2 + labelGap))))

	const lanes = laneOrder(history.branches)
	const laneOf = new Map(lanes.map((branch, lane) => [branch.name, lane]))
	const names = lanes.map((branch) => smallLabel(plainLabel(branch.name), measure, true))
	const onLane = (lane: number, labels: (Label | null)[]) => commits.map((commit, i) => (laneOf.get(commit.branch) === lane && labels[i] ? commitSize / 2 + besideGap + span(labels[i]).l : 0))
	const reach = (lane: number, labels: (Label | null)[]) => Math.max(commitSize / 2, show.branches ? spanOf(direction, names[lane]).l / 2 : 0, ...onLane(lane, labels))
	// Tags go before a lane (above it, or left of it), ids after it.
	const before = lanes.map((_, lane) => reach(lane, tags))
	const after = lanes.map((_, lane) => reach(lane, ids))
	const places: number[] = []
	lanes.forEach((_, lane) => places.push(lane === 0 ? Math.ceil(before[0]) : places[lane - 1] + Math.ceil(Math.max(leastStep, after[lane - 1] + laneGap + before[lane]))))

	// The names end before the first commit's labels start.
	const namesEnd = Math.min(-nameGap, -(extent[0] ?? 0) / 2 - labelGap)
	const first = show.branches ? namesEnd - Math.max(...names.map((name) => spanOf(direction, name).t)) : -(extent[0] ?? 0) / 2
	const last = (times[times.length - 1] ?? 0) + Math.max(tail, (extent[extent.length - 1] ?? 0) / 2 + labelGap)
	return { commits, times, ids, tags, lanes, laneOf, places, names, namesEnd, first, last }
}

/** Draws one commit as its look says, in its branch's colour. */
function drawCommit(shapes: Shapes, commit: Commit, rect: Rect, colour: string): BoxElement {
	if (commit.look === 'HIGHLIGHT') return shapes.box('rectangle', rect, '', { fill: colour, stroke: colour })
	if (commit.look === 'MERGE') return shapes.box('ellipse', rect, '', { fill: '#ffffff', stroke: colour, strokeWidth: 4 })
	if (commit.look === 'REVERSE') return shapes.box('ellipse', rect, '✕', { fill: colour, stroke: colour, textColor: '#ffffff', fontSize: 14 })
	return shapes.box('ellipse', rect, '', { fill: colour, stroke: colour })
}

/**
 * Joins each commit to its parents with attached lines: straight along a lane, bent once between lanes
 * (see the file's notes), straight across when both bends would run through other commits.
 * @param drawn - Each commit's shape, by id.
 */
function joinParents(shapes: Shapes, plan: Plan, axes: Axes, drawn: Map<string, BoxElement>): void {
	const { commits, times, laneOf, places } = plan
	const index = new Map(commits.map((commit, i) => [commit.id, i]))
	const blocked = (lane: number, from: number, to: number) =>
		commits.some((commit, i) => laneOf.get(commit.branch) === lane && times[i] > Math.min(from, to) && times[i] < Math.max(from, to))
	commits.forEach((commit, i) => {
		commit.parents.forEach((parentId, which) => {
			const p = index.get(parentId)
			// (A parent whose id a later commit took is that commit now, as in Mermaid.)
			if (p === undefined) return
			const [from, to] = [drawn.get(commits[p].id)!, drawn.get(commit.id)!]
			const [parentLane, lane] = [laneOf.get(commits[p].branch)!, laneOf.get(commit.branch)!]
			// A branch's line is its own colour; a line from a merged or picked commit, the colour of where it came from.
			const look = { stroke: laneColours[(which === 0 ? lane : parentLane) % laneColours.length], strokeWidth: 2 }
			if (parentLane === lane) {
				shapes.connect(from, to, look)
				return
			}
			const acrossFirst = { t: times[p], l: places[lane], free: !blocked(lane, times[p], times[i]) }
			const alongFirst = { t: times[i], l: places[parentLane], free: !blocked(parentLane, times[p], times[i]) }
			const [preferred, fallback] = which === 0 ? [acrossFirst, alongFirst] : [alongFirst, acrossFirst]
			const corner = preferred.free ? preferred : fallback.free ? fallback : null
			if (!corner) {
				shapes.connect(from, to, look)
				return
			}
			const bend = axes.point(corner.t, corner.l)
			shapes.path([attachPoint(from, bend), bend, attachPoint(to, bend)], look, { start: from, end: to })
		})
	})
}

/**
 * The canvas's shapes for Mermaid `gitGraph` code: branches as lanes with their names, commits as small
 * shapes on them, and attached lines joining each commit to its parents.
 * @param at - Where the graph's top-left corner goes.
 * @throws MermaidError for an operation Mermaid refuses (checking out or merging a branch that doesn't
 *   exist, merging a branch into itself, cherry-picking a commit that doesn't exist …), or when there's
 *   nothing to draw.
 */
export function gitGraphToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const shapes = new Shapes(random)
	const { direction, title, history } = readGitGraph(source, shapes.warnings)
	const show = { ids: settingValue(source, 'showCommitLabel') !== 'false', branches: settingValue(source, 'showBranches') !== 'false' }
	if (settingValue(source, 'parallelCommits') === 'true') shapes.warnings.add('Parallel commits (parallelCommits) were drawn one after another, in the order made.')
	const plan = planOf(history, direction, measure, show)
	const { commits, times, ids, tags, lanes, places, names } = plan
	if (commits.some((commit) => commit.look === 'CHERRY_PICK')) shapes.warnings.add('Cherry-picked commits are drawn as plain commits; their tag names the commit they copy.')

	let top = 0
	if (title) {
		const text = plainLabel(labelText(title))
		const size = measure(text, fontSize * 1.5)
		shapes.text({ x: 0, y: 0, w: Math.ceil(size.w), h: Math.ceil(size.h) }, text, { fontSize: fontSize * 1.5 })
		top = Math.ceil(size.h) + 24
	}
	const axes = axesFor(direction, plan.first, plan.last, top)
	const colourOf = (lane: number) => laneColours[lane % laneColours.length]

	if (show.branches) {
		names.forEach((name, lane) => {
			const span = spanOf(direction, name)
			const rect = axes.rect(plan.namesEnd - span.t, plan.namesEnd, places[lane] - span.l / 2, places[lane] + span.l / 2)
			shapes.box('rectangle', rect, name.text, { fill: colourOf(lane), stroke: colourOf(lane), textColor: '#ffffff', fontSize: smallFont, radius: 4 })
		})
	}

	const drawn = new Map<string, BoxElement>()
	commits.forEach((commit, i) => {
		const lane = plan.laneOf.get(commit.branch)!
		const [t, l] = [times[i], places[lane]]
		const half = (commit.look === 'HIGHLIGHT' ? squareSize : commitSize) / 2
		drawn.set(commit.id, drawCommit(shapes, commit, axes.rect(t - half, t + half, l - half, l + half), colourOf(lane)))
		const id = ids[i]
		if (id) {
			const span = spanOf(direction, id)
			const from = l + commitSize / 2 + besideGap
			shapes.text(axes.rect(t - span.t / 2, t + span.t / 2, from, from + span.l), id.text, { fontSize: smallFont })
		}
		const tag = tags[i]
		if (tag) {
			const span = spanOf(direction, tag)
			const to = l - commitSize / 2 - besideGap
			shapes.box('rectangle', axes.rect(t - span.t / 2, t + span.t / 2, to - span.l, to), tag.text, { ...tagLook, fontSize: smallFont, radius: 4 })
		}
	})

	// A faint guide along each lane where no line of its own runs: before its first commit and after its last.
	if (show.branches) {
		lanes.forEach((branch, lane) => {
			const own = commits.flatMap((commit, i) => (commit.branch === branch.name ? [times[i]] : []))
			const start = plan.namesEnd + besideGap
			const stretches = own.length ? [[start, own[0] - commitSize / 2 - besideGap], [own[own.length - 1] + commitSize / 2 + besideGap, plan.last]] : [[start, plan.last]]
			for (const [from, to] of stretches) {
				if (to - from > besideGap) shapes.path([axes.point(from, places[lane]), axes.point(to, places[lane])], { stroke: colourOf(lane), strokeStyle: 'dashed', strokeWidth: 1 })
			}
		})
	}

	joinParents(shapes, plan, axes, drawn)
	return shapes.result(at, 'This git graph has no commits to draw.')
}
