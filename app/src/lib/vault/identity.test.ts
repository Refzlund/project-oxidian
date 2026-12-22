import { expect, test } from 'bun:test'
import { installAsks, isIdentityRefusal, startInstall } from './identity'

test('Install asks "Confirm it’s you" unless a code is kept and a check just passed', () => {
	expect(installAsks(null)).toBe(true)
	expect(installAsks({ codeReady: false, checkFresh: true })).toBe(true)
	expect(installAsks({ codeReady: true, checkFresh: false })).toBe(true)
	expect(installAsks({ codeReady: true, checkFresh: true })).toBe(false)
})

test('a stale skipped check is recognised by its refusal, so the screen asks and tries again', () => {
	expect(isIdentityRefusal(new Error('installStart: [identity] - Confirm it’s you first.'))).toBe(true)
	expect(isIdentityRefusal(new Error('installStart: [offline] - Couldn’t reach the server.'))).toBe(false)
	expect(isIdentityRefusal('[identity] - Confirm it’s you first.')).toBe(true)
})

test('a skipped check that went stale is asked once, after the state is read afresh, and the install starts', async () => {
	const calls: string[] = []
	let starts = 0
	const next = await startInstall(
		false,
		async () => (calls.push('confirm'), 'go'),
		async () => {
			calls.push('start')
			if (starts++ === 0) throw new Error('installStart: [identity] - Confirm it’s you first.')
		},
		async () => void calls.push('reload')
	)
	expect(next).toBe('go')
	expect(calls).toEqual(['start', 'reload', 'confirm', 'start'])
})

test('another refusal is not retried, and a declined check starts nothing', async () => {
	await expect(startInstall(true, async () => 'go', async () => { throw new Error('installStart: [offline] - Couldn’t reach the server.') }, async () => {})).rejects.toThrow('offline')
	let started = false
	expect(await startInstall(true, async () => 'stop', async () => void (started = true), async () => {})).toBe('stop')
	expect(started).toBe(false)
})
