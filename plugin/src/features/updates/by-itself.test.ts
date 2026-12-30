import { expect, test } from 'bun:test'
import { handClock } from '../../testing/hand-clock'
import { BUSY_MS, ByItself, LOOK_MS, QUIET_MS } from './by-itself'

/*
	When a build that sync put in place is started by itself. What counts as somebody using Obsidian is
	`shared/in-use.test.ts`; how it hangs together with sync, the setting and the reload is `starts-by-itself.test.ts`.
*/

const MINUTE = 60_000

/** A computer running 0.1.0 that nobody has touched for two hours, with nothing in the way. */
function computer(tried: string[] = []) {
	const clock = handClock()
	let timers = 0
	let read = 0
	let last = -120 * MINUTE
	const is = { allowed: true, stands: 'rest' as 'rest' | 'syncing' | 'no', open: false, tried, keeps: true, fits: true as boolean | null }
	const started: string[] = []
	/** Each time sync was asked to send everything: resolved with whether the server has it. */
	const asked: ReturnType<typeof Promise.withResolvers<boolean>>[] = []
	/** What was written down as tried when each was started. */
	const known: string[][] = []
	const byItself = new ByItself({
		now: clock.now,
		every: (ms, run) => {
			timers++
			let stop = () => {}
			const next = () => (stop = clock.later(() => (next(), run()), ms) as () => void)
			next()
			return () => (timers--, stop())
		},
		running: '0.1.0',
		allowed: () => is.allowed,
		stands: () => is.stands,
		fits: async () => {
			read++
			if (is.fits === null) throw new Error('no such file')
			return is.fits
		},
		sent: () => {
			asked.push(Promise.withResolvers())
			return asked.at(-1)!.promise
		},
		use: {
			get quietFor() {
				return clock.now() - last
			},
			openNow: () => is.open
		},
		tried: () => is.tried,
		setTried: (versions) => is.keeps && (is.tried = versions),
		start: (version) => (started.push(version), known.push(is.tried))
	})
	/** Time passes, with what was begun at each look. */
	const pass = async (ms: number) => {
		for (let left = ms; left > 0; left -= LOOK_MS) {
			clock.advance(Math.min(left, LOOK_MS))
			for (let i = 0; i < 5; i++) await Promise.resolve()
		}
	}
	return { pass, byItself, is, started, asked, known, touch: () => (last = clock.now()), timers: () => timers, read: () => read }
}

test('nobody there: started an hour after it came, however long nobody was there before; written down as tried before that, and only once', async () => {
	const { pass, byItself, started, known, timers } = computer()
	expect(QUIET_MS).toBe(60 * MINUTE)
	byItself.inPlace('0.2.0')
	byItself.look()
	// (A computer that slept for hours, and gets the build once somebody has woken it.)
	await pass(QUIET_MS - 1)
	byItself.look()
	expect(started).toEqual([])

	await pass(LOOK_MS)
	expect(started).toEqual(['0.2.0'])
	expect(known).toEqual([['0.2.0']])
	expect(timers()).toBe(0)
	await pass(24 * 60 * MINUTE)
	byItself.look()
	expect(started).toEqual(['0.2.0'])
})

test('somebody does something now and then: only once they have been away for a while', async () => {
	const { pass, byItself, started, touch } = computer()
	byItself.inPlace('0.2.0')
	touch()
	for (let i = 0; i < 20; i++) {
		await pass(QUIET_MS - MINUTE)
		touch()
	}
	expect(started).toEqual([])
	await pass(QUIET_MS - 1)
	expect(started).toEqual([])
	await pass(LOOK_MS)
	expect(started).toEqual(['0.2.0'])
})

test('something is open, or half done: it waits for as long as that is so', async () => {
	const { pass, byItself, is, started } = computer()
	is.open = true
	byItself.inPlace('0.2.0')
	await pass(24 * 60 * MINUTE)
	expect(started).toEqual([])
	is.open = false
	await pass(LOOK_MS)
	expect(started).toEqual(['0.2.0'])
})

test("sync is busy at each minute's look: the moment it says it is done is enough", async () => {
	const { pass, byItself, is, started, asked } = computer()
	is.stands = 'syncing'
	byItself.inPlace('0.2.0')
	await pass(BUSY_MS - LOOK_MS / 2)
	expect(started).toEqual([])

	is.stands = 'rest'
	byItself.look()
	is.stands = 'syncing'
	expect(started).toEqual(['0.2.0'])
	expect(asked).toHaveLength(0)
})

