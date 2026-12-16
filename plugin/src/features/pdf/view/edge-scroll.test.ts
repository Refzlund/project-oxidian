import { expect, test } from 'bun:test'
import { edgePan, edgeReach, edgeSpeed } from './edge-scroll'

const box = { left: 100, top: 50, right: 900, bottom: 650 }

test('in the middle of the editor the view stays put', () => {
	expect(edgePan({ x: 500, y: 350 }, box)).toEqual({ dx: 0, dy: 0 })
	// (Just short of the reach.)
	expect(edgePan({ x: 100 + edgeReach, y: 650 - edgeReach }, box)).toEqual({ dx: 0, dy: 0 })
})

test('near an edge the content moves to show what is past it, faster nearer the edge, at most its speed', () => {
	// Near the bottom: the content moves up (what's below comes into view).
	const near = edgePan({ x: 500, y: 650 - edgeReach / 2 }, box)
	const nearer = edgePan({ x: 500, y: 649 }, box)
	expect(near.dx).toBe(0)
	expect(near.dy).toBeLessThan(0)
	expect(nearer.dy).toBeLessThan(near.dy)
	// Past the edge (the pointer outside the editor): the most.
	expect(edgePan({ x: 500, y: 900 }, box).dy).toBe(-edgeSpeed)
	// Near the top and left: the content moves down and right.
	expect(edgePan({ x: 101, y: 51 }, box).dx).toBeGreaterThan(0)
	expect(edgePan({ x: 101, y: 51 }, box).dy).toBeGreaterThan(0)
	expect(edgePan({ x: 0, y: 0 }, box)).toEqual({ dx: edgeSpeed, dy: edgeSpeed })
})
