import { describe, expect, test } from 'bun:test'
import { copies, movingIds } from './edit'
import {
	addIdea,
	attach,
	borderlessIdeas,
	branchLayers,
	drawnLineWidth,
	branchColors,
	branchPath,
	detach,
	estimateText,
	followColours,
	ideaBefore,
	indent,
	moveAmongSiblings,
	neighbourOf,
	outdent,
	folds,
	hiddenIdeas,
	outwardPoints,
	setCollapsed,
	ideaSize,
	ideaToward,
	layoutMindMaps,
	mindBranches,
	mindTrees,
	nearestParent,
	newRoot,
	plainText,
	removeKeepingIdeas,
	reorder,
	colourMap,
	lookOf,
	mindOf,
	setLook,
	settleMindMaps,
	singleColour,
	startMap,
	type MindLink
} from './mindmap'
import type { BoxElement, DrawingElement } from './model'

const measure = estimateText

/** An idea: a box with a link. */
const idea = (id: string, mind: MindLink, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x: 0, y: 0, w: 80, h: 30, text: id, mind, ...over })

/** A map: a root, three first ideas, and two ideas under the first. */
function map(look: MindLink = {}): DrawingElement[] {
	return [
		idea('root', look, { x: 500, y: 300, w: 120, h: 40 }),
		idea('a', { parent: 'root', order: 0 }),
		idea('b', { parent: 'root', order: 1 }),
		idea('c', { parent: 'root', order: 2 }),
		idea('a1', { parent: 'a', order: 0 }),
		idea('a2', { parent: 'a', order: 1 })
	]
}

/** The elements by id (as shapes: ideas are). */
const byId = (els: readonly DrawingElement[]) => new Map(els.map((el) => [el.id, el as BoxElement]))
const overlap = (p: DrawingElement, q: DrawingElement) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h

describe('mind map trees', () => {
	test('ideas branch from their parents, in order', () => {
		const [tree] = mindTrees(map())
		expect(tree.root.id).toBe('root')
		expect(tree.children.get('root')!.map((k) => k.id)).toEqual(['a', 'b', 'c'])
		expect(tree.depth.get('a2')).toBe(2)
	})

	test('a parent that is not an idea, or a loop, makes a root', () => {
		const els = [idea('x', { parent: 'gone' }), idea('p', { parent: 'q' }), idea('q', { parent: 'p' }), { id: 'plain', type: 'rectangle', x: 0, y: 0, w: 1, h: 1 } as BoxElement, idea('r', { parent: 'plain' })]
		const roots = mindTrees(els).map((t) => t.root.id)
		// (Of the loop, the one earliest in the drawing.)
		expect(roots.sort()).toEqual(['p', 'r', 'x'])
	})

	test('only shapes that hold text can be ideas', () => {
		const line = { id: 'l', type: 'line', x: 0, y: 0, w: 1, h: 1, points: [], mind: {} } as unknown as DrawingElement
		expect(mindTrees([line])).toEqual([])
	})
})

describe('layouts', () => {
	test('map: first ideas either side of the root, their ideas further out, nothing overlapping', () => {
		const out = byId(layoutMindMaps(map()))
		const root = out.get('root')!
		// a and c to the right (a first; b balances on the left), b on the left.
		expect(out.get('a')!.x).toBeGreaterThan(root.x + root.w)
		expect(out.get('b')!.x + out.get('b')!.w).toBeLessThan(root.x)
		expect(out.get('a1')!.x).toBeGreaterThan(out.get('a')!.x + out.get('a')!.w)
		const all = [...out.values()]
		for (const p of all) for (const q of all) if (p !== q) expect(overlap(p, q)).toBe(false)
		// The root stays where it is.
		expect(root.x).toBe(500)
	})

	test('an idea keeps the side it was given', () => {
		const els = map().map((el) => (el.id === 'a' ? { ...el, mind: { parent: 'root', order: 0, side: 'left' as const } } : el))
		const out = byId(layoutMindMaps(els))
		expect(out.get('a')!.x).toBeLessThan(500)
		expect(out.get('a1')!.x).toBeLessThan(out.get('a')!.x)
	})

	test('right and left: every idea on one side', () => {
		for (const [layout, side] of [['right', 1], ['left', -1]] as const) {
			const out = byId(layoutMindMaps(map({ layout })))
			for (const id of ['a', 'b', 'c']) expect(Math.sign(out.get(id)!.x - 500)).toBe(side)
		}
	})

	test('ideas are centred on their parent, in order down the page', () => {
		const out = byId(layoutMindMaps(map({ layout: 'right' })))
		const mid = (id: string) => out.get(id)!.y + out.get(id)!.h / 2
		expect(mid('a')).toBeLessThan(mid('b'))
		expect(mid('b')).toBeLessThan(mid('c'))
		expect((mid('a1') + mid('a2')) / 2).toBeCloseTo(mid('a'), 5)
	})

	test('down: a tree below the root, centred under each idea', () => {
		const out = byId(layoutMindMaps(map({ layout: 'down' })))
		const root = out.get('root')!
		for (const id of ['a', 'b', 'c']) expect(out.get(id)!.y).toBeGreaterThan(root.y + root.h)
		expect(out.get('a1')!.y).toBeGreaterThan(out.get('a')!.y + out.get('a')!.h)
		const cx = (id: string) => out.get(id)!.x + out.get(id)!.w / 2
		expect((cx('a1') + cx('a2')) / 2).toBeCloseTo(cx('a'), 5)
		expect(cx('a')).toBeLessThan(cx('b'))
	})

	test('radial: rings around the root, clear of it and of each other', () => {
		const out = layoutMindMaps(map({ layout: 'radial' }))
		for (const p of out) for (const q of out) if (p !== q) expect(overlap(p, q)).toBe(false)
		// Slices clockwise from the top, as wide as their share of the last ideas: a holds two of four, so
		// its half circle's middle is on the right; b's quarter is bottom-left.
		const a = byId(out).get('a')!
		const b = byId(out).get('b')!
		expect(a.x).toBeGreaterThan(620)
		expect(b.x + b.w).toBeLessThan(500)
		expect(b.y).toBeGreaterThan(340)
	})

	test('free: ideas stay where they are', () => {
		const els = map({ layout: 'free' })
		expect(layoutMindMaps(els)).toBe(els)
	})

	test('ideas being dragged, and theirs, stay put', () => {
		const els = map()
		const out = byId(layoutMindMaps(els, new Set(['a'])))
		expect(out.get('a')!.x).toBe(0)
		expect(out.get('a1')!.x).toBe(0)
		expect(out.get('b')!.x).not.toBe(0)
	})

	test('nothing to place: the same array', () => {
		const settled = layoutMindMaps(map())
		expect(layoutMindMaps(settled)).toBe(settled)
	})
})

