import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { promises as fs, type Stats } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentsGet, OthersSee } from '@oxidian/protocol'
import type { AskedAlong, AskedPath, AtServer, ByteHash } from '@oxidian/sync-client'
import { ASK_FOLDER, askDisk, Asks, Turns, type Answer, type AskPorts } from './asked'

// (As in controller.test.ts: ./index only after the stub.)
await import('../../testing/no-sharing-view')
const { SyncController } = await import('./index')

/*
	Questions in a real folder, as another program puts them; the engine is a stand-in that says what it's told to
	(`SyncEngine.atServer` itself is tested in server/tests/e2e-at-server.test.ts).
*/

let vault: string
let at: (path: string) => AtServer | Promise<AtServer>
let looks: number
/** What a look at everything waits for, when a test holds it. */
let held: Promise<void>
/** How long a look at everything takes, and reading each file (0: it isn't read), by the test's clock. */
let lookTakes: number
let readTakes: (path: string) => number
/** The files read, one after the other, and when the last look ended. */
let reads: string[]
let lookEnded: number
let on: boolean
let starting: boolean
/** When the test began, by the real time, which is what the files have. */
let began: number
/** Moved by hand from there, and by nothing else: a look that takes long puts off the next one (`Asks.tick`), and on a busy computer any may. */
let later: number
let asks: Asks
/** Who sees a path, and what was asked in each go. */
let others: (asked: AskedPath) => OthersSee | undefined
let seen: AskedPath[][]
/** What the server says of the person's AI accesses, and what was asked in each go. */
let gets: (asked: AskedPath) => AgentsGet | undefined
let askedOfAgents: AskedPath[][]
/** Both asked for in one request. */
let askedOfBoth: AskedPath[][]
/** What each question handed the engine to ask along with, and what a reading waits for, when a test holds it. */
let alongs: AskedAlong[]
/** What was read is kept, as of files that are as they were. */
let keeps: boolean
let reading: (path: string) => Promise<void> | void

/** 100 names of files. */
const HUNDRED = Array.from({ length: 100 }, (_, i) => `Work/${i}.md`)
const synced = (hash = 'h'): AtServer => ({ state: 'synced', hash })

beforeEach(async () => {
	vault = await fs.mkdtemp(join(tmpdir(), 'oxidian-asked-'))
	at = () => ({ state: 'waiting' })
	looks = 0
	held = Promise.resolve()
	lookTakes = 0
	readTakes = () => 0
	reads = []
	lookEnded = -Infinity
	on = true
	starting = false
	began = Date.now()
	later = 0
	others = () => false
	seen = []
	gets = () => true
	askedOfAgents = []
	askedOfBoth = []
	alongs = []
	keeps = false
	reading = () => {}
	asks = new Asks(ports())
})
afterEach(() => fs.rm(vault, { recursive: true, force: true }))

function ports(): AskPorts {
	const engine = {
		atServer: async (paths: string[], sha256: (path: string) => ByteHash, along: AskedAlong) => {
			alongs.push(along)
			const found = async (some: string[]) => new Map(await Promise.all(some.map(async (path) => [path, await at(path)] as const)))
			let told = 0
			for (const [i, path] of paths.entries()) {
				if (!(await along.goOn())) return new Map<string, AtServer>()
				if (along.isDue()) along.soFar(await found(paths.slice(told, (told = i))))
				if (!readTakes(path) || along.reads.has(path)) continue
				if (keeps) along.reads.set(path, { sign: '', content: '', bytes: '' })
				const hash = sha256(path)
				later += readTakes(path)
				await reading(path)
				hash.update(new Uint8Array(1))
				await along.goOn()
				hash.update(new Uint8Array(1))
				reads.push(path)
			}
			return found(paths)
		},
		othersSee: async (asked: AskedPath[]) => {
			seen.push(asked)
			return new Map(asked.flatMap((a) => (others(a) === undefined ? [] : [[a.path, others(a)!] as const])))
		},
		agentsGet: async (asked: AskedPath[]) => {
			askedOfAgents.push(asked)
			return new Map(asked.flatMap((a) => (gets(a) === undefined ? [] : [[a.path, gets(a)!] as const])))
		},
		othersAndAgents: async (asked: AskedPath[]) => {
			askedOfBoth.push(asked)
			return {
				others: new Map(asked.flatMap((a) => (others(a) === undefined ? [] : [[a.path, others(a)!] as const]))),
				agents: new Map(asked.flatMap((a) => (gets(a) === undefined ? [] : [[a.path, gets(a)!] as const])))
			}
		},
		flush: async () => {
			looks++
			await held
			later += lookTakes
			lookEnded = later
		}
	}
	return {
		disk: askDisk(fs, vault),
		engine: () => (on ? (engine as unknown as ReturnType<AskPorts['engine']>) : null),
		starting: () => starting,
		sha256: () => ({ update() {}, digest: () => '' }),
		now: () => began + later
	}
}

const folder = () => join(vault, ASK_FOLDER)
/** Puts a question as docs/sync-status.md says. */
async function ask(id: string, content: unknown): Promise<void> {
	await fs.mkdir(folder(), { recursive: true })
	await fs.writeFile(join(folder(), `${id}.tmp`), typeof content === 'string' ? content : JSON.stringify(content))
	await fs.rename(join(folder(), `${id}.tmp`), join(folder(), `${id}.ask.json`))
}
const answer = async (id: string): Promise<Answer | null> => fs.readFile(join(folder(), `${id}.answer.json`), 'utf8').then(JSON.parse, () => null)
/** The timer's next turn, `ms` on. */
async function tick(ms = 1000): Promise<void> {
	later += ms
	await asks.tick()
}

/** Goes on, turn by turn, until a question's last answer. @returns how long that took by the test's clock */
async function untilDone(id: string): Promise<number> {
	const from = later
	while (!(await answer(id))?.done) {
		if (later - from > 9 * 60_000) throw new Error('no last answer within nine minutes')
		await tick()
	}
	return later - from
}

/** Waits until something is so, however long the disk takes; the test's own time limit ends it. */
async function until(is: () => unknown): Promise<void> {
	while (!(await is())) await Bun.sleep(5)
}

test('nobody asks: nothing is written, no folder is made, and sync is not asked to look', async () => {
	for (let i = 0; i < 5; i++) await tick()
	expect(await fs.readdir(vault)).toEqual([])
	expect(looks).toBe(0)
})

test('what is synced already is answered at once, for good, and without a look', async () => {
	at = () => synced('abc')
	await ask('q1', { paths: ['Plan.md', '.scratch/a.json'] })
	await tick()
	const said = (await answer('q1'))!
	expect(said).toEqual({ version: 1, at: said.at, done: true, files: { 'Plan.md': synced('abc'), '.scratch/a.json': synced('abc') } })
	expect(Math.abs(said.at - began - later)).toBeLessThan(2000)
	await tick(60_000)
	expect((await answer('q1'))!.at).toBe(said.at)
	expect(looks).toBe(0)
})

test('a question has everything looked at, once, and no refusal from before that look counts', async () => {
	let done!: () => void
	held = new Promise((resolve) => (done = resolve))
	at = () => ({ state: 'refused', reason: 'too-large' })
	await ask('q1', { paths: ['film.mp4'] })
	for (let i = 0; i < 4; i++) await tick()
	expect(looks).toBe(1)
	expect((await answer('q1'))!).toMatchObject({ done: false, files: { 'film.mp4': { state: 'waiting' } } })
	done()
	await held
	await tick()
	expect((await answer('q1'))!).toMatchObject({ done: true, files: { 'film.mp4': { state: 'refused', reason: 'too-large' } } })
	await tick(5000)
	expect(looks).toBe(1)
})

/** Another program writes a file, now by the test's clock. */
async function written(path: string): Promise<void> {
	const time = new Date(began + later)
	await fs.writeFile(join(vault, path), path)
	await fs.utimes(join(vault, path), time, time)
}

test('a question goes by a look that was only just had, but for one about a file that was written since', async () => {
	let done!: () => void
	held = new Promise((resolve) => (done = resolve))
	await written('b.mp4')
	await ask('q1', { paths: ['a.md'] })
	await tick()
	expect(looks).toBe(1)
	await written('c.mp4')
	for (const name of ['b', 'c']) await ask(name, { paths: [`${name}.mp4`] })
	await tick()
	at = () => ({ state: 'refused', reason: 'too-large' })
	done()
	await held
	await tick()
	expect([(await answer('q1'))!.done, (await answer('b'))!.done, (await answer('c'))!.done]).toEqual([true, true, false])
	expect((await answer('c'))!.files).toEqual({ 'c.mp4': { state: 'waiting' } })
	await tick(3000)
	await tick()
	expect([looks, (await answer('c'))!.done]).toEqual([2, true])

	// The same half a minute later: that look is an old one by then.
	await tick(30_000)
	await ask('late', { paths: ['b.mp4'] })
	await tick()
	expect([looks, (await answer('late'))!.done]).toEqual([3, false])
})

test('what is not on the server yet gets a look of its own, however recent the last one is', async () => {
	await ask('q1', { paths: ['a.md'] })
	await tick()
	await Bun.sleep(1)
	await ask('q2', { paths: ['new.md'] })
	await tick()
	await tick(3000)
	expect(looks).toBe(2)
})