test('sync never has nothing to do: after two hours it is asked to send everything, once at a time, and the build goes when the server has it', async () => {
	const { pass, byItself, is, started, asked } = computer()
	is.stands = 'syncing'
	byItself.inPlace('0.2.0')
	await pass(BUSY_MS + QUIET_MS - LOOK_MS)
	expect(asked).toHaveLength(1)
	expect(started).toEqual([])
	asked[0].resolve(true)
	await Bun.sleep(0)
	expect(started).toEqual(['0.2.0'])
})

test("the server hasn't got everything, or sync was stopped: nothing is started, and it is asked again an hour later", async () => {
	const { pass, byItself, is, started, asked } = computer()
	is.stands = 'syncing'
	byItself.inPlace('0.2.0')
	await pass(BUSY_MS)
	for (const end of [() => asked[0].resolve(false), () => asked[1].reject(new Error('stopped'))]) {
		const before = asked.length
		end()
		await Bun.sleep(0)
		await pass(QUIET_MS - LOOK_MS)
		expect(asked).toHaveLength(before)
		await pass(LOOK_MS)
		expect(asked).toHaveLength(before + 1)
	}
	expect(started).toEqual([])
})

test('sync gives no answer at all, as one that was stopped meanwhile: it is asked again an hour later all the same', async () => {
	const { pass, byItself, is, started, asked } = computer()
	is.stands = 'syncing'
	byItself.inPlace('0.2.0')
	await pass(BUSY_MS + QUIET_MS)
	expect(asked).toHaveLength(2)
	asked[1].resolve(true)
	await Bun.sleep(0)
	expect(started).toEqual(['0.2.0'])
})

test('the server has everything, but somebody came back, or the connection is gone, or the person reloaded: nothing is started', async () => {
	for (const meanwhile of ['touch', 'open', 'offline', 'off', 'reloaded'] as const) {
		const { pass, byItself, is, started, asked, touch } = computer()
		is.stands = 'syncing'
		byItself.inPlace('0.2.0')
		await pass(BUSY_MS)
		if (meanwhile === 'touch') touch()
		else if (meanwhile === 'open') is.open = true
		else if (meanwhile === 'offline') is.stands = 'no'
		else if (meanwhile === 'off') is.allowed = false
		else byItself.over()
		asked[0].resolve(true)
		await Bun.sleep(0)
		expect([meanwhile, started]).toEqual([meanwhile, []])
	}
})

test('something else is in the way, such as no connection: sync is asked for nothing, however long that takes', async () => {
	const { pass, byItself, is, started, asked } = computer()
	is.stands = 'no'
	byItself.inPlace('0.2.0')
	await pass(24 * 60 * MINUTE)
	expect([started, asked]).toEqual([[], []])
})

test("which versions were tried can't be kept: none is tried, or it would go round and round", async () => {
	const { pass, byItself, is, started } = computer()
	is.keeps = false
	for (let i = 0; i < 3; i++) {
		byItself.inPlace('0.2.0')
		await pass(24 * 60 * MINUTE)
	}
	expect(started).toEqual([])
})

test('after many versions the last ones are still known', async () => {
	const { pass, byItself, is, started } = computer()
	for (let i = 1; i <= 30; i++) {
		byItself.inPlace(`1.0.${i}`)
		await pass(QUIET_MS)
	}
	expect(started).toHaveLength(30)
	expect(is.tried).toHaveLength(20)
	byItself.inPlace('1.0.30')
	await pass(QUIET_MS)
	expect(started).toHaveLength(30)
})

test('automatic updates are off: not started. Turned on later, it is', async () => {
	const { pass, byItself, is, started } = computer()
	is.allowed = false
	byItself.inPlace('0.2.0')
	await pass(24 * 60 * MINUTE)
	expect(started).toEqual([])
	is.allowed = true
	await pass(LOOK_MS)
	expect(started).toEqual(['0.2.0'])
})