describe('sizes', () => {
	test('ideas are as big as their text, longer text wrapping', () => {
		const short = ideaSize('Hi', 16, 'box', false, measure)
		const long = ideaSize('A much longer idea that goes on and on past the width an idea can have', 16, 'box', false, measure)
		expect(short.w).toBeLessThan(long.w)
		expect(long.w).toBeLessThanOrEqual(220 + 28)
		expect(long.h).toBeGreaterThan(short.h)
	})

	test('circles are round, roots never small, ideas on the line hug their text', () => {
		const circle = ideaSize('Idea', 16, 'circle', false, measure)
		expect(circle.w).toBe(circle.h)
		expect(ideaSize('', 22, 'box', true, measure).w).toBeGreaterThanOrEqual(96)
		expect(ideaSize('Idea', 16, 'line', false, measure).w).toBeLessThan(ideaSize('Idea', 16, 'box', false, measure).w)
	})

	test('Markdown is measured as it reads', () => {
		expect(plainText('**Bold** [[Note|alias]] and [link](http://x) `code`')).toBe('Bold alias and link code')
		expect(plainText('<o-1>1</o-1>\n\n<!-- oxidian-format\no-1: fill red\n-->')).toBe('1')
	})

	test('settling sizes every idea to its text, then lays the map out', () => {
		const out = byId(settleMindMaps(map(), measure))
		expect(out.get('a')!.w).toBe(ideaSize('a', 16, 'box', false, measure).w)
	})
})

describe('branches', () => {
	test('one per idea, from its parent\'s edge to its own', () => {
		const els = settleMindMaps(map(), measure)
		const branches = mindBranches(els)
		expect(branches.map((b) => b.id).sort()).toEqual(['a', 'a1', 'a2', 'b', 'c'])
		const root = byId(els).get('root')!
		const a = byId(els).get('a')!
		const toA = branches.find((b) => b.id === 'a')!
		// Its ends stop just outside the outlines, the round cap touching them (a faint line over a faint
		// outline would add up there): half the outline and half the branch out from each edge.
		const points = [...toA.d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }))
		const start = points[0]
		const end = points[points.length - 1]
		const clear = (el: BoxElement) => (el.strokeWidth ?? 2) / 2 + toA.width / 2
		expect(start.x).toBeCloseTo(root.x + root.w + clear(root), 1)
		expect(start.y).toBeCloseTo(root.y + root.h / 2, 1)
		expect(end.x).toBeCloseTo(a.x - clear(a), 1)
		expect(end.y).toBeCloseTo(a.y + a.h / 2, 1)
		// Thicker near the root.
		expect(toA.width).toBeGreaterThan(branches.find((b) => b.id === 'a1')!.width)
	})

	test('faint branches are grouped by colour, so each colour fades as one (overlaps stay even)', () => {
		const layers = branchLayers([
			{ id: 'a', d: '', filled: false, width: 2, color: 'blue/40' },
			{ id: 'b', d: '', filled: false, width: 2, color: 'blue/40' },
			{ id: 'c', d: '', filled: false, width: 2, color: 'red' },
			{ id: 'd', d: '', filled: false, width: 2, color: undefined }
		])
		expect(layers.map((l) => [l.color, l.opacity, l.branches.map((b) => b.id)])).toEqual([
			['blue', 0.4, ['a', 'b']],
			['red', 1, ['c']],
			[undefined, 1, ['d']]
		])
	})

	test('each style draws its own way; tapered is a shape to fill', () => {
		const a = { x: 0, y: 0 }
		const b = { x: 100, y: 50 }
		expect(branchPath(a, b, 'h', 'straight')).toBe('M0,0 L100,50')
		expect(branchPath(a, b, 'h', 'elbow')).toBe('M0,0 L50,0 L50,50 L100,50')
		expect(branchPath(a, b, 'h', 'curved')).toBe('M0,0 C50,0 50,50 100,50')
		expect(branchPath(a, b, 'h', 'rounded')).toContain('Q50,0 50,12')
		// Downward branches run along y.
		expect(branchPath(a, b, 'v', 'elbow')).toBe('M0,0 L0,25 L100,25 L100,50')
		const tapered = mindBranches(setLook(map(), 'root', { branch: 'tapered' }, measure))
		expect(tapered.every((x) => x.filled && x.d.endsWith('Z'))).toBe(true)
	})

	test('ideas on the line: the branch ends under the idea, and a line runs along it', () => {
		const els = setLook(map(), 'root', { nodes: 'line' }, measure)
		const a = byId(els).get('a')!
		const toA = mindBranches(els).find((b) => b.id === 'a')!
		// (Paths are written to hundredths.)
		const r = (v: number) => Math.round(v * 100) / 100
		expect(toA.d.endsWith(`${r(a.x)},${r(a.y + a.h)}`)).toBe(true)
		expect(toA.under).toBe(`M${r(a.x)},${r(a.y + a.h)} L${r(a.x + a.w)},${r(a.y + a.h)}`)
	})
})

