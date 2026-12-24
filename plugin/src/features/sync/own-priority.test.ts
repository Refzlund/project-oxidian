import { expect, spyOn, test } from 'bun:test'
import * as os from 'node:os'
import { OwnPriority } from './own-priority'

/** A process whose priority Chromium, or a person, sets. */
function processAt(priority: number, refuses = false) {
	const own = {
		priority,
		sets: 0,
		getPriority: (pid?: number) => (pid === 0 ? own.priority : Number.NaN),
		setPriority: (pid: number, to?: number) => {
			own.sets++
			if (refuses) throw new Error('access denied')
			if (pid === 0) own.priority = to!
		}
	}
	return own
}

test('the lowest priority is undone, each time it is set', () => {
	const own = processAt(os.constants.priority.PRIORITY_LOW)
	const keeper = new OwnPriority(own as never)
	keeper.tick()
	expect(own.priority).toBe(os.constants.priority.PRIORITY_NORMAL)
	keeper.tick()
	expect(own.sets).toBe(1)
	own.priority = os.constants.priority.PRIORITY_LOW
	keeper.tick()
	expect(own.priority).toBe(os.constants.priority.PRIORITY_NORMAL)
})

test('any other priority stays, also one below the ordinary', () => {
	const { PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL, PRIORITY_ABOVE_NORMAL, PRIORITY_HIGH } = os.constants.priority
	for (const priority of [PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL, PRIORITY_ABOVE_NORMAL, PRIORITY_HIGH]) {
		const own = processAt(priority)
		new OwnPriority(own as never).tick()
		expect([priority, own.sets]).toEqual([priority, 0])
	}
})

test('refused by Windows, it is said once and not tried again', () => {
	const warn = spyOn(console, 'warn').mockImplementation(() => {})
	try {
		const own = processAt(os.constants.priority.PRIORITY_LOW, true)
		const keeper = new OwnPriority(own as never)
		keeper.tick()
		keeper.tick()
		expect([own.sets, warn.mock.calls.length]).toEqual([1, 1])
	} finally {
		warn.mockRestore()
	}
})

// (Elsewhere a process may not raise its own priority again, and the plugin doesn't try there.)
test.if(process.platform === 'win32')('a real process gets out of the lowest priority by itself', async () => {
	const code = `
		import * as os from 'node:os'
		import { OwnPriority } from ${JSON.stringify(`${import.meta.dir}/own-priority.ts`)}
		os.setPriority(0, os.constants.priority.PRIORITY_LOW)
		const before = os.getPriority(0)
		new OwnPriority(os).tick()
		console.log(before, os.getPriority(0))`
	const child = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'inherit', windowsHide: true })
	expect((await new Response(child.stdout).text()).trim()).toBe('19 0')
}, 60_000)
