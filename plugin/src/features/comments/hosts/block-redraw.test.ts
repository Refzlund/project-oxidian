import { expect, test } from 'bun:test'
import { expectRedraw, forgetRedraw, redrawsLeft, takeRedraw } from './block-redraw'

/* The note a block leaves for the block Live Preview draws in its place after the block's comment was written. */

test('taken once, by the block drawn in that note with that text; not after it expired, nor once forgotten', () => {
	expectRedraw('Plan.md', '{"a":1}\n', { thread: 't1' }, 0)
	expect(takeRedraw('Other.md', '{"a":1}', 0)).toBeNull()
	expect(takeRedraw('Plan.md', '{"a":2}', 0)).toBeNull()
	// (The text as the code block processor passes it: its ends trimmed.)
	expect(takeRedraw('Plan.md', '{"a":1}', 1000)).toEqual({ thread: 't1' })
	expect(takeRedraw('Plan.md', '{"a":1}', 1000)).toBeNull()

	expectRedraw('Plan.md', 'x', { thread: null }, 0)
	expect(takeRedraw('Plan.md', 'x', 60_000)).toBeNull()

	expectRedraw('Plan.md', 'y', { thread: 't2' }, 0)
	forgetRedraw('Plan.md', 'y')
	expect(takeRedraw('Plan.md', 'y', 0)).toBeNull()
})

test('a note never taken (its block not drawn anew, as when a hover preview closes) is dropped once expired (mutant: kept for the session)', () => {
	expectRedraw('Hover.md', 'never drawn', { thread: 't3' }, 0)
	const left = redrawsLeft()
	expectRedraw('Plan.md', 'z', { thread: 't4' }, 60_000)
	expect(redrawsLeft()).toBe(left)
	expect(takeRedraw('Plan.md', 'z', 60_000)).toEqual({ thread: 't4' })
})