describe('editing a map', () => {
	test('a new map: an empty root with the default look', () => {
		const root = newRoot('r', { x: 0, y: 0 }, measure)
		// The whole look is written, so a later change to the defaults doesn't change maps already made.
		expect(root.mind).toEqual({ layout: 'map', branch: 'rounded', nodes: 'text', colors: 'single', spacing: 'normal', center: 'capsule' })
		// One colour: the faint text colour, not stark white.
		expect(root.stroke).toBe(singleColour)
		expect(root.radius).toBe(999)
		expect(root.x + root.w / 2).toBeCloseTo(0, 1)
		expect(mindTrees([root])[0].look.layout).toBe('map')
	})

	test('a new idea goes last, in the next branch colour, on the emptier side', () => {
		const out = addIdea(map(), 'root', 'd', measure)!
		const d = byId(out).get('d')!
		expect(d.mind).toMatchObject({ parent: 'root', order: 3 })
		expect(d.stroke).toBe(branchColors[0])
		// a (3 with its ideas) and c on the right, b on the left: d goes left.
		expect(d.mind!.side).toBe('left')
		// The others' sides are pinned, so nothing jumps.
		expect(byId(out).get('a')!.mind!.side).toBe('right')
	})

	test('an idea added after another goes right after it, in its parent\'s colour', () => {
		const els = map().map((el) => (el.id === 'a' ? { ...el, stroke: 'green' } : el))
		const out = addIdea(els, 'a', 'mid', measure, { after: 'a1' })!
		expect(mindTrees(out)[0].children.get('a')!.map((k) => k.id)).toEqual(['a1', 'mid', 'a2'])
		expect(byId(out).get('mid')!.stroke).toBe('green')
	})

	test('starting a map from a shape makes it a root', () => {
		const shape = { id: 's', type: 'ellipse', x: 0, y: 0, w: 50, h: 50, text: 'Topic' } as BoxElement
		const out = startMap([shape], 's', measure)!
		expect(mindTrees(out)[0].root.id).toBe('s')
		expect(startMap(out, 's', measure)).toBeNull()
	})

	test('changing the look restyles every idea; rainbow colours each first branch', () => {
		const out = byId(setLook(map(), 'a1', { nodes: 'circle', colors: 'rainbow' }, measure))
		expect(out.get('a')!.type).toBe('ellipse')
		expect(out.get('root')!.mind).toMatchObject({ nodes: 'circle', colors: 'rainbow' })
		expect(out.get('a1')!.stroke).toBe(out.get('a')!.stroke)
		expect(out.get('b')!.stroke).not.toBe(out.get('a')!.stroke)
		const single = byId(setLook(map(), 'root', { colors: 'single' }, measure))
		// One colour: the root's own, or blue where it has the text colour (stark white lines otherwise).
		expect(single.get('b')!.stroke).toBe(singleColour)
		expect(single.get('root')!.stroke).toBe(singleColour)
		const purple = map().map((el) => (el.id === 'root' ? { ...el, stroke: 'purple' } : el))
		expect(byId(setLook(purple, 'root', { colors: 'single' }, measure)).get('a1')!.stroke).toBe('purple')
	})

	test('attaching: under the idea it was dropped on, never under its own ideas', () => {
		const moved = byId(attach(map(), ['b'], 'a1', measure))
		expect(moved.get('b')!.mind!.parent).toBe('a1')
		// (a can't go under a1, which branches from it.)
		expect(attach(map(), ['a'], 'a1', measure)).toEqual(map())
	})

	test('a shape dropped on an idea joins with the map\'s look; a root brings its map', () => {
		const shape = { id: 's', type: 'diamond', x: 0, y: 0, w: 50, h: 50, text: 'New' } as BoxElement
		const other = [idea('r2', { layout: 'down' }), idea('r2a', { parent: 'r2' })]
		const out = byId(attach([...map(), shape, ...other], ['s', 'r2'], 'b', measure))
		expect(out.get('s')!.type).toBe('rectangle')
		expect(out.get('s')!.mind!.parent).toBe('b')
		expect(out.get('r2')!.mind).toEqual({ parent: 'b', order: 1 })
		expect(out.get('r2a')!.mind!.parent).toBe('r2')
	})

	test('detaching makes a map of its own, with the same look', () => {
		const out = byId(detach(map({ branch: 'elbow' }), 'a', measure))
		expect(out.get('a')!.mind).toMatchObject({ branch: 'elbow', layout: 'map' })
		expect(out.get('a')!.mind!.parent).toBeUndefined()
		expect(mindTrees([...out.values()]).length).toBe(2)
	})

	test('removing an idea but keeping its ideas: they move up in its place', () => {
		const out = removeKeepingIdeas(map(), 'a', measure)
		expect(mindTrees(out)[0].children.get('root')!.map((k) => k.id)).toEqual(['a1', 'a2', 'b', 'c'])
	})

	test('dropped among its siblings, an idea takes its place by where it was dropped', () => {
		const laid = layoutMindMaps(map({ layout: 'right' }))
		const c = byId(laid).get('a')!
		// Dropped above everything: first; below everything: last.
		const top = reorder(laid, 'c', { x: c.x, y: -1000 }, measure)
		expect(mindTrees(top)[0].children.get('root')!.map((k) => k.id)).toEqual(['c', 'a', 'b'])
		const bottom = reorder(laid, 'a', { x: c.x, y: 5000 }, measure)
		expect(mindTrees(bottom)[0].children.get('root')!.map((k) => k.id)).toEqual(['b', 'c', 'a'])
	})

	test('dropped across the root, a first idea changes side', () => {
		const laid = layoutMindMaps(map())
		const out = byId(reorder(laid, 'a', { x: 0, y: 300 }, measure))
		expect(out.get('a')!.mind!.side).toBe('left')
		expect(out.get('a')!.x).toBeLessThan(500)
	})

	test('recolouring an idea recolours its branch, but not ideas already in another colour', () => {
		const before = map().map((el) => (el.id === 'a2' ? { ...el, stroke: 'red' } : el.id === 'a' ? { ...el, fill: 'default' } : el))
		const after = before.map((el) => (el.id === 'a' ? { ...el, stroke: 'blue' } : el))
		const out = byId(followColours(before, after, new Set(['a'])))
		expect(out.get('a')!.fill).toBe('blue')
		expect(out.get('a1')!.stroke).toBe('blue')
		expect(out.get('a2')!.stroke).toBe('red')
		expect(out.get('b')!.stroke).toBeUndefined()
	})

	test('the arrow keys move to the nearest idea that way', () => {
		const laid = layoutMindMaps(map({ layout: 'right' }))
		expect(ideaToward(laid, 'root', 'right')).toBe('b')
		expect(ideaToward(laid, 'b', 'up')).toBe('a')
		expect(ideaToward(laid, 'a', 'left')).toBe('root')
		expect(ideaToward(laid, 'root', 'left')).toBeNull()
	})
})

