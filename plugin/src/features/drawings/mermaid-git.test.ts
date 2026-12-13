import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { gitGraphToElements } from './mermaid-git'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { type BoxElement, isBox, isPath, type PathElement } from './model'

/** A stand-in for the editor's text measuring: half the font size a character, 1.25 a line. */
const measure: MeasureLabel = (text, size) => {
	const lines = text.split('\n')
	return { w: Math.max(...lines.map((line) => line.length)) * size * 0.5, h: lines.length * size * 1.25 }
}

/** A repeatable random source (mulberry32), so ids are the same every run. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const convert = (source: string, at = { x: 0, y: 0 }) => gitGraphToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const centreOf = (el: Rect) => ({ x: el.x + el.w / 2, y: el.y + el.h / 2 })

/** The commits (circles and squares, the small shapes with no label of their own but a cross), in the order drawn. */
const commitsOf = (result: MermaidResult) => shapesOf(result).filter((el) => el.w <= 24 && el.h <= 24 && el.type !== 'text')

/** The box whose label is `text` (a branch name, an id, a tag). */
function labelled(result: MermaidResult, text: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text === text)
	if (found.length !== 1) throw new Error(`expected one box labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The commit an id label names: the commit just above it (left to right, ids sit under their commits). */
function commitNamed(result: MermaidResult, id: string): BoxElement {
	const label = labelled(result, id)
	const centre = centreOf(label)
	return commitsOf(result).reduce((best, commit) => (Math.hypot(centreOf(commit).x - centre.x, centreOf(commit).y - centre.y) < Math.hypot(centreOf(best).x - centre.x, centreOf(best).y - centre.y) ? commit : best))
}

/** The attached lines from `from` to `to`. */
const linksBetween = (result: MermaidResult, from: BoxElement, to: BoxElement): PathElement[] => linesOf(result).filter((line) => line.start?.id === from.id && line.end?.id === to.id)

/** A line's points on the canvas. */
const pointsOf = (line: PathElement) => line.points.map(([x, y]) => ({ x: line.x + x, y: line.y + y }))

/** Frames first, shapes next, lines last; and no two shapes overlap. */
function expectTidy(result: MermaidResult) {
	const ranks = result.elements.map((el) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1))
	expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
	const shapes = shapesOf(result)
	for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) expect(overlaps(shapes[i], shapes[j])).toBe(false)
}

/** The docs' merge example. */
const mergeExample = `gitGraph
       commit
       commit
       branch develop
       commit
       commit
       commit
       checkout main
       commit
       commit
       merge develop
       commit
       commit`

describe('git graph', () => {
	test('the docs’ first example: three commits on main, in a row, joined by attached lines', () => {
		const result = convert('gitGraph\n       commit\n       commit\n       commit')
		const commits = commitsOf(result)
		expect(commits).toHaveLength(3)
		for (const commit of commits) {
			expect(commit.type).toBe('ellipse')
			expect(commit.w).toBe(commit.h)
		}
		for (let i = 1; i < 3; i++) {
			expect(commits[i].y).toBe(commits[0].y)
			expect(commits[i].x).toBeGreaterThan(commits[i - 1].x + commits[i - 1].w)
			const [line] = linksBetween(result, commits[i - 1], commits[i])
			expect(line.type).toBe('line')
			expect(line.points).toHaveLength(2)
		}
		// The branch's name sits before its lane, on its line.
		const main = labelled(result, 'main')
		expect(main.x + main.w).toBeLessThan(commits[0].x)
		expect(centreOf(main).y).toBeCloseTo(centreOf(commits[0]).y, 0)
		// Made-up ids aren't shown.
		expect(shapesOf(result).filter((el) => el.type === 'text')).toHaveLength(0)
		expect(result.warnings).toEqual([])
		expectTidy(result)
	})

	test('the docs’ commit types and tags: ids under their commits, tags above, each type its own shape', () => {
		const result = convert(`gitGraph
       commit
       commit id: "Normal" tag: "v1.0.0"
       commit
       commit id: "Reverse" type: REVERSE tag: "RC_1"
       commit
       commit id: "Highlight" type: HIGHLIGHT tag: "8.8.4"
       commit`)
		const normal = commitNamed(result, 'Normal')
		const reverse = commitNamed(result, 'Reverse')
		const highlight = commitNamed(result, 'Highlight')
		expect(normal.type).toBe('ellipse')
		expect(normal.text).toBeUndefined()
		expect(reverse.type).toBe('ellipse')
		expect(reverse.text).toBe('✕')
		expect(highlight.type).toBe('rectangle')
		const id = labelled(result, 'Normal')
		expect(id.type).toBe('text')
		expect(id.y).toBeGreaterThan(normal.y + normal.h)
		const tag = labelled(result, 'v1.0.0')
		expect(tag.type).toBe('rectangle')
		expect(tag.y + tag.h).toBeLessThan(normal.y)
		expect(centreOf(tag).x).toBeCloseTo(centreOf(normal).x, 0)
		labelled(result, 'RC\\_1')
		labelled(result, '8.8.4')
		expect(commitsOf(result)).toHaveLength(7)
		expectTidy(result)
	})

	test('the docs’ merge example: a lane per branch, a branch’s start and its merge bent once, the merge a ring', () => {
		const result = convert(mergeExample)
		const [main, develop] = [labelled(result, 'main'), labelled(result, 'develop')]
		expect(develop.y).toBeGreaterThan(main.y + main.h)
		const commits = commitsOf(result)
		expect(commits).toHaveLength(10)
		const onMain = commits.filter((commit) => Math.abs(centreOf(commit).y - centreOf(main).y) < 1)
		const onDevelop = commits.filter((commit) => Math.abs(centreOf(commit).y - centreOf(develop).y) < 1)
		expect(onMain).toHaveLength(7)
		expect(onDevelop).toHaveLength(3)
		// The commits run in the order written: develop's three come between main's second and third.
		expect(onDevelop[0].x).toBeGreaterThan(onMain[1].x)
		expect(onDevelop[2].x).toBeLessThan(onMain[2].x)

		// The branch's first commit: straight down from where it branched, then along its lane.
		const [start] = linksBetween(result, onMain[1], onDevelop[0])
		expect(start.points).toHaveLength(3)
		const bend = pointsOf(start)[1]
		expect(bend.x).toBeCloseTo(centreOf(onMain[1]).x, 0)
		expect(bend.y).toBeCloseTo(centreOf(onDevelop[0]).y, 0)
		expect(start.stroke).toBe(develop.fill)

		// The merge: along develop's lane, then straight up into the merge commit, in develop's colour.
		const merge = onMain[4]
		expect(merge.fill).toBe('#ffffff')
		expect(merge.strokeWidth).toBe(4)
		const [merged] = linksBetween(result, onDevelop[2], merge)
		const corner = pointsOf(merged)[1]
		expect(corner.x).toBeCloseTo(centreOf(merge).x, 0)
		expect(corner.y).toBeCloseTo(centreOf(onDevelop[2]).y, 0)
		expect(merged.stroke).toBe(develop.fill)
		expect(linksBetween(result, onMain[3], merge)).toHaveLength(1)

		// Every line is attached at both ends; the lanes' guides are free and dashed.
		const attached = linesOf(result).filter((line) => line.start && line.end)
		expect(attached).toHaveLength(10)
		const guides = linesOf(result).filter((line) => !line.start && !line.end)
		expect(guides.length).toBeGreaterThan(0)
		for (const guide of guides) expect(guide.strokeStyle).toBe('dashed')
		expectTidy(result)
	})

	test('the docs’ merge decorations: a merge’s own id, tag and type', () => {
		const result = convert(`gitGraph
       commit id: "1"
       commit id: "2"
       branch nice_feature
       checkout nice_feature
       commit id: "3"
       checkout main
       commit id: "4"
       checkout nice_feature
       branch very_nice_feature
       checkout very_nice_feature
       commit id: "5"
       checkout main
       commit id: "6"
       checkout nice_feature
       commit id: "7"
       checkout main
       merge nice_feature id: "customID" tag: "customTag" type: REVERSE
       checkout very_nice_feature
       commit id: "8"
       checkout main
       commit id: "9"`)
		const merge = commitNamed(result, 'customID')
		expect(merge.text).toBe('✕')
		labelled(result, 'customTag')
		expect(linksBetween(result, commitNamed(result, '7'), merge)).toHaveLength(1)
		expect(linksBetween(result, commitNamed(result, '6'), merge)).toHaveLength(1)
		// very_nice_feature branched from 3, on nice_feature's lane.
		expect(linksBetween(result, commitNamed(result, '3'), commitNamed(result, '5'))).toHaveLength(1)
		const lanes = ['main', 'nice\\_feature', 'very\\_nice\\_feature'].map((name) => labelled(result, name))
		expect(lanes[1].y).toBeGreaterThan(lanes[0].y)
		expect(lanes[2].y).toBeGreaterThan(lanes[1].y)
		expectTidy(result)
	})

	test('the docs’ cherry-pick example: a commit on the current branch, joined to the one it copies', () => {
		const result = convert(`gitGraph
        commit id: "ZERO"
        branch develop
        branch release
        commit id:"A"
        checkout main
        commit id:"ONE"
        checkout develop
        commit id:"B"
        checkout main
        merge develop id:"MERGE"
        commit id:"TWO"
        checkout release
        cherry-pick id:"MERGE" parent:"B"
        commit id:"THREE"
        checkout develop
        commit id:"C"`)
		const tag = labelled(result, 'cherry-pick:MERGE\\|parent:B')
		const pick = commitsOf(result).find((commit) => Math.abs(centreOf(commit).x - centreOf(tag).x) < 1)!
		expect(linksBetween(result, commitNamed(result, 'MERGE'), pick)).toHaveLength(1)
		expect(linksBetween(result, commitNamed(result, 'A'), pick)).toHaveLength(1)
		expect(linksBetween(result, pick, commitNamed(result, 'THREE'))).toHaveLength(1)
		// Branches made with no commit of their own yet still have their lanes.
		expect(labelled(result, 'release').y).toBeGreaterThan(labelled(result, 'develop').y)
		expect(result.warnings).toEqual(['Cherry-picked commits are drawn as plain commits; their tag names the commit they copy.'])
		expectTidy(result)
	})

	test('a line that would run through a commit bends the other way', () => {
		const result = convert('gitGraph\n  commit id: "A"\n  branch dev\n  commit id: "B"\n  commit id: "C"\n  checkout main\n  cherry-pick id: "B"')
		const pick = commitsOf(result)[commitsOf(result).length - 1]
		const [line] = linksBetween(result, commitNamed(result, 'B'), pick)
		const corner = pointsOf(line)[1]
		// Along dev's lane it would pass through C: so up first, at B, then along main's lane.
		expect(corner.x).toBeCloseTo(centreOf(commitNamed(result, 'B')).x, 0)
		expect(corner.y).toBeCloseTo(centreOf(pick).y, 0)
	})

	test('the docs’ main branch name from the settings, and its metro-map example', () => {
		const result = convert(`---
config:
  logLevel: 'debug'
  theme: 'base'
  gitGraph:
    showBranches: true
    showCommitLabel: true
    mainBranchName: 'MetroLine1'
---
      gitGraph
        commit id:"NewYork"
        commit id:"Dallas"
        branch MetroLine2
        commit id:"LosAngeles"
        commit id:"Chicago"
        commit id:"Houston"
        branch MetroLine3
        commit id:"Phoenix"
        commit type: HIGHLIGHT id:"Denver"
        commit id:"Boston"
        checkout MetroLine1
        commit id:"Atlanta"
        merge MetroLine3
        commit id:"Miami"
        commit id:"Washington"
        merge MetroLine2 tag:"MY JUNCTION"
        commit id:"Boston"
        commit id:"Detroit"
        commit type:REVERSE id:"SanFrancisco"`)
		for (const name of ['MetroLine1', 'MetroLine2', 'MetroLine3']) labelled(result, name)
		expect(commitNamed(result, 'Denver').type).toBe('rectangle')
		labelled(result, 'MY JUNCTION')
		// "Boston" is used twice: drawn once, at its last commit.
		expect(shapesOf(result).filter((el) => el.text === 'Boston')).toHaveLength(1)
		expect(result.warnings).toEqual(['A commit id used twice was drawn once, at its last commit, as Mermaid draws it.'])
		expectTidy(result)
	})

	test('the docs’ branch orders: by order:, branches without one after order 0 in the order made', () => {
		const ordered = convert('gitGraph\n      commit\n      branch test1 order: 3\n      branch test2 order: 2\n      branch test3 order: 1')
		const ys = (result: MermaidResult, names: string[]) => names.map((name) => labelled(result, name).y)
		const first = ys(ordered, ['main', 'test3', 'test2', 'test1'])
		expect(first).toEqual([...first].sort((a, b) => a - b))
		const mixed = convert(`---
config:
  gitGraph:
    mainBranchOrder: 2
---
      gitGraph
      commit
      branch test1 order: 3
      branch test2
      branch test3
      branch test4 order: 1`)
		const second = ys(mixed, ['test2', 'test3', 'test4', 'main', 'test1'])
		expect(second).toEqual([...second].sort((a, b) => a - b))
	})

	test('gitGraph TB: commits run down, branches side by side, names above', () => {
		const result = convert(mergeExample.replace('gitGraph', 'gitGraph TB:'))
		const [main, develop] = [labelled(result, 'main'), labelled(result, 'develop')]
		expect(develop.x).toBeGreaterThan(main.x + main.w)
		const onMain = commitsOf(result).filter((commit) => Math.abs(centreOf(commit).x - centreOf(main).x) < 1)
		expect(onMain).toHaveLength(7)
		for (let i = 1; i < onMain.length; i++) expect(onMain[i].y).toBeGreaterThan(onMain[i - 1].y)
		expect(main.y + main.h).toBeLessThan(onMain[0].y)
		expectTidy(result)
	})

	test('gitGraph BT: commits run up, names below', () => {
		const result = convert(mergeExample.replace('gitGraph', 'gitGraph BT:'))
		const main = labelled(result, 'main')
		const onMain = commitsOf(result).filter((commit) => Math.abs(centreOf(commit).x - centreOf(main).x) < 1)
		for (let i = 1; i < onMain.length; i++) expect(onMain[i].y).toBeLessThan(onMain[i - 1].y)
		expect(main.y).toBeGreaterThan(onMain[0].y + onMain[0].h)
		expect(Math.min(...result.elements.map((el) => el.y))).toBe(0)
		expectTidy(result)
	})

	test('showCommitLabel and showBranches set to false leave out ids, and names and guides', () => {
		const result = convert('---\nconfig:\n  gitGraph:\n    showCommitLabel: false\n    showBranches: false\n---\ngitGraph\n  commit id: "A" tag: "v1"\n  commit id: "B"')
		expect(shapesOf(result).map((el) => el.text ?? '')).toEqual(['', 'v1', ''])
		expect(linesOf(result)).toHaveLength(1)
	})

	test('a title, written in the code or in the front matter, sits above the graph', () => {
		const result = convert('---\ntitle: Example Git diagram\n---\ngitGraph\n   commit\n   commit')
		const title = labelled(result, 'Example Git diagram')
		expect(title.type).toBe('text')
		for (const commit of commitsOf(result)) expect(commit.y).toBeGreaterThan(title.y + title.h)
		labelled(convert('gitGraph\n  title In the code\n  commit'), 'In the code')
	})

	test('lines that can’t be read are skipped with a warning', () => {
		const result = convert('gitGraph\n  commit\n  commit type: SIDEWAYS\n  branch\n  commit flavour: "x"\n  rebase main\n  accTitle: Quiet')
		expect(result.warnings).toEqual([
			'A line that couldn’t be read was skipped: "commit type: SIDEWAYS".',
			'A line that couldn’t be read was skipped: "branch".',
			'A line that couldn’t be read was skipped: "commit flavour: "x"".',
			'A line that couldn’t be read was skipped: "rebase main".'
		])
		expect(commitsOf(result)).toHaveLength(1)
	})

	test('what Mermaid refuses is an error that says why', () => {
		expect(() => convert('gitGraph\n  commit\n  checkout develop')).toThrow('There’s no branch “develop” to check out: make it first with “branch develop”.')
		expect(() => convert('gitGraph\n  commit\n  merge main')).toThrow('“main” can’t be merged into itself')
		expect(() => convert('gitGraph\n  commit\n  branch dev\n  merge main')).toThrow('“dev” ends at a commit of “main”, so the branch would be merged into itself')
		expect(() => convert('gitGraph\n  commit\n  branch main')).toThrow('The branch “main” already exists')
		expect(() => convert('gitGraph\n  commit\n  merge nowhere')).toThrow('There’s no branch “nowhere” to merge')
		expect(() => convert('gitGraph\n  commit\n  branch a\n  branch b\n  merge a')).toThrow('both end at the same commit')
		expect(() => convert('gitGraph\n  branch a\n  commit\n  checkout main\n  merge a')).toThrow('Nothing can be merged into “main” yet')
		expect(() => convert('gitGraph\n  branch a\n  checkout main\n  commit\n  merge a')).toThrow('“a” can’t be merged: it has no commits yet.')
		expect(() => convert('gitGraph\n  commit\n  cherry-pick id: "X"')).toThrow('There’s no commit “X” to cherry-pick')
		expect(() => convert('gitGraph\n  commit id: "A"\n  cherry-pick id: "A"')).toThrow('“A” is already on “main”')
		expect(() => convert('gitGraph\n  commit\n  branch a\n  commit id: "B"\n  checkout main\n  merge a id: "M"\n  branch c\n  commit\n  cherry-pick id: "M"')).toThrow('“M” is a merge')
		expect(() => convert('gitGraph')).toThrow('This git graph has no commits to draw.')
	})

	test('a graph whose branches have no commits still draws its lanes', () => {
		const result = convert('gitGraph\n  branch develop')
		labelled(result, 'main')
		labelled(result, 'develop')
		expect(commitsOf(result)).toHaveLength(0)
	})

	test('the graph is placed at the given point', () => {
		const result = convert(mergeExample, { x: 30, y: 40 })
		expect(Math.min(...result.elements.map((el) => el.x))).toBe(30)
		expect(Math.min(...result.elements.map((el) => el.y))).toBe(40)
	})
})