test('whoever asks all the time waits longer and longer, for looks and for the server', async () => {
	let requests = 0
	at = () => (requests++, { state: 'waiting' })
	for (let i = 0; i < 600; i++) {
		await ask(`q${i}`, { paths: ['a.md'] })
		if (i) await fs.rm(join(folder(), `q${i - 1}.ask.json`))
		// (The file's own time is the real one: the clock may not run away from it.)
		const now = new Date(began + later + 1000)
		await fs.utimes(join(folder(), `q${i}.ask.json`), now, now)
		await tick()
	}
	expect(looks).toBeLessThan(40)
	expect(requests).toBeLessThan(170)
	expect(requests).toBeGreaterThan(20)
	// (600 turns on the real disk: on a busy computer they take longer than the usual 5 s.)
}, 120_000)

test('whoever asks often, but not all the time, has each answer within a few seconds', async () => {
	at = () => synced()
	const waited: number[] = []
	for (let i = 0; i < 60; i++) {
		await ask(`q${i}`, { paths: ['a.md'] })
		let seconds = 0
		while (!(await answer(`q${i}`))?.done && seconds < 30) {
			await tick()
			seconds++
		}
		waited.push(seconds)
		await tick(Math.max(1, 5 - seconds) * 1000)
	}
	expect(Math.max(...waited)).toBeLessThanOrEqual(5)
}, 60_000)

test('a new question is answered within seconds, also while many others wait for files that are not there yet', async () => {
	// Ten programs each wait for a file, and for the next one as soon as they give it up. Now and then somebody asks about a closed folder.
	await fs.mkdir(join(vault, 'Closed'))
	const put = async (id: string, content: unknown) => {
		await ask(id, content)
		// (The file's own time is the real one: the clock may not run away from it.)
		const now = new Date(began + later)
		await fs.utimes(join(folder(), `${id}.ask.json`), now, now)
	}
	const waited: number[] = []
	for (let turn = 0; turn < 600; turn++) {
		if (turn % 6 === 0) await put(`file${(turn / 6) % 10}`, { paths: [`Work/${turn}.md`] })
		if (turn % 100 === 99) {
			await put('folder', { paths: ['Closed/'], others: true })
			waited.push(await untilDone('folder'))
			await fs.rm(join(folder(), 'folder.ask.json'))
		}
		await tick()
	}
	expect(waited.filter((ms) => ms > 6000)).toEqual([])
}, 120_000)

for (const waits of [false, true])
	test(`whoever asks about a closed folder all the time waits longer and longer${waits ? ', also while another program waits for a file' : ''}`, async () => {
		await fs.mkdir(join(vault, 'Closed'))
		const put = async (id: string, content: unknown) => {
			await ask(id, content)
			const now = new Date(began + later)
			await fs.utimes(join(folder(), `${id}.ask.json`), now, now)
		}
		let answers = 0
		await put('folder', { paths: ['Closed/'], others: true })
		for (let turn = 0; turn < 900; turn++) {
			if (waits && turn % 5 === 0) await put(`file${(turn / 5) % 10}`, { paths: [`Work/${turn}.md`] })
			if ((await answer('folder'))?.done) {
				answers++
				await fs.rm(join(folder(), 'folder.ask.json'))
				await tick()
				await put('folder', { paths: ['Closed/'], others: true })
			}
			await tick()
		}
		expect(answers).toBeGreaterThan(50)
		// (By the test's clock that is 17 to 20 minutes: some 13 a minute for first answers, as many for what is asked again, and what goes free at first.)
		expect(seen.length).toBeLessThan(330)
		expect(seen.length + alongs.length).toBeLessThan(waits ? 600 : 330)
		if (waits) expect(alongs.length).toBeGreaterThan(50)
	}, 120_000)

test('an answer that is not the last is renewed, also while a large file is being read', async () => {
	await ask('q1', { paths: ['film.mp4'] })
	await tick()
	const first = (await answer('q1'))!.at
	let read!: (found: AtServer) => void
	at = () => new Promise((resolve) => (read = resolve))
	void tick()
	await until(() => read)
	await tick(5000)
	expect((await answer('q1'))!.at).toBeGreaterThanOrEqual(first + 5000)
	expect((await answer('q1'))!.done).toBe(false)
	read(synced())
	await until(async () => (await answer('q1'))!.done)
})

/** On a Mac no file has a sign (`askDisk`). */
const onceTimesAreKept = test.skipIf(process.platform === 'darwin')

test('sync off, and Obsidian only just starting', async () => {
	on = false
	starting = true
	await ask('q1', { paths: ['a.md'] })
	await tick()
	expect((await answer('q1'))!).toMatchObject({ done: false, checked: 0, files: { 'a.md': { state: 'waiting' } } })
	starting = false
	await tick()
	expect((await answer('q1'))!).toMatchObject({ done: true, files: { 'a.md': { state: 'unknown', reason: 'sync-off' } } })
})

test('offline is not the last word', async () => {
	at = () => ({ state: 'unknown', reason: 'offline' })
	await ask('q1', { paths: ['a.md'] })
	await tick()
	expect((await answer('q1'))!).toMatchObject({ done: false, files: { 'a.md': { state: 'unknown', reason: 'offline' } } })
	at = () => synced()
	await tick()
	expect((await answer('q1'))!.done).toBe(true)
})

test('a path that leads out of the vault, or is no path, is never looked at', async () => {
	const read: string[] = []
	at = (path) => (read.push(path), synced())
	const bad = ['x'.repeat(1025), '../secret', '/etc/passwd', 'C:/Windows/win.ini', 'C:x', 'a\\b', 'a//b', './a', 'a/../../b', '', 'a/\0']
	await ask('q1', { paths: [...bad, 'a.md'] })
	await tick()
	expect(read).toEqual(['a.md'])
	for (const path of bad) expect((await answer('q1'))!.files![path]).toEqual({ state: 'refused', reason: 'bad-path' })
})

test('a question that cannot be read: half written it waits a moment, then it is told so', async () => {
	await ask('half', '{"paths":["a.')
	await ask('odd', { paths: 'a.md' })
	await ask('many', { paths: Array.from({ length: 1001 }, (_, i) => `${i}.md`) })
	await tick(0)
	expect(await answer('half')).toBeNull()
	await tick(4000)
	for (const id of ['half', 'odd', 'many']) {
		const said = (await answer(id))!
		expect(said).toEqual({ version: 1, at: said.at, done: true, error: 'bad-ask' })
	}
})

test('the answer goes with the question; one left behind goes after ten minutes; other files stay', async () => {
	at = () => synced()
	await ask('q1', { paths: ['a.md'] })
	await ask('q2', { paths: ['a.md'] })
	await fs.writeFile(join(folder(), 'left.answer.json'), '{}')
	await fs.writeFile(join(folder(), 'mine.txt'), 'x')
	await tick()
	await fs.rm(join(folder(), 'q1.ask.json'))
	await tick()
	expect((await fs.readdir(folder())).sort()).toEqual(['mine.txt', 'q2.answer.json', 'q2.ask.json'])
	await tick(11 * 60_000)
	expect(await fs.readdir(folder())).toEqual(['mine.txt'])
})

test('the example in docs/sync-status.md gets its answer', async () => {
	const page = await Bun.file(join(import.meta.dir, '../../../../docs/sync-status.md')).text()
	const code = /```js\r?\n([\s\S]*?)```/.exec(page)![1]
	const program = join(vault, 'has.mjs')
	await fs.writeFile(program, code)
	await fs.mkdir(join(vault, '.oxidian'))
	await fs.writeFile(join(vault, '.oxidian/paired.json'), '{}')
	await fs.writeFile(join(vault, 'a.md'), 'text')
	at = () => synced(createHash('sha256').update('text').digest('hex'))
	const turn = setInterval(() => void asks.tick(), 50)
	try {
		const { has } = (await import(program)) as { has(vault: string, paths: string[]): Promise<Record<string, { state: string }>> }
		expect((await has(vault, ['a.md']))['a.md'].state).toBe('synced')
		// Written into between the question and the answer: not what was meant.
		at = () => synced('another')
		expect((await has(vault, ['a.md']))['a.md'].state).toBe('waiting')
	} finally {
		clearInterval(turn)
	}
})

test('in Obsidian on a computer: asked in the vault that is open, while sync is off', async () => {
	const stand = globalThis as { window?: unknown }
	const [had, before] = ['window' in stand, stand.window]
	const turns: (() => void)[] = []
	stand.window = { require: (name: string) => import.meta.require(name), setInterval: (fn: () => void) => turns.push(fn) }
	try {
		const element = { addClass() {}, setAttribute() {}, toggle() {}, empty() {}, setText() {}, createSpan: () => element }
		const app = { loadLocalStorage: () => null, workspace: {}, vault: { adapter: { getBasePath: () => vault } } }
		const sync = new SyncController({ app, registerInterval() {}, addStatusBarItem: () => element } as never)
		const answerer = sync as unknown as { answerOtherPrograms(): void }
		answerer.answerOtherPrograms()
		await ask('q1', { paths: ['a.md'] })
		turns[0]()
		for (let i = 0; i < 100 && !(await answer('q1')); i++) await Bun.sleep(20)
		expect((await answer('q1'))!).toMatchObject({ done: true, files: { 'a.md': { state: 'unknown', reason: 'sync-off' } } })

		// No Electron, or no folder on a disk: nobody can ask, and Oxidian starts all the same.
		stand.window = {}
		answerer.answerOtherPrograms()
		expect(turns).toHaveLength(1)
	} finally {
		if (had) stand.window = before
		else delete stand.window
	}
})