describe('moving and copying ideas', () => {
	test('an idea moves with what branches from it', () => {
		expect([...movingIds(map(), new Set(['a']))].sort()).toEqual(['a', 'a1', 'a2'])
	})

	test('copies branch from the copies of their parents, or a duplicate from the same parent', () => {
		const els = map()
		const made = copies(els.filter((el) => ['a', 'a1'].includes(el.id)))
		const a = made.find((el) => el.text === 'a') as BoxElement
		const a1 = made.find((el) => el.text === 'a1') as BoxElement
		expect(a1.mind!.parent).toBe(a.id)
		expect(a.mind!.parent).toBe('root')
	})
})

/** A random map (seeded, so a failure repeats): up to `count` ideas of random text, each under an earlier one. */
function randomMap(seed: number, count: number, look: MindLink): DrawingElement[] {
	let state = seed
	const random = () => {
		state = (state * 1103515245 + 12345) % 2147483648
		return state / 2147483648
	}
	const words = ['Idea', 'A longer idea', 'Plans for the year ahead', 'X', 'Something to think about later', 'Ok']
	const els: DrawingElement[] = [idea('n0', look, { x: 400, y: 400, text: 'Root' })]
	for (let i = 1; i < count; i++) {
		const parent = `n${Math.floor(random() * i)}`
		els.push(idea(`n${i}`, { parent, order: i }, { text: words[Math.floor(random() * words.length)] }))
	}
	return els
}

describe('layouts hold for any map', () => {
	const layouts = ['map', 'right', 'left', 'down', 'radial'] as const
	const looks = ['box', 'line', 'circle'] as const

	test('no two ideas overlap, in any layout or look', () => {
		for (const layout of layouts) {
			for (const nodes of looks) {
				for (let seed = 1; seed <= 25; seed++) {
					const out = settleMindMaps(randomMap(seed, 4 + (seed % 14), { layout, nodes }), measure)
					for (const p of out) for (const q of out) if (p !== q && overlap(p, q)) throw new Error(`${layout}/${nodes} seed ${seed}: ${p.id} overlaps ${q.id}`)
				}
			}
		}
	})

	test('no overlap with any spacing or centre either (the new maps’ roomier defaults included)', () => {
		for (const layout of layouts) {
			for (const spacing of ['compact', 'normal', 'roomy'] as const) {
				for (const center of ['capsule', 'pill', 'box', 'circle', 'text'] as const) {
					for (let seed = 1; seed <= 6; seed++) {
						const out = settleMindMaps(randomMap(seed, 4 + (seed % 14), { layout, nodes: 'line', spacing, center }), measure)
						for (const p of out) for (const q of out) if (p !== q && overlap(p, q)) throw new Error(`${layout}/${spacing}/${center} seed ${seed}: ${p.id} overlaps ${q.id}`)
						expect(settleMindMaps(out, measure)).toBe(out)
					}
				}
			}
		}
	})

	test('settling again changes nothing (no drift, no loop)', () => {
		for (const layout of layouts) {
			for (let seed = 1; seed <= 20; seed++) {
				const once = settleMindMaps(randomMap(seed, 12, { layout, nodes: 'pill' }), measure)
				expect(settleMindMaps(once, measure)).toBe(once)
			}
		}
	})

	test('an idea dropped where it already is leaves every idea where it is, in every layout', () => {
		for (const layout of layouts) {
			for (let seed = 1; seed <= 15; seed++) {
				const laid = settleMindMaps(randomMap(seed, 14, { layout }), measure)
				for (const el of laid) {
					if (el.id === 'n0') continue
					const after = byId(reorder(laid, el.id, { x: el.x + el.w / 2, y: el.y + el.h / 2 }, measure))
					for (const was of laid) {
						const now = after.get(was.id)!
						if (Math.abs(now.x - was.x) > 0.01 || Math.abs(now.y - was.y) > 0.01) throw new Error(`${layout} seed ${seed}: dropping ${el.id} in place moved ${was.id}`)
					}
				}
			}
		}
	})

	test('dropped past a sibling, an idea goes after it, in every layout', () => {
		for (const layout of ['right', 'down', 'radial'] as const) {
			const laid = settleMindMaps(map({ layout }), measure)
			const c = byId(laid).get('c')!
			// a dropped just beyond c (further along than c, as each layout runs).
			const beyond = layout === 'down' ? { x: c.x + c.w + 5, y: c.y } : layout === 'radial' ? { x: c.x + c.w / 2 - 30, y: c.y + c.h / 2 - 40 } : { x: c.x, y: c.y + c.h + 5 }
			const out = reorder(laid, 'a', beyond, measure)
			expect(mindTrees(out)[0].children.get('root')!.map((k) => k.id)).toEqual(['b', 'c', 'a'])
		}
	})
})