test("a build that can't run here, or can't be read, is never started, nor counted as tried; a later one that can, is", async () => {
	for (const fits of [false, null]) {
		const { pass, byItself, is, started, timers, read } = computer()
		is.fits = fits
		byItself.inPlace('0.2.0')
		await pass(24 * 60 * MINUTE)
		expect([started, is.tried, timers(), read()]).toEqual([[], [], 0, 1])
		is.fits = true
		byItself.inPlace('0.3.0')
		await pass(QUIET_MS)
		expect([started, is.tried]).toEqual([['0.3.0'], ['0.3.0']])
	}
})

test('another build comes while it is read whether the one before can run here: that says nothing of the new one. A slow disk is asked once', async () => {
	const { pass, byItself, started, read } = computer()
	const ports = (byItself as unknown as { ports: { fits(): Promise<boolean> } }).ports
	const { fits } = ports
	const slow = Promise.withResolvers<boolean>()
	let asked = 0
	ports.fits = () => (asked++, slow.promise)
	byItself.inPlace('0.2.0')
	await pass(QUIET_MS + 5 * LOOK_MS)
	expect(asked).toBe(1)
	ports.fits = fits
	byItself.inPlace('0.3.0')
	slow.resolve(false)
	await pass(QUIET_MS)
	expect([started, read()]).toEqual([['0.3.0'], 1])
})

test('whether it can run here is read less than a minute before it is started: another program may have changed the files', async () => {
	const { pass, byItself, is, started } = computer()
	is.stands = 'no'
	byItself.inPlace('0.2.0')
	await pass(3 * QUIET_MS)
	is.fits = false
	is.stands = 'rest'
	await pass(LOOK_MS)
	expect(started).toEqual([])

	// Whoever comes back as it is being read is there.
	const next = computer()
	next.byItself.inPlace('0.2.0')
	await next.pass(QUIET_MS - LOOK_MS)
	const look = next.pass(LOOK_MS)
	next.touch()
	await look
	expect(next.started).toEqual([])
})

test('never twice for one version, whatever became of it, also in an Oxidian that started since; a newer one goes', async () => {
	const first = computer()
	first.byItself.inPlace('0.2.0')
	await first.pass(QUIET_MS)
	expect(first.started).toEqual(['0.2.0'])
	// It ended up with the old code, or was put in place once more.
	first.byItself.inPlace('0.2.0')
	await first.pass(24 * 60 * MINUTE)
	expect(first.started).toEqual(['0.2.0'])

	const next = computer(first.is.tried)
	next.byItself.inPlace('0.2.0')
	expect(next.timers()).toBe(0)
	await next.pass(24 * 60 * MINUTE)
	expect(next.started).toEqual([])

	next.byItself.inPlace('0.3.0')
	await next.pass(QUIET_MS)
	expect(next.started).toEqual(['0.3.0'])
	// Two devices that each put their own in the vault: this one doesn't follow them back and forth.
	for (const version of ['0.2.0', '0.3.0', '0.2.0']) {
		next.byItself.inPlace(version)
		await next.pass(24 * 60 * MINUTE)
	}
	expect(next.started).toEqual(['0.3.0'])
	expect(next.is.tried).toEqual(['0.2.0', '0.3.0'])
})

test('a build that names no version, or the one that runs, is left to the person', async () => {
	const { pass, byItself, started, timers } = computer()
	for (const version of [null, '0.1.0']) {
		byItself.inPlace(version)
		expect(timers()).toBe(0)
		await pass(24 * 60 * MINUTE)
	}
	expect(started).toEqual([])
})

test('another build comes while one waits: that one is started, an hour after it came. Told of the same again, it goes on waiting', async () => {
	const { pass, byItself, started, timers } = computer()
	byItself.inPlace('0.2.0')
	await pass(QUIET_MS - 1)
	byItself.inPlace('0.3.0')
	expect(timers()).toBe(1)
	await pass(QUIET_MS - 1)
	expect(started).toEqual([])
	byItself.inPlace('0.3.0')
	await pass(LOOK_MS)
	expect(started).toEqual(['0.3.0'])
})

test('over, as when the person reloads or Oxidian is switched off: nothing is looked for any more', async () => {
	const { pass, byItself, started, timers } = computer()
	byItself.inPlace('0.2.0')
	byItself.over()
	expect(timers()).toBe(0)
	byItself.look()
	await pass(24 * 60 * MINUTE)
	expect(started).toEqual([])
})