test('one bad entry in the folder stops nobody else: a folder, a question that is locked', async () => {
	at = () => synced()
	const error = console.error
	const errors: unknown[] = []
	console.error = (...said: unknown[]) => void errors.push(said)
	try {
		await fs.mkdir(join(folder(), 'a.ask.json'), { recursive: true })
		await fs.mkdir(join(folder(), 'b.answer.json'))
		const real = ports()
		asks = new Asks({ ...real, disk: { ...real.disk, read: (path) => (path.includes('locked') ? Promise.reject(new Error('EBUSY')) : real.disk.read(path)) } })
		await ask('locked', { paths: ['x.md'] })
		await ask('q1', { paths: ['x.md'] })
		for (let i = 0; i < 5; i++) await tick()
	} finally {
		console.error = error
	}
	expect((await answer('q1'))!.done).toBe(true)
	expect(errors.length).toBeLessThanOrEqual(10)
	await tick(11 * 60_000)
	expect(await answer('q1')).toBeNull()
})

test('a second question under the same name is another question', async () => {
	at = () => synced('first')
	await ask('q', { paths: ['x.md'] })
	await tick()
	expect((await answer('q'))!.done).toBe(true)
	at = (path) => (path === 'y.md' ? synced('second') : synced('first'))
	await ask('q', { paths: ['y.md'] })
	await tick()
	await tick()
	expect((await answer('q'))!).toMatchObject({ done: true, files: { 'y.md': synced('second') } })
	expect((await answer('q'))!.files).not.toHaveProperty('x.md')
})

test('answered questions that nobody took away block no others', async () => {
	at = () => synced()
	for (let i = 0; i < 25; i++) await ask(`q${i}`, { paths: ['x.md'] })
	for (let i = 0; i < 40; i++) await tick(2000)
	await ask('new', { paths: ['x.md'] })
	for (let i = 0; i < 12; i++) await tick()
	expect((await answer('new'))!.done).toBe(true)
})

test('nothing is written through a link, and a folder that is one is left alone', async () => {
	at = () => synced()
	const outside = await fs.mkdtemp(join(tmpdir(), 'oxidian-outside-'))
	try {
		await fs.writeFile(join(outside, 'precious.txt'), 'precious')
		await fs.mkdir(folder(), { recursive: true })
		// A link to a file needs a right on Windows that not everybody has; one to a folder doesn't.
		const linked = await fs.symlink(join(outside, 'precious.txt'), join(folder(), 'q1.answer.json.part')).then(
			() => true,
			() => false
		)
		if (process.platform !== 'win32') expect(linked).toBe(true)
		await ask('q1', { paths: ['x.md'] })
		await tick()
		await tick()
		expect((await answer('q1'))!.done).toBe(true)
		expect(await fs.readFile(join(outside, 'precious.txt'), 'utf8')).toBe('precious')

		await fs.rm(folder(), { recursive: true })
		await fs.writeFile(join(outside, 'q2.ask.json'), '{"paths":["x.md"]}')
		await fs.writeFile(join(outside, 'left.answer.json'), 'precious')
		await fs.symlink(outside, folder(), 'junction')
		await tick(5000)
		await tick()
		expect((await fs.readdir(outside)).sort()).toEqual(['left.answer.json', 'precious.txt', 'q2.ask.json'])
	} finally {
		await fs.rm(outside, { recursive: true, force: true })
	}
})

test('a question that is too large is never read', async () => {
	await ask('big', `{"paths":["a.md"],"more":"${'x'.repeat(1024 * 1024)}"}`)
	await tick()
	expect((await answer('big'))!.error).toBe('bad-ask')
})

test('a reader never finds half an answer', async () => {
	const real = ports()
	const written: string[] = []
	asks = new Asks({ ...real, disk: { ...real.disk, write: (path, text) => (written.push(path), real.disk.write(path, text)) } })
	at = () => synced()
	await ask('q1', { paths: ['a.md'] })
	await tick()
	expect(new Set(written)).toEqual(new Set([`${ASK_FOLDER}/q1.answer.json.part`]))
	expect((await fs.readdir(folder())).sort()).toEqual(['q1.answer.json', 'q1.ask.json'])
})