describe('adding never moves what is there', () => {
	test('in the map layout, a new first idea leaves the others on their sides', () => {
		// A tall first idea, then two short ones, laid out one side and then switched to both sides.
		const tall = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'
		const els = setLook(
			[idea('root', { layout: 'right' }, { x: 500, y: 300 }), idea('a', { parent: 'root', order: 0 }, { text: tall }), idea('b', { parent: 'root', order: 1 }), idea('c', { parent: 'root', order: 2 })],
			'root',
			{ layout: 'map' },
			measure
		)
		const side = (els_: DrawingElement[], id: string) => Math.sign(byId(els_).get(id)!.x - 500)
		const out = addIdea(els, 'root', 'd', measure)!
		for (const id of ['a', 'b', 'c']) expect(side(out, id)).toBe(side(els, id))
	})

	test('shapes joining a rainbow root each take a colour its branches don\'t have', () => {
		const shapes = ['s1', 's2'].map((id) => ({ id, type: 'rectangle', x: 0, y: 0, w: 10, h: 10, text: id }) as BoxElement)
		const els = [...map().map((el) => (el.id === 'a' ? { ...el, stroke: branchColors[0] } : el)), ...shapes]
		const out = byId(attach(els, ['s1', 's2'], 'root', measure))
		const colours = ['a', 's1', 's2'].map((id) => out.get(id)!.stroke)
		expect(new Set(colours).size).toBe(3)
	})
})

describe('collapsing', () => {
	const collapsedA = () => setCollapsed(map(), new Set(['a']), true, measure)

	test('a collapsed idea hides what branches from it, and its branches', () => {
		const out = collapsedA()
		expect([...hiddenIdeas(out)].sort()).toEqual(['a1', 'a2'])
		expect(mindBranches(out).map((b) => b.id).sort()).toEqual(['a', 'b', 'c'])
		expect(folds(out).get('a')).toEqual({ collapsed: true, under: 2 })
	})

	test('the map closes up around it, and opens again as it was', () => {
		const open = settleMindMaps(map({ layout: 'right' }), measure)
		const closed = byId(setCollapsed(open, new Set(['a']), true, measure))
		const mid = (els: Map<string, BoxElement>, id: string) => els.get(id)!.y + els.get(id)!.h / 2
		// b and c move up into the room a's ideas took.
		expect(mid(closed, 'c') - mid(closed, 'a')).toBeLessThan(mid(byId(open), 'c') - mid(byId(open), 'a'))
		const reopened = setCollapsed([...closed.values()], new Set(['a']), false, measure)
		expect(reopened.map((el) => [el.x, el.y])).toEqual(settleMindMaps(open, measure).map((el) => [el.x, el.y]))
		expect(byId(reopened).get('a')!.mind).not.toHaveProperty('collapsed')
	})

	test('ideas without ideas of their own can\'t be collapsed', () => {
		expect(byId(setCollapsed(map(), new Set(['b']), true, measure)).get('b')!.mind!.collapsed).toBeUndefined()
	})

	test('adding an idea under a collapsed one opens it', () => {
		const out = addIdea(collapsedA(), 'a', 'new', measure)!
		expect(hiddenIdeas(out).size).toBe(0)
	})

	test('hidden ideas still move and copy with their parent', () => {
		expect([...movingIds(collapsedA(), new Set(['a']))].sort()).toEqual(['a', 'a1', 'a2'])
	})

	test('fold and "+" buttons go where an idea\'s branches grow from it', () => {
		const laid = byId(layoutMindMaps(map()))
		const root = laid.get('root')!
		// The root in the map layout: both sides.
		expect(outwardPoints([...laid.values()], 'root', 10).map((p) => p.side)).toEqual(['right', 'left'])
		const [p] = outwardPoints([...laid.values()], 'b', 10)
		expect(p.side).toBe('left')
		expect(p.x).toBe(laid.get('b')!.x - 10)
		const down = byId(layoutMindMaps(map({ layout: 'down' })))
		expect(outwardPoints([...down.values()], 'root', 10)).toEqual([{ side: 'down', x: root.x + root.w / 2, y: root.y + root.h + 10 }])
	})
})

describe('dropping near a map', () => {
	test('an idea dropped near another\'s growing side branches from it, not from behind it', () => {
		const laid = byId(layoutMindMaps(map({ layout: 'right' })))
		const root = laid.get('root')!
		const a = laid.get('a')!
		// Just right of the root's edge: the root.
		expect(nearestParent([...laid.values()], new Set(['c']), { x: root.x + root.w + 20, y: root.y + root.h / 2 + 30 }, 160)?.id).toBe('root')
		// Just right of b, dragging an idea from another branch: b.
		const b = laid.get('b')!
		expect(nearestParent([...laid.values()], new Set(['a1']), { x: b.x + b.w + 15, y: b.y + b.h / 2 }, 160)?.id).toBe('b')
		// …but not dragging one of b's siblings (in their column), which would move it under b by accident.
		expect(nearestParent([...laid.values()], new Set(['c']), { x: b.x + b.w + 15, y: b.y + b.h / 2 }, 160)?.id).not.toBe('b')
		expect(a.x).toBeGreaterThan(root.x)
		// Left of the root, in the right-only layout: nothing grows there.
		expect(nearestParent([...laid.values()], new Set(['c']), { x: root.x - 20, y: root.y }, 160)).toBeNull()
	})

	test('the ideas being dragged, and free maps, aren\'t asked', () => {
		const laid = layoutMindMaps(map({ layout: 'right' }))
		const a = byId(laid).get('a')!
		expect(nearestParent(laid, new Set(['a', 'a1', 'a2']), { x: a.x + a.w + 15, y: a.y + a.h / 2 }, 160)?.id).not.toBe('a')
		const free = map({ layout: 'free' })
		expect(nearestParent(free, new Set(), { x: 630, y: 320 }, 160)).toBeNull()
	})

	test('the case from the field: an idea dragged under its sibling can be dropped back by the root', () => {
		// "Lowkey crazy?" (b) was dropped onto "Here's an idea" (a); dropped near the root again, it goes back.
		const moved = attach(layoutMindMaps(map({ layout: 'right' })), ['b'], 'a', measure)
		const root = byId(moved).get('root')!
		const near = nearestParent(moved, new Set(['b']), { x: root.x + root.w + 40, y: root.y + root.h / 2 + 40 }, 160)
		expect(near?.id).toBe('root')
		const back = reorder(attach(moved, ['b'], near!.id, measure), 'b', { x: root.x + root.w + 40, y: root.y + root.h / 2 + 40 }, measure)
		expect(byId(back).get('b')!.mind!.parent).toBe('root')
	})

	test('a new idea can go just before a sibling', () => {
		const out = addIdea(map(), 'a', 'first', measure, { before: 'a1' })!
		expect(mindTrees(out)[0].children.get('a')!.map((k) => k.id)).toEqual(['first', 'a1', 'a2'])
	})
})

