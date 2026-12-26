import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { SyncEngine } from '@oxidian/sync-client'
import { online, randomBytes, until, World, type TestDevice } from '../../../../server/tests/harness'
import { copyOf, engines, newPhone, pairingOf, PhoneObsidian, type Phone } from '../../testing/phone-with-oxidian'

/*
	Oxidian reloaded in the middle of a phone's first sync, as an update asked for there does it. Obsidian waits for nothing as it switches a plugin
	off, so the engine that ends and the new one may be at work in the same folder and database for a moment.
*/
setDefaultTimeout(180_000)

const NOTES = Array.from({ length: 60 }, (_, i) => `Notes/${String(i).padStart(2, '0')}.md`)
/** Attachments of several chunks each, written in more than one piece where they're large. */
const BLOBS = ['Attachments/a.png', 'Attachments/b.png', 'Attachments/c.pdf']
/** What the person made on the phone before it all came. */
const OWN = ['From the phone.md', 'Photos/mine.jpg']
const ALL = [...NOTES, ...BLOBS, ...OWN].sort()
const noteText = (path: string) => `what ${path} says\n`
const blobBytes = (path: string) => randomBytes(path === 'Attachments/b.png' ? 6 * 1024 * 1024 : 300_000, path.length + path.charCodeAt(12))

let world: World | null = null
let laptop: TestDevice
/** The phone as it joined, with nothing synced yet. */
let joined: Phone
let unwatch = () => {}
const opened: PhoneObsidian[] = []
const open = (phone: Phone, dieAfter?: number) => {
	const obsidian = new PhoneObsidian(phone, dieAfter)
	opened.push(obsidian)
	return obsidian
}

const quiet = { warn: console.warn, error: console.error, debug: console.debug }
beforeAll(async () => {
	console.warn = console.error = console.debug = () => {}
})
/** Obsidian is closed and the server gone: for the next vault. */
async function over(): Promise<void> {
	for (const obsidian of opened.splice(0)) await obsidian.close()
	unwatch()
	unwatch = () => {}
	await world?.stop()
	world = null
	engines.atWork.clear()
	engines.most = 0
}
afterEach(over)
afterAll(() => void Object.assign(console, quiet))

/** A vault, and a phone that has just joined it: its pairing is kept, and nothing has synced. */
async function vault(): Promise<void> {
	const made = (world = new World())
	laptop = await made.setup('Arthur', { agent: { chunking: undefined } as never })
	await online(laptop)
	for (const path of NOTES) laptop.fs.put(path, noteText(path))
	for (const path of BLOBS) laptop.fs.put(path, blobBytes(path))
	await made.settle()
	unwatch = PhoneObsidian.watch()
	joined = newPhone()
	const first = open(joined)
	// It stops as soon as it's paired: what it does next isn't wanted yet.
	first.beforeRequest = (request) => (pairingOf(joined) ? ((first.dead = true), undefined) : request)
	const invite = new URLSearchParams({ server: made.server.url, vault: made.vault, code: await laptop.engine.api.invite('person') })
	void first.sync.join(`obsidian://oxidian-invite?${invite}`, 'Phone', 'Basia').catch(() => {})
	await until(() => first.dead, 20_000)
	await opened.pop()!.close()
	const mtime = Date.now() - 60_000
	joined.disk.set(OWN[0], { bytes: new TextEncoder().encode(noteText(OWN[0])), mtime })
	joined.disk.set(OWN[1], { bytes: randomBytes(200_000, 7), mtime })
}

/** What isn't as it is to be, on the phone and in the vault, once all has synced. */
async function wrong(phone: Phone): Promise<string[]> {
	await world!.settle(3)
	const visible = (paths: Iterable<string>) => [...paths].filter((path) => !path.startsWith('.')).sort()
	const listed = (await laptop.engine.api.snapshot()).files
	const server = visible(listed.filter((f) => !f.deleted).map((f) => f.path))
	const here = visible(phone.disk.keys())
	const laptopHas = visible(laptop.fs.files.keys())
	const faults: string[] = []
	for (const [where, paths] of [['the vault', server], ['the phone', here], ['the laptop', laptopHas]] as const) {
		faults.push(...ALL.filter((path) => !paths.includes(path)).map((path) => `${where} lacks ${path}`))
		faults.push(...paths.filter((path) => !ALL.includes(path)).map((path) => `${where} has ${path} too`))
		if (new Set(paths).size !== paths.length) faults.push(`${where} has a file twice`)
	}
	faults.push(...visible(listed.filter((f) => f.deleted).map((f) => f.path)).map((path) => `${path} was deleted`))
	const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) => !!a && !!b && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0
	for (const path of ALL) {
		const [a, b] = [phone.disk.get(path)?.bytes, laptop.fs.files.get(path)?.bytes]
		if (!same(a, b)) faults.push(`${path} differs between the two`)
		else if (NOTES.includes(path) && new TextDecoder().decode(a) !== noteText(path)) faults.push(`${path} isn't as it was`)
		else if (BLOBS.includes(path) && !same(a, blobBytes(path))) faults.push(`${path} isn't as it was`)
	}
	return faults
}

