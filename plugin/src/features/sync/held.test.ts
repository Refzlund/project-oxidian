import { expect, test } from 'bun:test'
import { describeHeld, shareWarning } from './held'

const file = (over: object) => ({ fileId: 'f', path: 'Pics/a.png', reason: 'waiting' as const, device: "Arthur's phone", embedded: true, ...over })

test('why a file is held, and the warning before sharing an attachment nothing embeds', () => {
	expect(describeHeld(file({}))).toContain("waiting for the edits made on Arthur's phone")
	expect(describeHeld(file({ reason: 'held', device: null }))).toContain("Someone else's change")
	expect(shareWarning(file({}))).toBeNull()
	expect(shareWarning(file({ embedded: false }))).toBe(
		'The note that embeds this never arrived. It will follow your rules, and with none it is shared with everyone.'
	)
})