describe('a click is not a move', () => {
	test('every idea grabbed and dropped where it already is keeps its parent and place, in every layout', () => {
		for (const layout of ['map', 'right', 'left', 'down', 'radial'] as const) {
			for (const nodes of ['box', 'line'] as const) {
				for (let seed = 1; seed <= 12; seed++) {
					const laid = settleMindMaps(randomMap(seed, 14, { layout, nodes }), measure)
					for (const el of laid) {
						if (el.id === 'n0') continue
						// Grabbed at its middle, let go a little off it (the wobble of a click).
						const at = { x: el.x + el.w / 2 + 5, y: el.y + el.h / 2 + 3 }
						// As the editor drops it (`dropIdeas`): under the nearest idea when that's a new parent, else
						// among its siblings.
						const near = nearestParent(laid, movingIds(laid, new Set([el.id])), at, 160, el)
						const parent = (el as BoxElement).mind?.parent
						const out = byId(near && near.id !== parent ? reorder(attach(laid, [el.id], near.id, measure), el.id, at, measure) : reorder(laid, el.id, at, measure))
						for (const was of laid) {
							const now = out.get(was.id)!
							const moved = Math.abs(now.x - was.x) > 0.01 || Math.abs(now.y - was.y) > 0.01
							if (moved || now.mind?.parent !== (was as BoxElement).mind?.parent) throw new Error(`${layout}/${nodes} seed ${seed}: dropping ${el.id} in place changed ${was.id} (to ${near?.id ?? 'its siblings'})`)
						}
					}
				}
			}
		}
	})
})

describe('restructuring from the keyboard', () => {
	const kids = (els: DrawingElement[], id: string) => mindTrees(els)[0].children.get(id)!.map((k) => k.id)

	test('Alt+↑/↓: an idea swaps with the sibling before or after it, and stays at the ends', () => {
		const right = map({ layout: 'right' })
		expect(kids(moveAmongSiblings(right, 'b', -1, measure), 'root')).toEqual(['b', 'a', 'c'])
		expect(kids(moveAmongSiblings(right, 'b', 1, measure), 'root')).toEqual(['a', 'c', 'b'])
		expect(moveAmongSiblings(right, 'a', -1, measure)).toBe(right)
		expect(moveAmongSiblings(right, 'root', 1, measure)).toBe(right)
	})

	test('in the map layout, an idea moves among those on its own side, and nothing changes side', () => {
		const laid = settleMindMaps(map(), measure)
		// a and c are on the right, b on the left: c moves before a, b stays where it is.
		const out = moveAmongSiblings(laid, 'c', -1, measure)
		const side = (els: DrawingElement[], id: string) => Math.sign(byId(els).get(id)!.x - 500)
		for (const id of ['a', 'b', 'c']) expect(side(out, id)).toBe(side(laid, id))
		expect(byId(out).get('c')!.y).toBeLessThan(byId(out).get('a')!.y)
	})

	test('Shift+Tab: an idea moves up a level, just after its old parent', () => {
		const out = outdent(map({ layout: 'right' }), 'a1', measure)
		expect(kids(out, 'root')).toEqual(['a', 'a1', 'b', 'c'])
		expect(kids(out, 'a')).toEqual(['a2'])
		// Ideas of the root have nowhere higher to go.
		const els = map()
		expect(outdent(els, 'a', measure)).toBe(els)
	})

	test('Alt+→: an idea moves under the sibling before it (opening it), last among its ideas', () => {
		const collapsedB = map({ layout: 'right' }).map((el) => (el.id === 'b' ? { ...el, mind: { ...(el as BoxElement).mind!, collapsed: true } } : el))
		const out = indent(collapsedB, 'c', measure)
		expect(kids(out, 'b')).toEqual(['c'])
		expect(byId(out).get('b')!.mind!.collapsed).toBeUndefined()
		// The first of its siblings has none before it.
		const els = map({ layout: 'right' })
		expect(indent(els, 'a', measure)).toBe(els)
	})

	test('after a delete, the next idea: after it, else before it, else its parent', () => {
		const els = map({ layout: 'right' })
		expect(neighbourOf(els, 'a')).toBe('b')
		expect(neighbourOf(els, 'c')).toBe('b')
		expect(neighbourOf(els.filter((el) => el.id !== 'a2'), 'a1')).toBe('a')
		expect(ideaBefore(els, 'b')).toBe('a')
		expect(ideaBefore(els, 'a1')).toBe('a')
	})
})