/**
 * Reloads Oxidian at a moment of the phone's first sync and lets the new one go on to the end.
 * @param waits - Obsidian is made to wait for the old engine's end, as the updater does
 */
async function reloadedAt(phone: Phone, moment: (first: PhoneObsidian) => boolean, waits: boolean): Promise<{ faults: string[]; most: number }> {
	engines.most = 0
	const first = open(phone)
	await until(() => moment(first), 30_000)
	const ended = first.unload()
	if (waits) await ended
	const next = open(phone)
	await next.synced()
	await ended
	await next.synced()
	const { most } = engines
	const faults = await wrong(phone)
	if (next.sync.engine!.progress.first) faults.push('the first sync has not ended')
	return { faults, most }
}

/** Moments of a first sync, by what the phone has just done. */
const MOMENTS: [string, (first: PhoneObsidian) => boolean][] = [
	['it just started', (first) => !!first.sync.engine],
	['a few notes are here', (first) => first.requests.filter((r) => /\/notes\//.test(r)).length >= 10],
	['half of them are', (first) => first.requests.filter((r) => /\/notes\//.test(r)).length >= 35],
	['a large attachment is half written', (first) => first.steps.some((s) => s.startsWith('append Attachments/b.png'))],
	['its own files go up', (first) => first.steps.some((s) => s.startsWith('asked ') && /commit|chunk|notes/.test(s))]
]

for (const waits of [false, true])
	test(`reloaded at any moment of a first sync${waits ? ', once the old engine has ended' : ', the old engine not waited for'}: every file once, none in a copy, none deleted`, async () => {
		const faults: string[] = []
		for (const [name, moment] of MOMENTS) {
			await vault()
			const { faults: found, most } = await reloadedAt(copyOf(joined), moment, waits)
			faults.push(...found.map((fault) => `reloaded when ${name}: ${fault}`))
			if (most !== (waits ? 1 : 2)) faults.push(`reloaded when ${name}: ${most} engine(s) at once`)
			await over()
		}
		expect(faults).toEqual([])
	})

test('until sync has started, the pages say that it is starting, and nothing of how far it is', async () => {
	await vault()
	const said: string[] = []
	const { start } = SyncEngine.prototype
	SyncEngine.prototype.start = function () {
		said.push(obsidian.sync.stand.kind)
		return start.call(this)
	}
	const obsidian = open(copyOf(joined))
	try {
		await until(() => !!obsidian.sync.engine?.connected, 20_000)
	} finally {
		SyncEngine.prototype.start = start
	}
	expect(said).toEqual(['starting'])
	await until(() => obsidian.sync.stand.kind !== 'starting')
	expect(['first', 'on']).toContain(obsidian.sync.stand.kind)
})

/** Requests of a first sync, by what they are for. */
const REQUESTS: [string, RegExp, number][] = [
	['a page of the log', /^GET .*\/changes$/, 1],
	['a note', /^GET .*\/notes\//, 40],
	['a piece of an attachment', /^GET .*\/chunks\//, 3],
	['a piece of a file of its own', /^PUT .*\/chunks\//, 1],
	['files of its own, to be put in the vault', /^POST .*\/commit$/, 1]
]

test('the old engine gets its last answer only once the new one is through: every file once, none in a copy, none deleted', async () => {
	const faults: string[] = []
	for (const [what, which, nth] of REQUESTS) {
		await vault()
		const phone = copyOf(joined)
		let answer = () => {}
		const late = new Promise<void>((resolve) => (answer = resolve))
		let seen = 0
		const first = open(phone)
		first.beforeRequest = (request) => (which.test(request) && ++seen === nth ? late : undefined)
		await until(() => seen >= nth, 30_000)
		const ended = first.unload()
		const next = open(phone)
		await next.synced()
		answer()
		await ended
		await next.synced()
		faults.push(...(await wrong(phone)).map((fault) => `late: ${what}: ${fault}`))
		if (next.sync.engine!.progress.first) faults.push(`late: ${what}: the first sync has not ended`)
		await over()
	}
	expect(faults).toEqual([])
})