test('whether an AI access gets it: only when asked, with why none does, and nothing where it is not known', async () => {
	const says: Record<string, AgentsGet> = { 'a.md': true, 'b.md': 'no-folder', 'c.md': 'private', 'd.md': 'hidden', 'e.md': 'new', 'f.md': 'not-there', 'Work/': 'private' }
	gets = ({ path }) => says[path]
	at = (path) => (path === 'f.md' ? { state: 'missing' } : synced())
	await fs.mkdir(join(vault, 'Work'))
	await ask('plain', { paths: ['a.md'] })
	await tick()
	expect((await answer('plain'))!.files).toEqual({ 'a.md': synced() })
	expect(askedOfAgents).toEqual([])

	await ask('q1', { paths: ['a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'Work/', 'old.md', '../x'], agents: true })
	await tick()
	// All settled without a look at everything: none is had for this.
	expect(looks).toBe(0)
	expect((await answer('q1'))!).toEqual({
		version: 1,
		at: expect.any(Number) as unknown as number,
		done: true,
		files: {
			'a.md': { ...synced(), agents: true },
			'b.md': { ...synced(), agents: false, agentsWhy: 'no-folder' },
			'c.md': { ...synced(), agents: false, agentsWhy: 'private' },
			'd.md': { ...synced(), agents: false, agentsWhy: 'hidden' },
			'e.md': { ...synced(), agents: false, agentsWhy: 'new' },
			'Work/': { state: 'folder', agents: false, agentsWhy: 'private' },
			// (As from a server that doesn't know the question: neither yes nor no.)
			'old.md': synced(),
			'../x': { state: 'refused', reason: 'bad-path' }
		}
	} as Answer)
	expect(askedOfAgents).toHaveLength(1)
	expect(askedOfAgents[0].map((a) => [a.path, a.folder])).toContainEqual(['Work/', true])
	expect(seen).toEqual([])
})

test('until all is settled nothing is said of AI accesses; with sync off neither', async () => {
	await ask('q1', { paths: ['a.md', 'f.md'], agents: true, others: true })
	at = (path) => (path === 'a.md' ? synced() : { state: 'waiting' })
	await tick()
	expect((await answer('q1'))!).toMatchObject({ done: false })
	expect((await answer('q1'))!.files!['a.md']).toEqual({ ...synced(), others: 'unknown' })
	gets = ({ path }) => (path === 'a.md' ? true : 'not-there')
	at = (path) => (path === 'a.md' ? synced() : { state: 'missing' })
	await tick()
	await tick()
	expect((await answer('q1'))!).toMatchObject({ done: true, files: { 'a.md': { others: false, agents: true }, 'f.md': { state: 'missing', agents: false, agentsWhy: 'not-there' } } })
	// (One request for both, after the one that asked whether somebody sees what had settled.)
	expect([askedOfBoth.length, askedOfAgents.length, seen.length]).toEqual([1, 0, 1])

	on = false
	await ask('q2', { paths: ['a.md'], agents: true })
	await tick()
	expect((await answer('q2'))!.files).toEqual({ 'a.md': { state: 'unknown', reason: 'sync-off' } })
})

test('whether others see it: only when asked, and that nobody does once all paths have settled, in one go', async () => {
	at = (path) => (path === 'there.md' ? synced() : { state: 'waiting' })
	await fs.mkdir(join(vault, 'Work'))
	await ask('plain', { paths: ['there.md'] })
	await tick()
	expect((await answer('plain'))!.files).toEqual({ 'there.md': synced() })
	expect(seen).toEqual([])

	others = ({ path }) => (path === 'Work' ? true : path === 'there.md' ? false : undefined)
	await ask('q1', { paths: ['there.md', 'Work', 'New/', 'gone.md', 'film.mp4', '../x'], others: true })
	await tick()
	expect((await answer('q1'))!).toMatchObject({
		done: false,
		files: { 'there.md': { state: 'synced', others: 'unknown' }, Work: { state: 'folder', others: 'unknown' } }
	})
	expect(seen).toEqual([[{ path: 'there.md', folder: false }]])
	at = (path) => (path === 'gone.md' ? { state: 'missing' } : { state: 'refused', reason: 'too-large' })
	await tick()
	await tick()
	expect(looks).toBe(1)
	expect((await answer('q1'))!).toMatchObject({
		done: true,
		files: {
			'there.md': { state: 'synced', hash: 'h', others: false },
			Work: { state: 'folder', others: true },
			'New/': { state: 'missing', others: 'unknown' },
			'gone.md': { state: 'missing', others: 'unknown' },
			'film.mp4': { state: 'refused', reason: 'too-large', others: 'unknown' },
			'../x': { state: 'refused', reason: 'bad-path', others: 'unknown' }
		}
	})
	expect(seen.slice(1)).toEqual([
		[
			{ path: 'there.md', folder: false },
			{ path: 'Work', folder: true },
			{ path: 'New/', folder: true },
			{ path: 'gone.md', folder: false },
			{ path: 'film.mp4', folder: false }
		]
	])
})

test('that somebody else sees a file is said as soon as that file is there, without a look, and once more with the last word', async () => {
	others = ({ path }) => path !== 'mine.md'
	let isThere = false
	at = (path) => (path === 'film.mp4' && !isThere ? { state: 'waiting' } : synced())
	await ask('all', { paths: ['a.md', 'b.md'], others: true })
	await tick()
	expect([looks, (await answer('all'))!]).toMatchObject([0, { done: true, files: { 'a.md': { others: true }, 'b.md': { others: true } } }])

	let done!: () => void
	held = new Promise((resolve) => (done = resolve))
	await ask('q1', { paths: ['a.md', 'film.mp4', 'mine.md'], others: true })
	for (let i = 0; i < 3; i++) {
		await tick(5000)
		expect((await answer('q1'))!).toMatchObject({ done: false, files: { 'a.md': { ...synced(), others: true }, 'film.mp4': { state: 'waiting', others: 'unknown' }, 'mine.md': { ...synced(), others: 'unknown' } } })
	}
	// (Asked about it once, not at each turn.)
	expect(seen.slice(1).map((asked) => asked.map(({ path }) => path))).toEqual([['a.md', 'mine.md']])
	others = () => false
	isThere = true
	done()
	await held
	await tick()
	expect((await answer('q1'))!).toMatchObject({ done: true, files: { 'a.md': { others: false }, 'film.mp4': { others: false }, 'mine.md': { others: false } } })
	expect(looks).toBe(1)
})

test('while something of this device waits it is not known that nobody sees a file, and that is not the last word', async () => {
	await fs.mkdir(join(vault, 'Journal'))
	// (As the engine says it: only "nobody" is taken back.)
	let waits = true
	others = ({ path }) => path === 'open.md' || (waits ? 'unknown' : false)
	at = () => synced()
	await ask('q1', { paths: ['Journal/', 'mine.md', 'open.md'], others: true })
	const from = later
	while (later - from < 90_000) {
		await tick(5000)
		const said = (await answer('q1'))!
		expect([said.done, said.files!['Journal/'].others, said.files!['mine.md'].others]).toEqual([false, 'unknown', 'unknown'])
	}
	// All is said but for what waits; and what somebody saw is asked about each time.
	expect((await answer('q1'))!).toMatchObject({ looked: true, files: { 'open.md': { others: true } } })
	others = () => 'unknown'
	await tick(16_000)
	expect((await answer('q1'))!.files!['open.md'].others).toBe('unknown')
	others = ({ path }) => path === 'open.md' || (waits ? 'unknown' : false)
	// Another look at everything would say no more.
	expect(looks).toBe(1)
	waits = false
	expect(await untilDone('q1')).toBeLessThan(25_000)
	expect((await answer('q1'))!.files).toMatchObject({ 'Journal/': { others: false }, 'mine.md': { others: false }, 'open.md': { others: true } })
	expect((await answer('q1'))!.looked).toBeUndefined()
	expect(looks).toBe(1)
})

test('while something waits, that somebody sees a folder stands as long as the server says it; and nothing said before is the last word once sync is off', async () => {
	await fs.mkdir(join(vault, 'Open'))
	at = (path) => (path === 'film.mp4' ? { state: 'waiting' } : synced())
	others = ({ path }) => path !== 'mine.md' || 'unknown'
	await ask('q1', { paths: ['Open/', 'a.md', 'mine.md'], others: true })
	await ask('q2', { paths: ['a.md', 'film.mp4'], others: true })
	const said: unknown[] = []
	for (let i = 0; i < 18; i++) {
		await tick(5000)
		const { looked, files } = (await answer('q1'))!
		if (looked) said.push(files!['Open/'].others)
	}
	expect(said.length).toBeGreaterThan(10)
	expect(new Set(said)).toEqual(new Set([true]))
	expect((await answer('q2'))!.files!['a.md'].others).toBe(true)
	on = false
	await untilDone('q2')
	expect((await answer('q2'))!.files!['a.md'].others).toBe('unknown')
})

test('many paths in one question cost no more than one', async () => {
	const costs: number[][] = []
	for (const paths of [HUNDRED.slice(0, 1), HUNDRED]) {
		let requests = 0
		const real = ports()
		const engine = real.engine()!
		asks = new Asks({ ...real, engine: () => ({ ...engine, atServer: (...asked) => (requests++, engine.atServer(...asked)) }) })
		at = () => synced()
		const before = [looks, seen.length]
		await ask(`q${paths.length}`, { paths, others: true })
		await untilDone(`q${paths.length}`)
		costs.push([looks - before[0], requests, seen.length - before[1]])
		await fs.rm(join(folder(), `q${paths.length}.ask.json`))
	}
	expect(costs).toEqual([
		[0, 1, 1],
		[0, 1, 1]
	])
})

test('through a link nobody can say who sees it', async () => {
	await fs.mkdir(join(vault, 'Work/Deep'), { recursive: true })
	await fs.mkdir(join(vault, 'Journal'))
	await fs.symlink(join(vault, 'Work'), join(vault, 'Journal/pub'), 'junction')
	await fs.writeFile(join(vault, 'Work/a.md'), 'x')
	// One to a file that isn't there needs a right on Windows that not everybody has.
	const nowhere = await fs.symlink('../Work/x.md', join(vault, 'Journal/x.md')).then(
		() => true,
		() => false
	)
	if (process.platform !== 'win32') expect(nowhere).toBe(true)
	at = (path) => (path.endsWith('a.md') ? synced() : { state: 'missing' })
	await ask('q1', {
		paths: ['Journal/', 'Journal/new/deep.md', 'Journal/pub/', 'Journal/pub/a.md', 'Journal/pub/Deep/', 'Journal/pub/New/b.md', 'Journal/x.md', 'Work/a.md'],
		others: true
	})
	await tick()
	await tick()
	const files = (await answer('q1'))!.files!
	expect(Object.fromEntries(Object.entries(files).map(([path, is]) => [path, is.others]))).toEqual({
		'Journal/': false,
		'Journal/new/deep.md': false,
		'Journal/pub/': 'unknown',
		'Journal/pub/a.md': 'unknown',
		'Journal/pub/Deep/': 'unknown',
		'Journal/pub/New/b.md': 'unknown',
		'Journal/x.md': nowhere ? 'unknown' : false,
		'Work/a.md': false
	})
})

test('a name spelled otherwise than on the disk, or than Obsidian spells it: unknown who sees it', async () => {
	const apart = 'Ha\u030andbog'
	await fs.mkdir(join(vault, apart))
	await fs.mkdir(join(vault, 'Journal'))
	const sameCase = await fs.stat(join(vault, 'JOURNAL')).then(
		() => true,
		() => false
	)
	at = () => ({ state: 'missing' })
	await ask('q1', { paths: [`${apart}/`, `${apart}/new.md`, 'Journal/', 'JOURNAL/', 'JOURNAL/new.md'], others: true })
	for (let i = 0; i < 3; i++) await tick()
	expect(Object.values((await answer('q1'))!.files!).map((is) => is.others)).toEqual(['unknown', 'unknown', false, ...(sameCase ? ['unknown', 'unknown'] : [false, false])] as OthersSee[])
})

test('a name that Windows changes is not itself there', async () => {
	const disk = askDisk(fs, vault)
	const other = process.platform !== 'win32'
	for (const path of ['Shared.', 'Shared /x.md', 'Shared./x.md', 'x.md:more']) expect([path, await disk.isItself(path)]).toEqual([path, other])
	for (const path of ['Shared', '.scratch/x.md', 'a.b/c d.md']) expect([path, await disk.isItself(path)]).toEqual([path, true])
})

test('that nobody else sees a folder is said at once, also while sync has not got through a look at everything', async () => {
	await fs.mkdir(join(vault, 'Journal'))
	held = new Promise(() => {})
	at = () => ({ state: 'waiting' })
	await ask('other', { paths: ['film.mp4'] })
	await tick()
	await ask('q1', { paths: ['Journal/', 'Journal/2027/'], others: true })
	expect(await untilDone('q1')).toBeLessThan(3000)
	expect((await answer('q1'))!.files).toEqual({ 'Journal/': { state: 'folder', others: false }, 'Journal/2027/': { state: 'missing', others: false } })
	// With what an AI access gets there, too.
	await ask('q2', { paths: ['Journal/'], others: true, agents: true })
	expect(await untilDone('q2')).toBeLessThan(3000)
	expect((await answer('q2'))!.files).toEqual({ 'Journal/': { state: 'folder', others: false, agents: true } })
	expect(looks).toBe(1)
	// Not where one of the files hasn't settled: who sees that is another question.
	await ask('q3', { paths: ['Journal/', 'film.mp4'], others: true })
	await tick(5000)
	expect((await answer('q3'))!).toMatchObject({ done: false, files: { 'Journal/': { others: 'unknown' } } })
})

test('while a look at everything takes long, the server is asked about a folder that somebody sees, or may see, once and not at every turn', async () => {
	for (const says of [true, undefined, 'unknown'] as const) {
		others = () => says
		await fs.mkdir(join(vault, `Work ${says}`))
		held = new Promise(() => {})
		began = Date.now()
		later = 0
		asks = new Asks(ports())
		const before = seen.length
		await ask(`q${says}`, { paths: [`Work ${says}/`], others: true })
		const from = later
		while (later - from < 5 * 60_000) await tick()
		expect((await answer(`q${says}`))!.done).toBe(false)
		// (Unknown for this device's own sake alone: that may be over any moment.)
		if (says === 'unknown') expect(seen.length - before).toBeLessThan(25)
		else expect(seen.length - before).toBe(1)
		await fs.rm(join(folder(), `q${says}.ask.json`))
	}
})

test('that somebody sees a folder is said right after a look at everything, and never after an old one', async () => {
	others = () => true
	await fs.mkdir(join(vault, 'Work'))
	let look!: () => void
	held = new Promise((resolve) => (look = resolve))
	await ask('q1', { paths: ['Work/'], others: true })
	for (let i = 0; i < 3; i++) await tick()
	expect((await answer('q1'))!).toMatchObject({ done: false, files: { 'Work/': { state: 'folder', others: 'unknown' } } })
	expect(looks).toBe(1)
	look()
	await Bun.sleep(1)
	// The next turn comes late: the look is an old one by then.
	held = Promise.resolve()
	await tick(60_000)
	expect([looks, (await answer('q1'))!.done]).toEqual([2, false])
	await Bun.sleep(1)
	await tick()
	expect((await answer('q1'))!).toMatchObject({ done: true, files: { 'Work/': { state: 'folder', others: true } } })

	on = false
	await ask('q2', { paths: ['Work/'], others: true })
	await tick()
	expect((await answer('q2'))!).toMatchObject({ done: true, files: { 'Work/': { state: 'unknown', reason: 'sync-off', others: 'unknown' } } })
})

test('100 files that are slow to read: one reading, and no rest in between', async () => {
	at = () => synced()
	readTakes = () => 300
	lookTakes = 6000
	await ask('q1', { paths: HUNDRED, others: true })
	expect(await untilDone('q1')).toBeLessThan(30_000 + 6000 + 5000)
	expect([reads.length, looks]).toEqual([100, 0])
	expect(Object.values((await answer('q1'))!.files!)).toEqual(HUNDRED.map(() => ({ ...synced(), others: false })))
})

test('folders that the disk is slow to tell of: nothing was read, so nothing rests, and one look is enough', async () => {
	others = () => true
	const real = ports()
	asks = new Asks({ ...real, disk: { ...real.disk, isFolder: async () => ((later += 150), true) } })
	lookTakes = 10_000
	await ask('q1', { paths: HUNDRED.map((path) => `${path}/`), others: true })
	expect(await untilDone('q1')).toBeLessThan(15_000 + 10_000 + 5000)
	expect(looks).toBe(1)
})

test('of many files a few had yet to go: only those are read again, and only they rest', async () => {
	const changed = new Set(HUNDRED.slice(0, 5))
	at = (path) => (changed.has(path) && !looks ? { state: 'waiting' } : synced())
	readTakes = () => 300
	lookTakes = 4000
	await ask('q1', { paths: HUNDRED, others: true })
	// (Five times the 1.5 s that reading the five took.)
	expect(await untilDone('q1')).toBeLessThan(30_000 + 7500 + 1500 + 5000)
	expect([reads.length, looks]).toEqual([105, 1])
})

test('files that somebody else asked about hold up no question about others', async () => {
	at = () => synced()
	readTakes = (path) => (path === 'film.mp4' ? 60_000 : 10)
	await ask('film', { paths: ['film.mp4'] })
	await untilDone('film')
	await ask('q1', { paths: ['a.md'], others: true })
	expect(await untilDone('q1')).toBeLessThan(5000)
})

test('a large file that is not there yet is read again only after a long rest, by one question or by many', async () => {
	readTakes = () => 20_000
	const from = later
	for (let i = 0; later - from < 9 * 60_000; i++) {
		await ask(`q${i}`, { paths: ['film.mp4'] })
		const now = new Date(began + later)
		await fs.utimes(join(folder(), `q${i}.ask.json`), now, now)
		if (i > 1) await fs.rm(join(folder(), `q${i - 1}.ask.json`))
		await tick(15_000)
	}
	expect(reads.length).toBeGreaterThan(2)
	expect((reads.length * 20_000) / (later - from)).toBeLessThan(0.2)
})

test('many files that are asked about while offline rest together, not each by itself', async () => {
	at = () => ({ state: 'unknown', reason: 'offline' })
	readTakes = () => 300
	await ask('q1', { paths: HUNDRED })
	const from = later
	while (later - from < 9 * 60_000) await tick(15_000)
	expect(reads.length).toBeGreaterThan(200)
	expect((reads.length * 300) / (later - from)).toBeLessThan(0.25)
})

test('that somebody sees a folder is never said on a look older than 20 seconds, however long reading takes after it', async () => {
	const ages: number[] = []
	others = ({ path }) => (ages.push(later - lookEnded), path === 'Open/')
	await fs.mkdir(join(vault, 'Open'))
	at = () => (looks ? synced() : { state: 'waiting' })
	// Not read before they were sent; then for longer than a look holds.
	readTakes = () => (looks ? 300 : 0)
	lookTakes = 6000
	await ask('q1', { paths: ['Open/', ...HUNDRED], others: true })
	expect(await untilDone('q1')).toBeLessThan(6000 + 30_000 + 6000 + 5000)
	expect([reads.length, looks]).toEqual([100, 2])
	// (The last time that the server was asked. Before that it was to say who does see them.)
	expect(ages.at(-1)).toBeLessThanOrEqual(20_000)
})

/** Holds the reading of a file until it's let go. */
function holdAt(held: string): { reached: Promise<void>; go(): void } {
	let reach!: () => void
	let go!: () => void
	const reached = new Promise<void>((resolve) => (reach = resolve))
	const gone = new Promise<void>((resolve) => (go = resolve))
	reading = (path) => (path === held ? (reach(), gone) : undefined)
	return { reached, go }
}

test('a question about one file does not wait until a large one is through', async () => {
	at = () => synced()
	readTakes = () => 300
	const hold = holdAt(HUNDRED[10])
	await ask('many', { paths: HUNDRED })
	const large = tick()
	await hold.reached
	await ask('one', { paths: ['a.md'] })
	const small = tick()
	await until(waitsForTurn)
	hold.go()
	await small
	expect((await answer('one'))!.done).toBe(true)
	expect(reads.indexOf('a.md')).toBeLessThanOrEqual(13)
	await large
	expect((await answer('many'))!.done).toBe(true)
	expect(reads.length).toBe(101)
})

/** Whether a question was taken in. */
const asksOf = (id: string) => (asks as unknown as { asked: Map<string, unknown> }).asked.has(id)

/** Whether a question that was taken in waits until another lets go of the disk. */
const waitsForTurn = () => (asks as unknown as { turns: { waiting: unknown[] } }).turns.waiting.length > 0

test('two large questions share the disk, and neither is held up for good by smaller ones', async () => {
	at = () => synced()
	readTakes = () => 300
	const hold = holdAt('Work/0.md')
	await ask('q1', { paths: HUNDRED })
	const first = tick()
	await hold.reached
	await ask('q2', { paths: HUNDRED.map((path) => path.replace('Work', 'Other')) })
	const second = tick()
	await until(() => asksOf('q2'))
	hold.go()
	await Promise.all([first, second])
	// One after the other by portions of two files, and not by whole questions.
	const half = reads.slice(0, 100)
	expect(half.filter((path) => path.startsWith('Work/')).length).toBeGreaterThan(40)
	expect(half.filter((path) => path.startsWith('Other/')).length).toBeGreaterThan(40)
})

test('a long reading says how many files it has looked at, and what it found of them so far, in few requests', async () => {
	await ask('before', { paths: ['a.md'] })
	await tick()
	expect(looks).toBe(1)
	await fs.rm(join(folder(), 'before.ask.json'))
	at = (path) => (path === HUNDRED[1] ? { state: 'waiting' } : path === HUNDRED[2] ? { state: 'refused', reason: 'too-large' } : synced())
	readTakes = () => 300
	const hold = holdAt(HUNDRED[50])
	await ask('q1', { paths: HUNDRED })
	const large = tick()
	await hold.reached
	await tick(0)
	const said = (await answer('q1'))!
	expect(said.done).toBe(false)
	// (Asked after some 1, 3 and 7 s of reading: with 300 ms each, 25 or so by then.)
	expect(said.checked).toBeGreaterThan(15)
	expect(said.checked).toBeLessThan(50)
	expect(Object.values(said.files!).filter((file) => file.state === 'synced').length).toBe(said.checked! - 2)
	// Not yet: that it's refused may be from before a look at everything.
	expect([said.files![HUNDRED[1]].state, said.files![HUNDRED[2]].state, said.files![HUNDRED[99]].state]).toEqual(['waiting', 'waiting', 'waiting'])
	hold.go()
	await large
	expect((await answer('q1'))!).toMatchObject({ done: false, checked: 100 })
	at = () => synced()
	await untilDone('q1')
	expect((await answer('q1'))!.checked).toBeUndefined()
})

test('a question taken back is not read for any more', async () => {
	at = () => synced()
	readTakes = () => 300
	const hold = holdAt(HUNDRED[10])
	await ask('q1', { paths: HUNDRED })
	const large = tick()
	await hold.reached
	await fs.rm(join(folder(), 'q1.ask.json'))
	await tick(0)
	hold.go()
	await large
	expect(reads.length).toBe(11)
	expect(await answer('q1')).toBeNull()
})

test('files that settled and were quick to read are read at once for the next question; and one that waits holds up none that was never read', async () => {
	at = (path) => (path === 'film.mp4' ? { state: 'waiting' } : synced())
	readTakes = (path) => (path === 'film.mp4' ? 20_000 : 40)
	await ask('q1', { paths: HUNDRED })
	await untilDone('q1')
	await ask('q2', { paths: HUNDRED })
	expect(await untilDone('q2')).toBeLessThan(1000 + 100 * 40 + 1000)
	expect(reads.length).toBe(200)

	await ask('film', { paths: ['film.mp4'] })
	await tick()
	const from = later
	await ask('q3', { paths: ['film.mp4', 'new.md'] })
	await tick()
	expect((await answer('q3'))!).toMatchObject({ done: false, checked: 1, files: { 'film.mp4': { state: 'waiting' }, 'new.md': synced() } })
	expect(later - from).toBeLessThan(3000)
	expect(reads.filter((path) => path === 'film.mp4').length).toBe(1)
})

test('what was found before a look had ended does not count by that look', async () => {
	let done!: () => void
	held = new Promise((resolve) => (done = resolve))
	await written('b.mp4')
	await ask('q1', { paths: ['a.md'] })
	await tick()
	expect(looks).toBe(1)
	// Refused when it was looked at; by the time the look is over it's another matter.
	let say!: (is: AtServer) => void
	at = (path) => (path === 'b.mp4' ? new Promise((resolve) => (say = resolve)) : { state: 'waiting' })
	await ask('q2', { paths: ['b.mp4'] })
	const turn = tick()
	await until(() => say)
	const refuse = say
	done()
	await until(() => lookEnded > 0)
	at = () => ({ state: 'refused', reason: 'too-large' })
	later += 1
	refuse({ state: 'refused', reason: 'too-large' })
	await turn
	expect((await answer('q2'))!).toMatchObject({ done: false, files: { 'b.mp4': { state: 'waiting' } } })
})

onceTimesAreKept('a file has a sign to be known by only once it was left alone for a while, and another one after each write, also with its old time and size', async () => {
	await ask('q1', { paths: ['a.md'] })
	await tick()
	const { sign } = alongs[0]
	const file = join(vault, 'a.md')
	expect(await sign('a.md')).toBeNull()
	await fs.writeFile(file, 'one')
	// (In whole milliseconds, so that it can be set again.)
	const mtime = new Date(began - 60_000)
	await fs.utimes(file, mtime, mtime)
	later = Date.now() - began
	expect(await sign('a.md')).toBeNull()
	later += 5000
	const before = await sign('a.md')
	expect(before).toBeString()
	expect(await sign('a.md')).toBe(before)

	await Bun.sleep(20)
	await fs.writeFile(file, 'two')
	await fs.utimes(file, mtime, mtime)
	// Its time is an old one, and it was only just written.
	later = Date.now() - began
	expect(await sign('a.md')).toBeNull()
	later += 5000
	const after = await sign('a.md')
	expect(after).toBeString()
	expect(after).not.toBe(before)

	// Another file under its name, and a clock that runs behind the file's.
	await fs.writeFile(join(vault, 'b.md'), 'two')
	await fs.utimes(join(vault, 'b.md'), mtime, mtime)
	await fs.rename(join(vault, 'b.md'), file)
	expect(await sign('a.md')).not.toBe(after)
	later -= 60_000
	expect(await sign('a.md')).toBeNull()
	await fs.mkdir(join(vault, 'Folder'))
	expect(await sign('Folder')).toBeNull()

	for (const name of ['Cafe\u0301.md', 'Caf\u00e9.md', 'a\u00a0b.md', 'a\u202fb.md']) await fs.writeFile(join(vault, name), 'one')
	later = Date.now() - began + 5000
	expect([await sign('Cafe\u0301.md'), typeof (await sign('Caf\u00e9.md')), await sign('a\u00a0b.md'), await sign('a\u202fb.md')]).toEqual([null, 'string', null, null])
})

test('a large file that settled rests before it is read for the next question', async () => {
	at = () => synced()
	readTakes = () => 20_000
	await ask('q1', { paths: ['film.mp4'] })
	await untilDone('q1')
	await ask('q2', { paths: ['film.mp4'] })
	for (let i = 0; i < 6; i++) await tick(15_000)
	expect(reads.length).toBe(1)
	await tick(15_000)
	expect([reads.length, (await answer('q2'))!.done]).toEqual([2, true])
})

/** The disk through a node whose files have the times this gives them, on a disk of that kind. `other`: a file on another one. */
function diskWith(times: (at: Stats) => number, kind = 0xef53, other = '') {
	const lstat = async (path: string) => {
		const at = await fs.lstat(path)
		return new Proxy(at, { get: (of, key) => (key === 'ctimeMs' ? times(at) : key === 'dev' && other && path.endsWith(other) ? at.dev + 1 : typeof of[key as keyof Stats] === 'function' ? (of[key as keyof Stats] as () => unknown).bind(of) : of[key as keyof Stats]) })
	}
	return askDisk({ ...fs, lstat, statfs: async () => ({ type: kind }) } as unknown as typeof fs, vault)
}

onceTimesAreKept('a disk that keeps no time of its own gives none, however it tells it; and a try of it leaves nothing behind', async () => {
	await fs.mkdir(folder(), { recursive: true })
	await fs.writeFile(join(vault, 'a.md'), 'one')
	// One that tells the time programs set, and one that always tells the same.
	expect(await diskWith((at) => at.mtimeMs).times('a.md')).toBeNull()
	expect(await diskWith(() => 1_240_428_288_000).times('a.md')).toBeNull()
	expect(await diskWith(() => 0).times('a.md')).toBeNull()
	const at = await fs.stat(join(vault, 'a.md'))
	expect(await diskWith((at) => at.ctimeMs).times('a.md')).toEqual({ size: 3, mtime: at.mtimeMs, changed: at.ctimeMs, id: String(at.ino) })
	expect(await diskWith((at) => at.ctimeMs, undefined, 'a.md').times('a.md')).toBeNull()
	// Another Obsidian makes its own file there just then: that one is new.
	const racing = askDisk({ ...fs, statfs: async () => ({ type: 0xef53 }), utimes: async () => {} } as unknown as typeof fs, vault)
	expect(await racing.times('a.md')).toBeNull()
	// One that keeps its own time only until it's read from the disk again.
	if (process.platform === 'linux') expect(await diskWith((at) => at.ctimeMs, 0x2011bab0).times('a.md')).toBeNull()
	expect(await fs.readdir(folder())).toEqual([])
})

onceTimesAreKept('a large file has no sign', async () => {
	await ask('q1', { paths: ['a.md'] })
	await tick()
	for (const [name, size] of [
		['small.bin', 256 * 1024],
		['large.bin', 256 * 1024 + 1]
	] as const)
		await fs.writeFile(join(vault, name), new Uint8Array(size))
	later = Date.now() - began + 5000
	expect([typeof (await alongs[0].sign('small.bin')), await alongs[0].sign('large.bin')]).toEqual(['string', null])
})

test('what is known needs no rest, also in the middle of a long reading, and is forgotten after ten minutes', async () => {
	readTakes = () => 300
	keeps = true
	await ask('q1', { paths: HUNDRED })
	await tick()
	const from = later
	at = () => synced()
	expect(await untilDone('q1')).toBeLessThan(5000)
	expect([reads.length, later - from < 5000]).toEqual([100, true])

	const hold = holdAt('b/20.md')
	at = () => ({ state: 'waiting' })
	readTakes = (path) => (path === 'b/0.md' ? 60_000 : 300)
	await ask('q2', { paths: Array.from({ length: 100 }, (_, i) => `b/${i}.md`) })
	const large = tick()
	await hold.reached
	await ask('one', { paths: ['b/0.md'] })
	let read: number | undefined
	at = (path) => {
		if (path === 'b/0.md') read ??= reads.length
		return synced()
	}
	const small = tick()
	await until(waitsForTurn)
	hold.go()
	await small
	expect((await answer('one'))!.done).toBe(true)
	expect(read).toBeLessThan(100 + 30)
	await large

	await tick(11 * 60_000)
	expect(alongs[0].reads.size).toBe(0)
})

/** Questions that came all at once, once pace is slow: only one request goes at a turn, and the next some seconds later. */
async function slowPace(): Promise<void> {
	at = () => synced()
	for (let i = 0; i < 20; i++) {
		await ask(`before${i}`, { paths: [`${i}/`], others: true })
		await tick()
		await fs.rm(join(folder(), `before${i}.ask.json`))
	}
	// (Until the next one may go.)
	await tick(5000)
	seen = []
	alongs = []
}

test('small questions that come together have one request, each with its own answer, and do not wait for one another', async () => {
	await slowPace()
	at = (path) => (path === '3.md' ? { state: 'waiting' } : synced(path))
	others = ({ path }) => path === '4/' || false
	await fs.mkdir(join(vault, '4'))
	for (let i = 0; i < 10; i++) {
		await ask(`folder${i}`, { paths: [`${i}/`], others: true })
		await ask(`file${i}`, { paths: [`${i}.md`, 'all.md'] })
	}
	await tick()
	await tick(3000)
	expect(alongs.length).toBeLessThanOrEqual(2)
	expect(seen.map((asked) => asked.length)).toEqual([10])
	for (let i = 0; i < 10; i++) {
		expect([i, (await answer(`folder${i}`))!]).toMatchObject([i, { done: true, files: { [`${i}/`]: i === 4 ? { state: 'folder', others: true } : { state: 'missing', others: false } } }])
		expect((await answer(`file${i}`))!).toMatchObject({ done: i !== 3 })
		expect((await answer(`file${i}`))!.files).toEqual({ [`${i}.md`]: i === 3 ? { state: 'waiting' } : synced(`${i}.md`), 'all.md': synced('all.md') })
		expect(Object.keys((await answer(`folder${i}`))!.files!)).toEqual([`${i}/`])
	}
})

test('folders that somebody sees, or may see, are asked about together after a look as well; and while that takes long, no more often than each by itself', async () => {
	const names = ['Open', 'Maybe', 'More']
	for (const name of names) await fs.mkdir(join(vault, name))
	others = ({ path }) => (path === 'Maybe/' ? undefined : true)
	let look!: () => void
	held = new Promise((resolve) => (look = resolve))
	for (const agents of [false, true]) for (const name of names) await ask(`${name}${agents}`, { paths: [`${name}/`], others: true, agents })
	const from = later
	while (later - from < 5 * 60_000) await tick(5000)
	expect([seen.length, askedOfBoth.length, looks]).toEqual([1, 1, 1])
	look()
	await Bun.sleep(1)
	await tick()
	await tick()
	expect([seen.length, askedOfBoth.length]).toEqual([2, 2])
	for (const agents of [false, true])
		for (const name of names)
			expect([name, (await answer(`${name}${agents}`))!]).toMatchObject([name, { done: true, files: { [`${name}/`]: { state: 'folder', others: name === 'Maybe' ? 'unknown' : true, ...(agents ? { agents: true } : {}) } } }])
})

test('what an AI access gets in some folders is asked together too, and never by a question that did not ask', async () => {
	await slowPace()
	gets = ({ path }) => (path === '1/' ? 'private' : true)
	for (let i = 0; i < 4; i++) {
		await ask(`both${i}`, { paths: [`${i}/`], others: true, agents: true })
		await ask(`ai${i}`, { paths: [`${i}/`], agents: true })
		await ask(`who${i}`, { paths: [`${i}/`], others: true })
	}
	for (let i = 0; i < 4; i++) await tick(3000)
	expect([askedOfBoth.length, askedOfAgents.length, seen.length]).toEqual([1, 1, 1])
	expect((await answer('both1'))!).toMatchObject({ done: true })
	expect((await answer('both1'))!.files).toEqual({ '1/': { state: 'missing', others: false, agents: false, agentsWhy: 'private' } })
	expect((await answer('ai1'))!.files).toEqual({ '1/': { state: 'missing', agents: false, agentsWhy: 'private' } })
	expect((await answer('who1'))!.files).toEqual({ '1/': { state: 'missing', others: false } })
	expect((await answer('both2'))!.files).toEqual({ '2/': { state: 'missing', others: false, agents: true } })
})

test('a question about a large file, or about many, shares no request: small ones would wait until it is read', async () => {
	at = () => synced()
	readTakes = () => 1
	await fs.writeFile(join(vault, 'film.mp4'), new Uint8Array(1024 * 1024 + 1))
	const hold = holdAt('film.mp4')
	await ask('film', { paths: ['film.mp4'] })
	await ask('many', { paths: HUNDRED })
	for (const name of ['a', 'b']) await ask(name, { paths: [`${name}.md`] })
	const all = tick()
	await hold.reached
	hold.go()
	await all
	expect(alongs).toHaveLength(3)
	for (const name of ['film', 'many', 'a', 'b']) expect((await answer(name))!.done).toBe(true)
})

test('one question that cannot be looked into, whatever is wrong with it, stops no other', async () => {
	await fs.mkdir(join(vault, 'Dir'))
	const real = ports()
	// As with a name that is too long, or a folder that may not be looked into.
	const stat = (path: string) => (path.startsWith('bad') ? Promise.reject(new Error('EACCES')) : real.disk.stat(path))
	asks = new Asks({ ...real, disk: { ...real.disk, stat } })
	at = (path) => (path === 'bad.md' ? { state: 'unknown', reason: 'unreadable' } : path === 'bad also.md' ? { state: 'refused', reason: 'too-large' } : synced())
	const error = console.error
	console.error = () => {}
	try {
		// (That it's refused holds only by a look, and that needs the file's time.)
		await ask('look', { paths: ['waits.md'] })
		at = ((found) => (path: string) => (path === 'waits.md' && !looks ? { state: 'waiting' } : found(path)))(at)
		await tick()
		await ask('bad', { paths: ['bad.md'] })
		await ask('worse', { paths: ['bad also.md'] })
		await ask('good', { paths: ['good.md'] })
		await ask('dir', { paths: ['Dir/'], others: true })
		await tick()
	} finally {
		console.error = error
	}
	expect((await answer('bad'))!.files).toEqual({ 'bad.md': { state: 'unknown', reason: 'unreadable' } })
	expect([(await answer('good'))!.done, (await answer('dir'))!.done]).toEqual([true, true])
})

test('of questions that share a request, one that fails in the end takes nothing from the others', async () => {
	await fs.mkdir(folder(), { recursive: true })
	at = () => synced()
	await ask('look', { paths: ['waits.md'] })
	at = () => ({ state: looks ? 'missing' : 'waiting' })
	await tick()
	const real = ports()
	let isRead = false
	const disk = { ...real.disk, stat: (path: string) => (isRead && path === 'bad.md' ? Promise.reject(new Error('EACCES')) : real.disk.stat(path)) }
	;(asks as unknown as { ports: AskPorts }).ports.disk = disk
	at = () => ((isRead = true), { state: 'missing' })
	const error = console.error
	console.error = () => {}
	try {
		alongs = []
		for (const name of ['bad', 'good']) await ask(name, { paths: [`${name}.md`] })
		await tick()
	} finally {
		console.error = error
	}
	expect(alongs).toHaveLength(2)
	expect((await answer('good'))!).toMatchObject({ done: true, files: { 'good.md': { state: 'missing' } } })
})

test('folders share a request only as long as each is looked at as closely as by itself; the others have the next one', async () => {
	await slowPace()
	// (With those above them, 20 folders.)
	for (let i = 0; i < 10; i++) await ask(`q${i}`, { paths: [`Top ${i}/In/`], others: true })
	for (let i = 0; i < 3; i++) await tick(3000)
	expect(seen.map((asked) => asked.length)).toEqual([5, 5])
	for (let i = 0; i < 10; i++) expect((await answer(`q${i}`))!).toMatchObject({ done: true, files: { [`Top ${i}/In/`]: { others: false } } })
})

test('files share a request up to a number, and what is asked for the first time none with what is asked again', async () => {
	at = (path) => (path.startsWith('wait') ? { state: 'waiting' } : synced())
	for (let i = 0; i < 6; i++) await ask(`ten${i}`, { paths: Array.from({ length: 10 }, (_, n) => `${i}/${n}.md`) })
	let asked: number[] = []
	const real = ports()
	const engine = real.engine()!
	const counted: typeof engine.atServer = (paths, ...more) => (asked.push(paths.length), engine.atServer(paths, ...more))
	asks = new Asks({ ...real, engine: () => ({ ...engine, atServer: counted }) })
	await tick()
	expect(asked).toEqual([50, 10])

	await ask('waits', { paths: ['wait.md'] })
	await tick()
	asked = []
	await ask('new', { paths: ['new.md'] })
	await tick(5000)
	expect(asked).toEqual([1, 1])
})

test('a question taken back stops neither the reading nor the answer of those it shares with, and is asked about no more', async () => {
	at = () => synced()
	readTakes = () => 300
	const hold = holdAt('first.md')
	await ask('back', { paths: ['first.md', 'second.md'] })
	await ask('stays', { paths: ['third.md', 'fourth.md'] })
	const shared = tick()
	await hold.reached
	await fs.rm(join(folder(), 'back.ask.json'))
	await tick(0)
	hold.go()
	await shared
	expect(alongs).toHaveLength(1)
	expect((await answer('stays'))!).toMatchObject({ done: true, files: { 'third.md': synced(), 'fourth.md': synced() } })
	expect(await answer('back')).toBeNull()

	// By itself, taken back while it's looked for: nobody asks the server who sees it.
	await fs.mkdir(join(vault, 'Dir'))
	const real = ports()
	let [isAsked, go] = [false, () => {}]
	const held = new Promise<void>((resolve) => (go = resolve))
	asks = new Asks({ ...real, disk: { ...real.disk, isFolder: async () => ((isAsked = true), await held, true) } })
	await ask('gone', { paths: ['Dir/'], others: true })
	const alone = tick()
	await until(() => isAsked)
	await fs.rm(join(folder(), 'gone.ask.json'))
	await tick(0)
	go()
	await alone
	expect(seen).toEqual([])
})

test('what the server said before a look had ended is not the last word by that look, also when it was asked for several', async () => {
	for (const name of ['A', 'B']) await fs.mkdir(join(vault, name))
	let look = () => {}
	held = Promise.resolve()
	// A/ has had its look, and waits for something here; B/ is new, and somebody sees it.
	others = ({ path }) => (path === 'A/' ? 'unknown' : true)
	gets = () => true
	await ask('a', { paths: ['A/'], others: true, agents: true })
	await tick()
	await tick()
	expect((await answer('a'))!.looked).toBe(true)
	await tick(25_000)
	held = new Promise((resolve) => (look = resolve))
	await ask('b', { paths: ['B/'], others: true, agents: true })
	await tick()
	expect((await answer('b'))!.done).toBe(false)
	// Both are asked about again in one request. The look ends meanwhile, and B/ is Private by then.
	const internal = (asks as unknown as { asked: Map<string, { look: unknown; tries: number; next: number }> }).asked
	const [a, b] = [internal.get('a')!, internal.get('b')!]
	const real = ports()
	const engine = real.engine()!
	let isUnderWay = false
	const slow: typeof engine.othersAndAgents = async (paths) => {
		const says = await engine.othersAndAgents(paths)
		if (paths.length > 1 && !isUnderWay) {
			isUnderWay = true
			others = ({ path }) => (path === 'A/' ? 'unknown' : false)
			gets = () => 'private'
			look()
			await until(() => b.look)
		}
		return says
	}
	;(asks as unknown as { ports: AskPorts }).ports.engine = () => ({ ...engine, othersAndAgents: slow })
	a.next = b.next = 0
	await tick()
	expect(isUnderWay).toBe(true)
	await untilDone('b')
	expect((await answer('b'))!.files).toEqual({ 'B/': { state: 'folder', others: false, agents: false, agentsWhy: 'private' } })
})

test('what the server said of several folders is told at once: whoever had a look meanwhile asks again the next time, and holds up no other', async () => {
	for (const name of ['A', 'B0', 'B1', 'B2']) await fs.mkdir(join(vault, name))
	// B0 to B2 wait for a look, A comes while that is under way.
	let look!: () => void
	held = new Promise((resolve) => (look = resolve))
	others = () => 'unknown'
	for (const name of ['B0', 'B1', 'B2']) await ask(name, { paths: [`${name}/`], others: true })
	await tick()
	await tick()
	expect(looks).toBe(1)
	await ask('A', { paths: ['A/'], others: true })
	await tick()
	const { asked } = asks as unknown as { asked: Map<string, { look: unknown; next: number }> }
	for (const one of asked.values()) one.next = 0

	others = () => false
	seen = []
	/** What A/'s answer said when each request went. */
	const doneThen: boolean[] = []
	const real = ports()
	const engine = real.engine()!
	const slow: typeof engine.othersSee = async (paths) => {
		doneThen.push(!!(await answer('A'))?.done)
		const says = await engine.othersSee(paths)
		if (seen.length === 1) {
			look()
			await until(() => asked.get('B2')!.look)
		} else others = () => true
		return says
	}
	;(asks as unknown as { ports: AskPorts }).ports.engine = () => ({ ...engine, othersSee: slow })
	await tick()
	expect(seen.map((paths) => paths.map(({ path }) => path))).toEqual([['B0/', 'B1/', 'B2/', 'A/']])
	expect((await answer('A'))!).toMatchObject({ done: true, files: { 'A/': { others: false } } })
	await tick()
	// (In one request again, after A/ had its answer.)
	expect(seen.slice(1).map((paths) => paths.length)).toEqual([3])
	expect(doneThen).toEqual([false, true])
	for (const name of ['B0', 'B1', 'B2']) expect((await answer(name))!.done).toBe(true)
})

test('the answer to a question is not written once another one lies there by its name, also before that is taken in', async () => {
	let say!: (is: AtServer) => void
	at = () => new Promise((resolve) => (say = resolve))
	await ask('q', { paths: ['x.md'] })
	const first = tick()
	await until(() => say)
	await fs.rm(join(folder(), 'q.answer.json'), { force: true })
	await ask('q', { paths: ['x.md', 'y.md'] })
	say(synced('old'))
	await first
	expect(await answer('q')).toBeNull()
	at = () => synced('new')
	await tick()
	expect((await answer('q'))!).toMatchObject({ done: true, files: { 'x.md': synced('new'), 'y.md': synced('new') } })
})

test('a link shares no request: what it leads to may be large', async () => {
	at = () => synced()
	const real = ports()
	asks = new Asks({ ...real, disk: { ...real.disk, isItself: async (path) => path !== 'link.md' } })
	for (const name of ['link', 'a', 'b']) await ask(name, { paths: [`${name}.md`] })
	await tick()
	expect(alongs).toHaveLength(2)
})

test('an old answer is taken away before a question by its name is taken in, also one from before, and also when that fails at first', async () => {
	const old = JSON.stringify({ version: 1, at: 1, done: true, files: { 'x.md': synced('old') } })
	const real = ports()
	let fails = 1
	const remove = (path: string) => (path.endsWith('q.answer.json') && fails-- > 0 ? Promise.reject(new Error('EPERM')) : real.disk.remove(path))
	asks = new Asks({ ...real, disk: { ...real.disk, remove } })
	const error = console.error
	console.error = () => {}
	try {
		at = () => new Promise(() => {})
		await ask('q', { paths: ['x.md'] })
		await fs.writeFile(join(folder(), 'q.answer.json'), old)
		await tick()
		// Somebody was just reading it: the question isn't taken in yet.
		expect(asksOf('q')).toBe(false)
		void tick()
		await until(() => asksOf('q'))
	} finally {
		console.error = error
	}
	expect((await answer('q'))?.files?.['x.md'].state).not.toBe('synced')
})

test('who sees something is never asked twice at a time: the engine reads on in the log of the server for it, and two would take each other for older', async () => {
	await fs.writeFile(join(vault, 'film.mp4'), new Uint8Array(1024 * 1024 + 1))
	at = () => synced()
	readTakes = () => 600
	let [atOnce, most] = [0, 0]
	const real = ports()
	const engine = real.engine()!
	const once = <Of extends (...args: never[]) => Promise<unknown>>(ask: Of) => (async (...args: Parameters<Of>) => {
		most = Math.max(most, ++atOnce)
		await Bun.sleep(2)
		atOnce--
		return ask(...args)
	}) as Of
	asks = new Asks({ ...real, engine: () => ({ ...engine, othersSee: once(engine.othersSee), othersAndAgents: once(engine.othersAndAgents) }) })
	const turns: Promise<void>[] = []
	for (let i = 0; i < 6; i++) {
		await ask(`folder${i}`, { paths: [`${i}/`], others: true })
		await ask(`both${i}`, { paths: [`${i}/`], others: true, agents: true })
		await ask(`film${i}`, { paths: ['film.mp4', `${i}.md`], others: true })
		turns.push(tick())
		await Bun.sleep(1)
	}
	await Promise.all(turns)
	expect(seen.length + askedOfBoth.length).toBeGreaterThan(3)
	expect(most).toBe(1)
})

test('an answer that is just being written is no answer to the next question by its name', async () => {
	const real = ports()
	const did: string[] = []
	let go!: () => void
	const held = new Promise<void>((resolve) => (go = resolve))
	const rename = async (from: string, to: string) => {
		if (!did.includes('writes')) await (did.push('writes'), held)
		did.push('written')
		await real.disk.rename(from, to)
	}
	const remove = (path: string) => (path.endsWith('answer.json') && did.push('taken away'), real.disk.remove(path))
	asks = new Asks({ ...real, disk: { ...real.disk, rename, remove } })
	at = () => synced()
	await ask('q', { paths: ['x.md'] })
	const first = tick()
	await until(() => did.includes('writes'))
	await ask('q', { paths: ['another.md'] })
	const second = tick()
	await Bun.sleep(20)
	go()
	await Promise.all([first, second])
	// (The first time as the question is taken in: one from before may lie there.)
	expect(did.slice(0, 4)).toEqual(['taken away', 'writes', 'written', 'taken away'])
	await tick()
	expect(Object.keys((await answer('q'))!.files!)).toEqual(['another.md'])
})

test.skipIf(process.platform !== 'win32')('a drive in another computer gives no time: what is written there is told here only seconds later', async () => {
	await fs.mkdir(folder(), { recursive: true })
	await fs.writeFile(join(vault, 'a.md'), 'one')
	const there = askDisk({ ...fs, realpath: async () => '\\\\server\\share\\vault' } as unknown as typeof fs, vault)
	expect([await there.times('a.md'), typeof (await askDisk(fs, vault).times('a.md'))?.changed]).toEqual([null, 'number'])
})

test('one that fails gives the disk back', async () => {
	at = (path) => {
		if (path === 'bad.md') throw new Error('made up')
		return synced()
	}
	await ask('bad', { paths: ['bad.md'] })
	await ask('good', { paths: ['good.md'] })
	// (They share a request, and then no more.)
	await tick()
	await tick()
	expect((await answer('good'))!.done).toBe(true)
})

test('many large questions at once ask the server no more than their own reading takes', async () => {
	at = () => synced()
	readTakes = () => 300
	let requests = 0
	const real = ports()
	const engine = real.engine()!
	const counted: typeof engine.atServer = (paths, sha256, along) => (requests++, engine.atServer(paths, sha256, { ...along!, soFar: (is) => (requests++, along!.soFar(is)) }))
	asks = new Asks({ ...real, engine: () => ({ ...engine, atServer: counted }) })
	for (let i = 0; i < 10; i++) await ask(`q${i}`, { paths: HUNDRED.map((path) => `${i}/${path}`) })
	await tick()
	expect(reads.length).toBe(1000)
	// (30 s each: after 1, 3, 7, 15 and 23 s, and at the end.)
	expect(requests).toBeLessThanOrEqual(60)
})

test('while one of its files rests, a question does not go by a look that was before it', async () => {
	at = () => ({ state: 'waiting' })
	readTakes = (path) => (path === 'film.mp4' ? 20_000 : 0)
	await written('b.mp4')
	await ask('film', { paths: ['film.mp4'] })
	await tick()
	expect(looks).toBe(1)
	at = () => ({ state: 'refused', reason: 'too-large' })
	await ask('q1', { paths: ['film.mp4', 'b.mp4'] })
	await tick()
	expect((await answer('q1'))!.files).toEqual({ 'film.mp4': { state: 'waiting' }, 'b.mp4': { state: 'waiting' } })
})

test('a file rests by how long reading it took, not by how long others had their turn meanwhile', async () => {
	readTakes = (path) => (path === 'film.mp4' ? 10_000 : 100_000)
	for (const path of ['film.mp4', 'longer.mp4']) await fs.writeFile(join(vault, path), new Uint8Array(1024 * 1024 + 1))
	await ask('q1', { paths: ['film.mp4'] })
	await ask('q2', { paths: ['longer.mp4'] })
	await tick()
	expect(reads.sort()).toEqual(['film.mp4', 'longer.mp4'])
	for (let i = 0; i < 6; i++) await tick(15_000)
	expect(reads.filter((path) => path === 'film.mp4').length).toBe(2)
})

test('who has had least of the disk is next, but for one who has waited too long', async () => {
	let now = 0
	const turns = new Turns(() => now)
	const order: string[] = []
	const turn = (had: number) => ({ had, waited: 0 })
	const go = (name: string, had: number) => turns.begin(turn(had)).then(() => order.push(name))
	const holder = turn(0)
	await turns.begin(holder)
	const all = [go('much', 9000), go('some', 500), go('none', 0)]
	// Not yet: it has had no whole portion.
	now = 400
	await turns.pause(holder)
	expect(order).toEqual([])
	now = 600
	turns.end()
	await Bun.sleep(1)
	expect([order, holder.had]).toEqual([['none'], 600])
	now = 16_000
	turns.end()
	await Bun.sleep(1)
	expect(order).toEqual(['none', 'much'])
	turns.end()
	await Promise.all(all)
	turns.end()
	// Nobody waits: the next one has its turn at once.
	await turns.begin(holder)
})