describe('restructuring in the map layout keeps sides', () => {
	test('an idea moved up a level goes on its old parent\'s side of the root, and nothing else moves across', () => {
		const laid = settleMindMaps(map(), measure)
		const side = (els: DrawingElement[], id: string) => Math.sign(byId(els).get(id)!.x - 500)
		// b is on the left, a and c on the right; a1 (under a) moves up: to the right, after a.
		const out = outdent(laid, 'a1', measure)
		expect(side(out, 'a1')).toBe(side(laid, 'a'))
		for (const id of ['a', 'b', 'c']) expect(side(out, id)).toBe(side(laid, id))
		expect(mindTrees(out)[0].children.get('root')!.map((k) => k.id).indexOf('a1')).toBe(1)
	})

	test('neighbours are on the same side of the root', () => {
		const laid = settleMindMaps(map(), measure)
		const side = (id: string) => Math.sign(byId(laid).get(id)!.x - 500)
		// a (with two ideas) on the right; b and c, balancing it, on the left.
		expect([side('a'), side('b'), side('c')]).toEqual([1, -1, -1])
		expect(neighbourOf(laid, 'b')).toBe('c')
		expect(ideaBefore(laid, 'c')).toBe('b')
		// a is alone on its side: its parent.
		expect(neighbourOf(laid, 'a')).toBe('root')
	})
})

describe('colours with opacity', () => {
	test('a branch recoloured at an opacity: its ideas in the old colour follow, opacity and all', () => {
		const before = map().map((el) => (['a', 'a1', 'a2'].includes(el.id) ? { ...el, stroke: 'red/50', fill: 'red/50' } : el))
		const after = before.map((el) => (el.id === 'a' ? { ...el, stroke: 'blue/50' } : el))
		const out = byId(followColours(before, after, new Set(['a'])))
		expect(out.get('a')!.fill).toBe('blue/50')
		expect(out.get('a1')!.stroke).toBe('blue/50')
		expect(out.get('a2')!.fill).toBe('blue/50')
	})

	test('ideas restyled keep a colour\'s opacity in their fill', () => {
		const els = map().map((el) => (el.id === 'b' ? { ...el, stroke: 'green/40' } : el))
		expect(byId(setLook(els, 'root', { nodes: 'pill' }, measure)).get('b')!.fill).toBe('green/40')
	})
})

describe('ideas without an outline', () => {
	test('new maps start as just text; maps that never wrote their look keep the look they were drawn with', () => {
		expect(mindTrees([newRoot('r', { x: 0, y: 0 }, measure)])[0].look.nodes).toBe('text')
		expect(lookOf(map()[0])).toMatchObject({ layout: 'map', branch: 'curved', nodes: 'box', colors: 'rainbow', spacing: 'compact', center: 'box' })
	})

	test('new maps take the defaults they are given (the settings)', () => {
		const defaults = { look: { layout: 'down', branch: 'elbow', nodes: 'box', colors: 'single', spacing: 'roomy', center: 'circle' }, colour: 'purple/60' } as const
		const root = newRoot('r', { x: 0, y: 0 }, measure, 'default', defaults)
		expect(lookOf(root)).toEqual(defaults.look)
		expect(root.stroke).toBe('purple/60')
		expect(root.type).toBe('ellipse')
		// (A colour picked for the root wins; rainbow maps keep the text colour.)
		expect(newRoot('r', { x: 0, y: 0 }, measure, 'green', defaults).stroke).toBe('green')
		expect(newRoot('r', { x: 0, y: 0 }, measure, 'default', { ...defaults, look: { ...defaults.look, colors: 'rainbow' } }).stroke).toBe('default')
		const started = startMap([{ id: 's', type: 'rectangle', x: 0, y: 0, w: 50, h: 20, text: 'Hi' } as BoxElement], 's', measure, defaults)!
		expect(lookOf(started[0])).toEqual(defaults.look)
		expect(started[0].stroke).toBe('purple/60')
	})

	test('on the line and just text: a line width set on an idea is its branch\'s (and its line\'s), not an outline', () => {
		for (const nodes of ['line', 'text'] as const) {
			const els = setLook(map(), 'root', { nodes }, measure)
			// (Restyled, a box's outline width isn't kept: the branch keeps its own width.)
			expect(byId(els).get('a')!.strokeWidth).toBeUndefined()
			const thick = els.map((el) => (el.id === 'a' ? { ...el, strokeWidth: 6 } : el))
			const toA = mindBranches(thick).find((b) => b.id === 'a')!
			expect(toA.width).toBe(6)
			expect(borderlessIdeas(thick).has('a')).toBe(true)
			expect(borderlessIdeas(thick).has('root')).toBe(false)
		}
	})

	test('just text: the branch arrives at the middle of the text\'s side, with no line under it', () => {
		const els = setLook(map(), 'root', { nodes: 'text' }, measure)
		const a = byId(els).get('a')!
		const toA = mindBranches(els).find((b) => b.id === 'a')!
		const r = (v: number) => Math.round(v * 100) / 100
		expect(toA.d.endsWith(`${r(a.x)},${r(a.y + a.h / 2)}`)).toBe(true)
		expect(toA.under).toBeUndefined()
		// The centre keeps its own look (a map from before the choice: the box it was drawn as), now written down.
		expect(byId(els).get('root')!.radius).toBe(12)
		expect(mindOf(byId(els).get('root')!)!.center).toBe('box')
	})
	test('the width shown for a borderless idea is the one drawn, and a new colour keeps one set', () => {
		const els = setLook(map(), 'root', { nodes: 'line' }, measure)
		const drawn = mindBranches(els).find((b) => b.id === 'a')!.width
		expect(drawnLineWidth(els, 'a')).toBe(drawn)
		// (Older maps on the line saved 0, which draws the branch's width too.)
		const zero = els.map((el) => (el.id === 'a' ? { ...el, strokeWidth: 0 } : el))
		expect(drawnLineWidth(zero, 'a')).toBe(drawn)
		expect(drawnLineWidth(els, 'root')).toBeNull()
		const thick = els.map((el) => (el.id === 'a' ? { ...el, strokeWidth: 6 } : el))
		const recoloured = setLook(thick, 'root', { colors: 'single' }, measure)
		expect(byId(recoloured).get('a')!.strokeWidth).toBe(6)
		expect(drawnLineWidth(recoloured, 'a')).toBe(6)
		// A new shape for the ideas does set it afresh.
		expect(byId(setLook(thick, 'root', { nodes: 'text' }, measure)).get('a')!.strokeWidth).toBeUndefined()
	})
})

describe('spacing, the centre and one colour', () => {
	/** How far the ideas of a laid-out map are from each other: along (root to a) and across (a to b). */
	const distances = (els: readonly DrawingElement[]) => {
		const out = byId(els)
		const root = out.get('root')!
		const a = out.get('a')!
		const a1 = out.get('a1')!
		const a2 = out.get('a2')!
		return { along: Math.abs(a1.x - (a.x + a.w)), across: a2.y - (a1.y + a1.h), root }
	}

	test('a map that never said keeps its tight spacing; roomier spacings spread ideas further, both ways', () => {
		expect(lookOf(map()[0]).spacing).toBe('compact')
		const compact = distances(settleMindMaps(map({ layout: 'right' }), measure))
		const normal = distances(setLook(map({ layout: 'right' }), 'root', { spacing: 'normal' }, measure))
		const roomy = distances(setLook(map({ layout: 'right' }), 'root', { spacing: 'roomy' }, measure))
		expect(normal.along).toBeGreaterThan(compact.along)
		expect(roomy.along).toBeGreaterThan(normal.along)
		expect(normal.across).toBeGreaterThan(compact.across)
		expect(roomy.across).toBeGreaterThan(normal.across)
	})

	test('the centre has a look of its own, apart from the ideas', () => {
		const circle = byId(setLook(map(), 'a', { center: 'circle' }, measure))
		expect(circle.get('root')!.type).toBe('ellipse')
		// (The ideas keep theirs.)
		expect(circle.get('a')!.type).toBe('rectangle')
		const text = setLook(map(), 'root', { center: 'text' }, measure)
		expect(borderlessIdeas(text).has('root')).toBe(true)
		expect(byId(text).get('root')!.fill).toBe('none')
		const pill = byId(setLook(map(), 'root', { center: 'pill' }, measure))
		expect(pill.get('root')!.radius).toBe(999)
		expect(borderlessIdeas([...pill.values()]).has('root')).toBe(false)
	})

	test('the roomy pill: much more room above and below than a pill, and a finer outline', () => {
		const pill = ideaSize('Miro mind map', 22, 'pill', true, measure)
		const capsule = ideaSize('Miro mind map', 22, 'capsule', true, measure)
		expect(capsule.h).toBeGreaterThan(pill.h + 8)
		expect(capsule.w).toBeGreaterThan(pill.w)
		const root = byId(setLook(map(), 'root', { center: 'capsule' }, measure)).get('root')!
		expect(root.radius).toBe(999)
		expect(root.strokeWidth).toBeLessThan(2)
		// (Laid out in a map, it's as tall as its size says: taller than the same centre as a pill.)
		const asPill = byId(setLook(map(), 'root', { center: 'pill' }, measure)).get('root')!
		expect(root.h).toBeGreaterThan(asPill.h + 8)
	})

	test('colour changes keep what was set on ideas, and rainbow puts back a root one colour turned blue', () => {
		const styledIdeas = map().map((el) => (el.id === 'a' ? { ...el, textColor: 'red' } : el.id === 'b' ? { ...el, fill: 'none' } : el))
		const out = byId(colourMap(styledIdeas, 'a', 'purple', measure))
		expect(out.get('a')!.textColor).toBe('red')
		expect(out.get('b')!.fill).toBe('none')
		expect(out.get('c')!.stroke).toBe('purple')
		const single = setLook(map(), 'root', { colors: 'single' }, measure)
		expect(byId(single).get('root')!.stroke).toBe(singleColour)
		expect(byId(setLook(single, 'root', { colors: 'rainbow' }, measure)).get('root')!.stroke).toBe('default')
		// (A colour the root was given on purpose stays.)
		const purple = setLook(colourMap(single, 'root', 'purple', measure), 'root', { colors: 'rainbow' }, measure)
		expect(byId(purple).get('root')!.stroke).toBe('purple')
	})

	test('an older map’s centre keeps its size: the roomier look is a centre of its own', () => {
		// (One line of text, 1.4 high, and 8 above and below: as maps were always drawn.)
		expect(ideaSize('Idea', 22, 'box', true, measure).h).toBeCloseTo(22 * 1.4 + 16, 1)
	})

	test('a just-text centre has no line width to set, and detaching keeps an idea folded', () => {
		const text = setLook(map(), 'root', { center: 'text' }, measure)
		expect(drawnLineWidth(text, 'root')).toBeNull()
		const folded = setCollapsed(map(), new Set(['a']), true, measure)
		expect(mindOf(byId(detach(folded, 'a', measure)).get('a')!)!.collapsed).toBe(true)
	})

	test('older maps keep the centre they were drawn with', () => {
		expect(lookOf(map({ nodes: 'line' })[0]).center).toBe('box')
		expect(lookOf(map({ nodes: 'text' })[0]).center).toBe('pill')
		expect(lookOf(map({ nodes: 'circle' })[0]).center).toBe('circle')
	})

	test('the whole map in one colour: branches, outlines and the centre, widths kept', () => {
		const thick = map().map((el) => (el.id === 'a1' ? { ...el, strokeWidth: 5 } : el))
		const out = byId(colourMap(thick, 'a2', '#7b8cff', measure))
		for (const id of ['root', 'a', 'b', 'c', 'a1', 'a2']) expect(out.get(id)!.stroke).toBe('#7b8cff')
		expect(out.get('a1')!.strokeWidth).toBe(5)
		expect(mindBranches([...out.values()]).every((b) => b.color === '#7b8cff')).toBe(true)
	})
})
