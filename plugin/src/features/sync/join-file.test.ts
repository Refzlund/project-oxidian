import { describe, expect, test } from 'bun:test'
import { JOIN_CHOICES_PLUGIN, JOIN_FILE, olderVersion, PAIRED_FILE, seedCodeHash, SETUP_PENDING_FILE, SETUP_SEED_FILE, SETUP_SYNC_PLUGIN, SyncError, type JoinInfo } from '@oxidian/protocol'
import manifest from '../../../manifest.json'
import { FOLDER_ID_FILE, folderIdIn, wasGiven } from '@oxidian/sync-client'
import { loadDevice, type DeviceState } from './device-store'
import { inviteLink } from './invite'
import { pairedFileText } from './paired-file'
import {
	afterCheck,
	afterRemoval,
	askAgainMs,
	askJoinMessage,
	checkJoinCode,
	goOnHere,
	joinChoicesFor,
	joinedNotStartedMessage,
	joinFormNames,
	joinWith,
	markAgain,
	ownFolderId,
	readJoinFile,
	runJoinFile,
	settlePairing,
	setupPendingMessage,
	setupWelcomeMessage,
	unusableJoinMessage,
	welcomesSetupPairing,
	type InfoFetch,
	type Installing,
	type Settled,
	type SettlePorts,
	type Whose
} from './join-file'

const file = { server: 'https://sync.example.com', vault: 'family', code: 'AbCd1234_x', vaultName: 'Family' }
const info = (kind: JoinInfo['kind'], personId = 'p'): JoinInfo => ({ kind, by: 'Arthur', vaultName: 'Family', expires: 0, ...(kind === 'device' ? { personName: 'Basia', personId } : {}) })

describe('reading the join file', () => {
	test('reads what the join page writes', () => {
		expect(readJoinFile(JSON.stringify(file))).toEqual(file)
		const { vaultName: _, ...noName } = file
		expect(readJoinFile(JSON.stringify(noName))).toEqual(noName)
		// The server is reduced to its origin, as a join page address is.
		expect(readJoinFile(JSON.stringify({ ...file, server: 'https://sync.example.com/' }))?.server).toBe('https://sync.example.com')
	})

	test('refuses a damaged or unsafe file, so it never reaches a server', () => {
		for (const text of [
			'',
			'not json',
			'null',
			'[]',
			JSON.stringify({ ...file, server: 'javascript:alert(1)' }),
			JSON.stringify({ ...file, server: 'https://x.dev/elsewhere' }),
			JSON.stringify({ ...file, vault: '../x' }),
			JSON.stringify({ ...file, code: 'short' }),
			JSON.stringify({ ...file, code: 12345678 })
		])
			expect(readJoinFile(text)).toBeNull()
	})
})

describe('what a join file found at startup leads to', () => {
	test("a device code joins by itself; a new person is asked their name; a used one is reported, naming who made it when known", () => {
		expect(afterCheck({ state: 'usable', info: info('device') }, false)).toEqual({ do: 'join', by: 'Arthur' })
		expect(afterCheck({ state: 'usable', info: info('person') }, false)).toEqual({ do: 'ask', why: 'name' })
		expect(afterCheck({ state: 'unusable' }, false)).toEqual({ do: 'unusable' })
		expect(unusableJoinMessage('Arthur')).toContain('Ask Arthur for a new one')
		expect(unusableJoinMessage()).toContain('Ask whoever invited you for a new one')
		// (A phone's vault comes from the phone app, which makes the link itself.)
		expect(unusableJoinMessage(undefined, true)).toContain('install it there again. Otherwise ask whoever invited you for a new one')
	})

	test('it never joins by itself while YAOS is on, nor when the server could not be asked', () => {
		expect(afterCheck({ state: 'usable', info: info('device') }, true)).toEqual({ do: 'ask', why: 'yaos' })
		expect(afterCheck({ state: 'unknown', reason: 'offline' }, false)).toEqual({ do: 'ask', why: 'unknown' })
		expect(askJoinMessage('name', 'Family')).toContain('type your name')
		expect(askJoinMessage('yaos')).toContain('YAOS')
		expect(askJoinMessage('unknown')).toContain('tries again when Obsidian next starts')
	})
})

describe('asking the server about the code', () => {
	const answer =
		(status: number, body?: unknown): InfoFetch =>
		async () =>
			new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

	test('asks the join page info address, which never uses the code up', async () => {
		const asked: string[] = []
		await checkJoinCode(async (url) => {
			asked.push(url)
			return new Response(JSON.stringify(info('device')))
		}, file)
		expect(asked).toEqual(['https://sync.example.com/join/family/AbCd1234_x/info'])
	})

	test('usable, unusable (409), and unknown for anything else', async () => {
		expect(await checkJoinCode(answer(200, info('person')), file)).toEqual({ state: 'usable', info: info('person') })
		expect(await checkJoinCode(answer(409, { error: 'invite-used' }), file)).toEqual({ state: 'unusable' })
		expect((await checkJoinCode(answer(404), file)).state).toBe('unknown')
		expect((await checkJoinCode(answer(200, { kind: 'widget' }), file)).state).toBe('unknown')
		expect((await checkJoinCode(async () => new Response('<html>', { status: 200 }), file)).state).toBe('unknown')
		const offline = await checkJoinCode(async () => Promise.reject(new TypeError('Failed to fetch')), file)
		expect(offline).toEqual({ state: 'unknown', reason: 'Failed to fetch' })
	})
})

/** A vault with (or without) a join file, a device store, and a record of everything the steps did. */
function world(opts: {
	joinFile?: string | null
	/** The setup program's pending marker, and the list of the files that an install downloaded (absent: none). */
	pending?: string
	seed?: string
	/** How long ago those were written, in ms (absent: just now; null: they are gone by the time it's asked). */
	written?: number | null
	/** What the folder says of whom it was last synced as (absent: nothing). */
	syncedAs?: string
	/** The folder's id (absent: none), and the one that the pairing's database recorded, with the hash of the code it was joined with. */
	folderId?: string
	recorded?: string
	joinedCode?: string
	paired?: { server: string; vault: string } | null
	/** As whom it is paired (absent: Arthur; null: not known). */
	person?: string | null
	/** The key that the file's code was asked for with in this folder before (absent: it never was). */
	tried?: string
	answer?: Response
	joinFails?: unknown
	/** The join claims and keeps the pairing, then fails (syncing couldn't start). */
	pairedThenFails?: unknown
	yaos?: boolean
}) {
	const files = new Map<string, string>()
	if (opts.joinFile !== null) files.set(JOIN_FILE, opts.joinFile ?? JSON.stringify(file))
	if (opts.pending !== undefined) files.set(SETUP_PENDING_FILE, opts.pending)
	if (opts.seed !== undefined) files.set(SETUP_SEED_FILE, opts.seed)
	if (opts.syncedAs !== undefined) files.set(PAIRED_FILE, opts.syncedAs)
	if (opts.folderId !== undefined) files.set(FOLDER_ID_FILE, opts.folderId)
	const personName = opts.person === undefined ? 'Arthur' : opts.person
	let stored: unknown = opts.paired
		? { device: { ...opts.paired, personId: 'p', deviceId: 'd', ...(personName ? { personName } : {}) }, keys: { publicKey: 'k' }, deviceName: 'Old laptop' }
		: null
	const did = { asked: [] as string[], fetched: [] as string[], joined: [] as string[], told: [] as string[], removed: [] as string[] }
	/** The names each `ask` filled the form with. */
	const askedNames: unknown[] = []
	/** Whether each notice stays until dismissed. */
	const sticky: boolean[] = []
	const ports: SettlePorts = {
		app: { loadLocalStorage: () => stored },
		adapter: {
			exists: async (p) => files.has(p) || [...files.keys()].some((path) => path.startsWith(`${p}/`)),
			read: async (p) => files.get(p) ?? Promise.reject(new Error('missing')),
			write: async (p, text) => void files.set(p, text),
			mkdir: async () => {},
			stat: async (p) => (files.has(p) && opts.written !== null ? { type: 'file', size: 1, ctime: 0, mtime: Date.now() - (opts.written ?? 0) } : null),
			remove: async (p) => {
				did.removed.push(p)
				files.delete(p)
			}
		},
		isOver: () => false,
		onPhone: false,
		triedWith: async () => opts.tried ?? null,
		known: async () => ({ id: opts.recorded ?? null, joinedCode: opts.joinedCode ?? null }),
		letGo: () => void (stored = null),
		fetch: async (url) => {
			did.fetched.push(url)
			return opts.answer ?? new Response(JSON.stringify(info('device')))
		},
		yaosEnabled: () => !!opts.yaos,
		deviceName: () => 'New laptop',
		// As SyncController.join does: claim, and save the pairing.
		join: async (link, deviceName, personName) => {
			did.joined.push(`${link} as ${deviceName}${personName ? ` by ${personName}` : ''}`)
			if (opts.joinFails) throw opts.joinFails
			stored = { device: { server: file.server, vault: file.vault, personId: 'p', deviceId: 'new' }, keys: { publicKey: 'k' }, deviceName }
			if (opts.pairedThenFails) throw opts.pairedThenFails
		},
		ask: (_link, message, names) => {
			did.asked.push(message)
			askedNames.push(names)
		},
		notify: (message, stays) => {
			did.told.push(message)
			sticky.push(!!stays)
		}
	}
	return { ports, files, did, askedNames, sticky }
}

describe("the setup program's unfinished join", () => {
	const pending = JSON.stringify({ server: file.server, vault: file.vault, vaultName: 'Family' })

	test('with no pairing and no join file, the person is told to run setup again, and asked nothing else', async () => {
		const { ports, files, did, sticky } = world({ joinFile: null, pending })
		await runJoinFile(ports)
		expect(did).toEqual({ asked: [], fetched: [], joined: [], told: [setupPendingMessage('Family')], removed: [] })
		expect(sticky).toEqual([true])
		expect(did.told[0]).toContain('run the setup program again')
		// The marker is setup's to delete.
		expect(files.has(SETUP_PENDING_FILE)).toBe(true)
	})

	test('an unreadable marker still says so, without a name', async () => {
		const { ports, did } = world({ joinFile: null, pending: 'not json' })
		await runJoinFile(ports)
		expect(did.told).toEqual([setupPendingMessage()])
	})

	test('a paired device, or one without the marker, hears nothing', async () => {
		for (const opts of [{ joinFile: null, pending, paired: { server: file.server, vault: file.vault } }, { joinFile: null }]) {
			const { ports, did } = world(opts)
			await runJoinFile(ports)
			expect(did.told).toEqual([])
		}
	})
})

describe("the first start of the setup program's pairing", () => {
	test('welcomes only a joined pairing on its first start that this plugin did not make itself', () => {
		expect(welcomesSetupPairing(true, true, false, false)).toBe(true)
		// The plugin's own join already welcomed (or asked); a later start, or the vault's first device, says nothing.
		expect(welcomesSetupPairing(true, true, true, false)).toBe(false)
		expect(welcomesSetupPairing(false, true, false, false)).toBe(false)
		expect(welcomesSetupPairing(true, false, false, false)).toBe(false)
		expect(welcomesSetupPairing(true, undefined, false, false)).toBe(false)
		// A pairing moved off a store it shared with another device (its own new store) isn't new to the person.
		expect(welcomesSetupPairing(true, true, false, true)).toBe(false)
	})

	test('the welcome names the person when known, and the device', () => {
		expect(setupWelcomeMessage('BASIA-PC', 'Basia')).toBe('Welcome, Basia! This device ("BASIA-PC") has joined the vault. Sync is catching up with it now.')
		expect(setupWelcomeMessage('BASIA-PC')).toStartWith('Oxidian: this device ("BASIA-PC")')
	})
})

describe('whether the pairing found here is this folder’s', () => {
	const here = { server: file.server, vault: file.vault }
	const usable = (kind: JoinInfo['kind'], personId?: string) => new Response(JSON.stringify(info(kind, personId)))
	const used = () => new Response('{"error":"invite-used"}', { status: 409 })
	const NEW = 'NewFolder12'
	const OLD = 'OldFolder12'
	/** Every way in which nothing says whether the folder is new. */
	const NO_PROOF = [{}, { folderId: NEW }, { recorded: OLD }, { folderId: `given-${NEW}`, recorded: OLD }, { folderId: '?', recorded: OLD }]
	/** Every way in which the folder isn't known for the pairing's own, and one of the two says something. */
	const NOT_OWN = [...NO_PROOF.slice(1), { folderId: NEW, recorded: OLD }]

	/** What came of it, and what is there then: which device's pairing, the join file, and what was done. */
	async function settled(opts: Parameters<typeof world>[0], over: (ports: SettlePorts) => Partial<SettlePorts> = () => ({})) {
		const { ports, files, did } = world({ paired: here, ...opts })
		const before = new Map(files)
		const its = { ...ports, ...over(ports) }
		const { folder, ...at } = (await settlePairing(its, 30)) as Settled & { folder?: string | null }
		// (A pairing starts only in the very folder that was judged.)
		if (at.go === 'start' && loadDevice(its.app) && !its.isOver()) expect(folder).toBe(folderIdIn(files.get(FOLDER_ID_FILE) ?? ''))
		// It decides. What is in the folder is never changed by that, but for an id where the folder said itself whose it is.
		const given = files.get(FOLDER_ID_FILE)
		if (opts.syncedAs !== undefined && given !== before.get(FOLDER_ID_FILE)) {
			expect(wasGiven(given!)).toBe(true)
			before.set(FOLDER_ID_FILE, given!)
		}
		expect(new Map(files)).toEqual(before)
		expect({ joined: did.joined, asked: did.asked, told: did.told }).toEqual({ joined: [], asked: [], told: [] })
		return { at, device: loadDevice(ports.app)?.device.deviceId ?? null, asked: did.fetched.length }
	}
	const starts = (device: string | null, asked: number) => ({ at: { go: 'start' } as Settled, device, asked })
	/** It keeps its pairing and starts nothing, for that reason. */
	const holds = (at: Whose | Installing, asked: number) => ({ at: { go: 'hold', at } as Settled, device: 'd', asked })
	const whose = (link: Whose['link']): Whose => ({ kind: 'whose', link, you: 'Arthur' })
	const installing = (by: Installing['by'], givenUp = false): Installing => ({ kind: 'installing', by, givenUp, you: 'Arthur' })

	test('a folder whose id the database recorded is its own: it starts, whatever lies in it, and nobody is asked', async () => {
		for (const joinFile of [undefined, null, 'not json'])
			for (const more of [{}, { pending: '{}', seed: 'x' }])
				expect(await settled({ folderId: `${OLD}\n`, recorded: OLD, joinFile, ...more, answer: usable('device', 'someone-else') })).toEqual(starts('d', 0))
	})

	test('a folder with another id than the database recorded is new: the pairing is let go of before anything is asked, whoever the join file is for', async () => {
		for (const joinFile of [undefined, JSON.stringify({ ...file, vault: 'work' }), 'not json'])
			for (const answer of [usable('device'), usable('device', 'someone-else'), usable('person'), used()])
				expect(await settled({ folderId: NEW, recorded: OLD, joinFile, answer })).toEqual(starts(null, 0))
	})

	test('where nothing says whether it is new, a code for one more device of the same person joins it anew', async () => {
		for (const ids of NO_PROOF) expect(await settled({ ...ids, answer: usable('device') })).toEqual(starts(null, 1))
	})

	test('one for somebody else, or for another vault, starts nothing and joins nothing: the person is asked, in both names', async () => {
		for (const ids of NO_PROOF) {
			expect(await settled({ ...ids, answer: usable('device', 'someone-else') })).toEqual(holds(whose({ is: 'usable', person: 'Basia', vault: null }), 1))
			expect(await settled({ ...ids, answer: usable('person') })).toEqual(holds(whose({ is: 'usable', person: 'somebody new', vault: null }), 1))
			expect(await settled({ ...ids, answer: usable('person'), joinFile: JSON.stringify({ ...file, personName: 'Celina' }) })).toEqual(holds(whose({ is: 'usable', person: 'Celina', vault: null }), 1))
			// (The very person, in another vault: the files there are other ones.)
			expect(await settled({ ...ids, paired: { ...here, vault: 'work' }, answer: usable('device') })).toEqual(holds(whose({ is: 'usable', person: 'Basia', vault: 'Family' }), 1))
			expect(await settled({ ...ids, paired: { ...here, server: 'https://other.example.com' }, answer: usable('device') })).toMatchObject({ at: { go: 'hold' }, device: 'd' })
		}
		expect(await settled({ paired: here, person: null, answer: usable('person') })).toMatchObject({ at: { at: { you: null } } })
	})

	test('a code that was used, or a file that can’t be understood, says nothing of whose folder it is: the person is asked', async () => {
		for (const ids of NO_PROOF) {
			expect(await settled({ ...ids, answer: used() })).toEqual(holds(whose({ is: 'dead' }), 1))
			expect(await settled({ ...ids, joinFile: 'not json' })).toEqual(holds(whose({ is: 'dead' }), 0))
		}
	})

	test('a used code that this device itself asked with in this folder, before its new pairing got lost, joins it again', async () => {
		for (const ids of NO_PROOF) expect(await settled({ ...ids, tried: 'k2', answer: used() })).toEqual(starts(null, 1))
		// (One that can still be used says itself whose it is.)
		expect(await settled({ tried: 'k2', answer: usable('device', 'someone-else') })).toMatchObject({ at: { go: 'hold' }, device: 'd' })
	})

	test('without a word from the server nothing is decided, and sync waits', async () => {
		const says = [
			[() => Promise.reject(new TypeError('Failed to fetch')), 'Failed to fetch'],
			[async () => new Response(null, { status: 503 }), 'the server answered 503'],
			[async () => new Response(null, { status: 404 }), 'the server answered 404'],
			[() => new Promise<Response>(() => {}), 'the server gave no answer']
		] as const
		for (const [fetch, why] of says) expect(await settled({ tried: 'k2' }, () => ({ fetch }))).toEqual({ at: { go: 'wait', why }, device: 'd', asked: 0 })
	})

	describe('with no join file', () => {
		const joinFile = null
		const seed = (header: object) => `${JSON.stringify({ ...here, made: 1, ...header })}\n`
		const pending = (deviceId: string) => JSON.stringify({ ...here, deviceId })

		const marker = (over: object = {}) => pairedFileText({ ...here, personId: 'p', deviceId: 'd', ...over })
		/** A folder in which nothing changes. */
		const asItIs = { look: async () => ({ is: 'bare' as const, paths: ['a.md'] }), mayMark: () => true, quietMs: 1 }
		const isIdless = ({ folderId }: { folderId?: string }) => !folderId || folderId === '?'

		test('a folder that isn’t known for the pairing’s own, and says so of nobody or of somebody else, starts nothing: the person is asked', async () => {
			for (const ids of NOT_OWN)
				for (const syncedAs of [undefined, 'not json', marker({ personId: 'someone-else' }), marker({ vault: 'work' }), marker({ server: 'https://other.example.com' })])
					expect(await settled({ ...ids, joinFile, syncedAs })).toEqual(holds(whose({ is: 'none' }), 0))
		})

		test('one that says itself that it was synced as this very person starts, whatever became of the ids: with one of its own, that the database doesn’t know', async () => {
			for (const ids of [{}, ...NOT_OWN]) {
				let id: string | undefined
				const over = (ports: SettlePorts) => ({ adapter: { ...ports.adapter, write: async (path: string, text: string) => ((id = text), ports.adapter.write(path, text)) } })
				expect(await settled({ ...ids, joinFile, syncedAs: marker() }, over)).toEqual(starts('d', 0))
				expect(id !== undefined).toBe(isIdless(ids))
				if (id) expect(wasGiven(id)).toBe(true)
			}
		})

		test('one that says itself that it is somebody else’s starts nothing, with no id anywhere either', async () => {
			expect(await settled({ joinFile, syncedAs: marker({ personId: 'someone-else' }) })).toEqual(holds(whose({ is: 'none' }), 0))
			expect(await settled({ joinFile, syncedAs: 'not json' })).toEqual(starts('d', 0))
		})

		test('that is no proof beside a join file, nor beside an install that isn’t through. Nor is it a new folder then, whatever its id', async () => {
			const isNew = { folderId: NEW, recorded: OLD, answer: used() }
			for (const ids of [...NO_PROOF, isNew]) expect(await settled({ ...ids, syncedAs: marker(), answer: used() })).toEqual(holds(whose({ is: 'dead' }), 1))
			for (const syncedAs of [undefined, marker({ personId: 'someone-else' })]) expect(await settled({ ...isNew, syncedAs })).toEqual(starts(null, 0))
			expect(await settled({ joinFile, syncedAs: marker(), seed: '' })).toEqual(holds(installing('app'), 0))
		})

		test('once it has lost what says so while sync ran in it, it gets an id and says so again: the pairing starts there, and starts over', async () => {
			const { ports, files, did } = world({ paired: here, joinFile, recorded: OLD })
			await markAgain(ports, asItIs)
			const id = files.get(FOLDER_ID_FILE)!
			expect([files.get(PAIRED_FILE), wasGiven(id), did.fetched]).toEqual([marker(), true, []])
			expect(await settlePairing(ports, 30)).toEqual({ go: 'start', folder: id })
			expect(loadDevice(ports.app)!.device.deviceId).toBe('d')
		})

		test('but only once the folder has been the same for a while, by its files and not by how many, and not before it may; and not where it is another’s by then', async () => {
			const { ports, files } = world({ paired: here, joinFile, recorded: OLD })
			const was: string[][] = [['a', 'b', 'c'], ['b', 'c'], ['b', 'd'], ['d', 'b'], ['b', 'd']]
			let [looks, asked] = [0, 0]
			await markAgain(ports, {
				look: async () => {
					expect(files.has(FOLDER_ID_FILE)).toBe(false)
					return { is: 'bare', paths: was[looks++] }
				},
				// (Not just after the fourth look, which is like the one before.)
				mayMark: () => ++asked !== 5,
				quietMs: 1
			})
			expect([looks, files.has(FOLDER_ID_FILE), files.get(PAIRED_FILE)]).toEqual([5, true, marker()])

			const strange = world({ paired: here, joinFile, recorded: OLD })
			let at = 0
			await markAgain(strange.ports, { ...asItIs, look: async () => (at++ ? { is: 'unlike', paths: ['hers'] } : { is: 'bare', paths: [] }) })
			expect([at, [...strange.files.keys()]]).toEqual([2, []])
		})

		test('but not where somebody has come into it since, also in that very moment: with a join file, an id, or an install that isn’t through', async () => {
			const comes: [string, string][] = [[JOIN_FILE, JSON.stringify(file)], [FOLDER_ID_FILE, NEW], [SETUP_SEED_FILE, '']]
			for (const [path, text] of comes)
				for (const late of [false, true]) {
					const { ports, files } = world({ paired: here, joinFile, recorded: OLD, ...(late ? {} : { [path === JOIN_FILE ? 'joinFile' : path === FOLDER_ID_FILE ? 'folderId' : 'seed']: text }) })
					const { write } = ports.adapter
					if (late)
						ports.adapter.write = async (at, data) => {
							await write(at, data)
							if (at === FOLDER_ID_FILE) files.set(path, text)
						}
					await markAgain(ports, asItIs)
					expect([path, late, files.has(PAIRED_FILE)]).toEqual([path, late, false])
					expect(files.get(FOLDER_ID_FILE) === undefined || files.get(FOLDER_ID_FILE) === NEW || late).toBe(true)
					expect((await settlePairing(ports, 30)).go === 'start' && loadDevice(ports.app) !== null).toBe(false)
				}
		})

		test('an install that has written nothing for an hour is given up: the person may say whose the folder is', async () => {
			const minutes = 60_000
			for (const [written, givenUp] of [[0, false], [59 * minutes, false], [61 * minutes, true], [-90 * minutes, false], [null, false]] as const) {
				expect(await settled({ joinFile, seed: '', written })).toEqual(holds(installing('app', givenUp), 0))
				expect(await settled({ joinFile, pending: '{}', written })).toEqual(holds(installing('setup', givenUp), 0))
			}
			// (The one that was written last counts.)
			const of = (ports: SettlePorts, path: string) => ports.adapter.stat(path)
			const mixed = (ports: SettlePorts) => ({ adapter: { ...ports.adapter, stat: async (path: string) => { const stat = (await of(ports, path))!; return { ...stat, mtime: path === SETUP_SEED_FILE ? Date.now() : stat.mtime } } } })
			expect(await settled({ joinFile, pending: '{}', seed: '', written: 90 * minutes }, mixed)).toEqual(holds(installing('setup'), 0))
		})

		test('where neither has an id, as plugins from before them and the setup program leave it, it starts as ever', async () => {
			expect(await settled({ joinFile })).toEqual(starts('d', 0))
			// (Its own install: the setup program's, or the phone app's for the code it joined with.)
			for (const own of [{ pending: pending('d') }, { seed: seed({ v: 1, deviceId: 'd' }) }, { seed: seed({ v: 2, code: await seedCodeHash(file.code) }), joinedCode: await seedCodeHash(file.code) }])
				expect(await settled({ joinFile, ...own })).toEqual(starts('d', 0))
		})

		test('an install under way in it starts nothing, ids or not, until its join file is there', async () => {
			const other = await seedCodeHash('another code')
			for (const ids of [...NO_PROOF, { folderId: NEW, recorded: OLD }]) {
				for (const text of [seed({ v: 2, code: other }), '', '{"v":2']) expect(await settled({ ...ids, joinFile, seed: text, joinedCode: await seedCodeHash(file.code) })).toEqual(holds(installing('app'), 0))
				expect(await settled({ ...ids, joinFile, seed: seed({ v: 2, code: other }) })).toEqual(holds(installing('app'), 0))
				expect(await settled({ ...ids, joinFile, seed: seed({ v: 1, deviceId: 'another' }) })).toEqual(holds(installing('setup'), 0))
				for (const text of [pending('another'), 'not json']) expect(await settled({ ...ids, joinFile, pending: text })).toEqual(holds(installing('setup'), 0))
			}
			// The join file is the last that an install writes: once it's there, it decides.
			expect(await settled({ seed: seed({ v: 2, code: other }), folderId: NEW, recorded: OLD })).toEqual(starts(null, 0))
		})
	})

	test('a device that was unpaired, or joined anew, while the server was asked is judged as it is then', async () => {
		const now = { device: { ...here, personId: 'p', deviceId: 'new' }, keys: { publicKey: 'k2' }, deviceName: 'Phone' }
		for (const answer of [usable('device'), usable('device', 'someone-else'), used()])
			for (const then of [null, now]) {
				let [asked, letGo] = [false, false]
				const left = await settled({ folderId: NEW }, (ports) => ({
					app: { loadLocalStorage: (key: string) => (asked ? then : ports.app.loadLocalStorage(key)) as unknown },
					fetch: async () => ((asked = true), answer.clone()),
					known: async ({ device }) => ({ id: device.deviceId === 'new' ? NEW : null, joinedCode: null }),
					letGo: () => void (letGo = true)
				}))
				expect({ at: left.at, letGo }).toEqual({ at: { go: 'start' }, letGo: false })
			}
	})

	test('Oxidian switched off while the server was asked does nothing more: its next instance may be at work', async () => {
		for (const answer of [usable('device'), used()]) {
			let asked = false
			const left = await settled({ tried: 'k2', answer }, (ports) => ({ isOver: () => asked, fetch: async (url) => ((asked = true), ports.fetch(url)) }))
			expect(left.device).toBe('d')
		}
		expect((await settled({ folderId: NEW, recorded: OLD }, () => ({ isOver: () => true }))).device).toBe('d')
	})

	test('without a pairing there is nothing to decide', async () => {
		expect(await settled({ paired: null, folderId: NEW, seed: '' })).toEqual(starts(null, 0))
	})

	test('a join file that is taken away just then is none; one that can’t be read from the disk says nothing of whose folder it is: that is thrown', async () => {
		const gone = (ports: SettlePorts) => {
			let looked = false
			return { adapter: { ...ports.adapter, exists: async (path: string) => (path === JOIN_FILE ? !looked && (looked = true) : ports.adapter.exists(path)), read: async () => Promise.reject(new Error('ENOENT')) } }
		}
		expect(await settled({}, gone)).toEqual(starts('d', 0))
		await expect(settled({}, (ports) => ({ adapter: { ...ports.adapter, read: async () => Promise.reject(new Error('disk')) } }))).rejects.toThrow('disk')
	})

	test('it is asked again after two seconds, then ever later, up to a minute', () => {
		expect([1, 2, 3, 5, 6, 60].map(askAgainMs)).toEqual([2_000, 4_000, 8_000, 32_000, 60_000, 60_000])
	})

	describe('once the server took the device out of the vault', () => {
		/** What a join file does then, and what the person is told. */
		const after = async (opts: Parameters<typeof world>[0], over: (ports: SettlePorts) => Partial<SettlePorts> = () => ({})) => {
			const { ports, files, did } = world({ paired: here, folderId: OLD, recorded: OLD, ...opts })
			const then = await afterRemoval({ ...ports, ...over(ports) }, 30)
			expect([loadDevice(ports.app)?.device.deviceId, did.joined, files.has(JOIN_FILE)]).toEqual(['d', [], opts.joinFile !== null])
			return { then, told: did.told }
		}

		test('it joins again by itself only with a link for its own person, or one that this device used in the folder since', async () => {
			expect(await after({ answer: usable('device') })).toEqual({ then: 'join', told: [] })
			expect(await after({ answer: used(), tried: 'k2' })).toEqual({ then: 'join', told: [] })
			for (const opts of [{ joinFile: null }, { answer: used() }, { joinFile: 'not json' }]) expect(await after(opts)).toEqual({ then: 'stay', told: [] })
			// The link that this very pairing came of doesn't let it in twice.
			expect(await after({ answer: used(), tried: 'k' })).toEqual({ then: 'stay', told: [] })
			expect(await after({}, () => ({ fetch: () => Promise.reject(new TypeError('Failed to fetch')) }))).toEqual({ then: 'wait', told: [] })
		})

		test('of somebody else’s the person is told, and never that it could be used in this folder', async () => {
			const { then, told } = await after({ answer: usable('device', 'someone-else') })
			expect([then, told]).toEqual(['stay', ['Oxidian: the join link in this folder is for Basia. To join with it, use the link in a new, empty folder, or, if the Oxidian phone app installed this vault, install it there again, in a new folder.']])
			expect((await after({ answer: usable('device', 'someone-else') }, () => ({ isOver: () => true }))).told).toEqual([])
		})
	})

	describe('the person’s own word that it is', () => {
		test('gives the folder an id if it has none, and takes the join file away, so that nothing is asked again', async () => {
			for (const [folderId, stays] of [[undefined, false], ['?', false], [NEW, true]] as const) {
				const { ports, files } = world({ paired: here, folderId })
				await goOnHere(ports)
				const id = folderIdIn(files.get(FOLDER_ID_FILE)!)!
				expect([id === folderId, wasGiven(id), files.has(JOIN_FILE)]).toEqual([stays, !stays, false])
			}
		})

		test('a join file that is held by another program keeps nobody; a folder that can’t be given an id does', async () => {
			const locked = world({ paired: here })
			const quiet = console.error
			const errors: unknown[] = []
			console.error = (text: string) => void errors.push(text)
			try {
				await goOnHere({ adapter: { ...locked.ports.adapter, remove: async () => Promise.reject(new Error('EBUSY')) } })
			} finally {
				console.error = quiet
			}
			expect([errors.length, locked.files.has(JOIN_FILE)]).toEqual([1, true])
			await expect(goOnHere({ adapter: { ...locked.ports.adapter, exists: async () => false, write: async () => Promise.reject(new Error('EROFS')) } })).rejects.toThrow('EROFS')
		})
	})

	test('a folder gets its id in Oxidian’s own folder, which is made if it isn’t there', async () => {
		const did: string[] = []
		const adapter = { exists: async () => false, read: async () => '', mkdir: async (path: string) => void did.push(`mkdir ${path}`), write: async (path: string) => void did.push(`write ${path}`) }
		const id = await ownFolderId(adapter)
		expect([wasGiven(id), folderIdIn(id), did]).toEqual([true, id, ['mkdir .oxidian', `write ${FOLDER_ID_FILE}`]])
	})
})

describe('the join file at startup, through the steps the plugin runs', () => {
	test('a joined device never uses the file: it asks no server and joins nothing', async () => {
		const { ports, files, did } = world({ paired: { server: file.server, vault: 'another' } })
		await runJoinFile(ports)
		expect(did).toEqual({ asked: [], fetched: [], joined: [], told: [], removed: [] })
		expect(files.has(JOIN_FILE)).toBe(true)
	})

	test("nor its own vault's: whether that is a leftover is for settlePairing to say, before sync starts", async () => {
		const { ports, files, did } = world({ paired: { server: file.server, vault: file.vault } })
		await runJoinFile(ports)
		expect(did).toEqual({ asked: [], fetched: [], joined: [], told: [], removed: [] })
		expect(files.has(JOIN_FILE)).toBe(true)
	})

	test('a new device with a device code joins by itself under its default name, and leaves the file: its pairing may still get lost', async () => {
		const { ports, files, did } = world({})
		await runJoinFile(ports)
		expect(did.fetched).toEqual(['https://sync.example.com/join/family/AbCd1234_x/info'])
		expect(did.joined).toEqual([`${inviteLink(file.server, file.vault, file.code)} as New laptop`])
		expect(files.has(JOIN_FILE)).toBe(true)
		expect(did.told.at(-1)).toContain('joined the vault "Family"')
		// And the next start does nothing more.
		await runJoinFile(ports)
		expect([did.fetched.length, did.joined.length]).toEqual([1, 1])
	})

	test('a used code that this device asked with before is asked with again: the server may have let it in, and the answer was lost', async () => {
		const usedUp = () => new Response('{"error":"invite-used"}', { status: 409 })
		const { ports, did } = world({ answer: usedUp(), tried: 'k2', joinFile: JSON.stringify({ ...file, personName: 'Basia' }) })
		await runJoinFile(ports)
		expect(did.joined).toEqual([`${inviteLink(file.server, file.vault, file.code)} as New laptop by Basia`])
		expect(did.told.at(-1)).toContain('joined the vault "Family"')
		// It was another device's after all.
		const others = world({ answer: usedUp(), tried: 'k2', joinFails: new SyncError('invite-used') })
		await runJoinFile(others.ports)
		expect(others.did.told).toEqual([unusableJoinMessage()])
		// (Never beside another sync tool.)
		const yaos = world({ answer: usedUp(), tried: 'k2', yaos: true })
		await runJoinFile(yaos.ports)
		expect([yaos.did.joined, yaos.did.asked]).toEqual([[], [askJoinMessage('yaos', 'Family')]])
	})

	test('Oxidian switched off while the server was asked, or while it joined, says nothing and asks nothing any more', async () => {
		const quiet = console.error
		console.error = () => {}
		try {
			for (const at of ['fetch', 'join'] as const)
				for (const fails of [{}, { joinFails: new SyncError('network', 0) }, { joinFails: new SyncError('invite-used') }, { pairedThenFails: new Error('disk full') }]) {
					const { ports, did } = world(fails)
					let over = false
					const then = <A extends unknown[], T>(run: (...args: A) => Promise<T>) => (...args: A) => run(...args).finally(() => (over = true))
					await runJoinFile({ ...ports, isOver: () => over, [at]: then(ports[at] as (...args: unknown[]) => Promise<unknown>) })
					expect({ at, fails, joined: did.joined.length, asked: did.asked, told: did.told }).toEqual({ at, fails, joined: at === 'join' ? 1 : 0, asked: [], told: [] })
				}
		} finally {
			console.error = quiet
		}
	})

	test('a new person is asked their name; the file stays until they join', async () => {
		const { ports, files, did } = world({ answer: new Response(JSON.stringify(info('person'))) })
		await runJoinFile(ports)
		expect(did.joined).toEqual([])
		expect(did.asked).toHaveLength(1)
		expect(did.asked[0]).toContain('type your name')
		expect(files.has(JOIN_FILE)).toBe(true)
	})

	test('a used code is reported and the file kept; a code used up during the join names who made it', async () => {
		const used = world({ answer: new Response('{"error":"invite-used"}', { status: 409 }) })
		await runJoinFile(used.ports)
		expect(used.did.joined).toEqual([])
		expect(used.did.told).toEqual([unusableJoinMessage()])
		expect(used.files.has(JOIN_FILE)).toBe(true)

		const raced = world({ joinFails: new SyncError('invite-used') })
		await runJoinFile(raced.ports)
		expect(raced.did.told).toEqual([unusableJoinMessage('Arthur')])
		expect(raced.files.has(JOIN_FILE)).toBe(true)
	})

	test('a server that gives no answer is one that can’t be reached: the form opens, and says so', async () => {
		const { ports, files, did } = world({})
		await runJoinFile({ ...ports, fetch: () => new Promise(() => {}) }, 30)
		expect(did.asked).toEqual([askJoinMessage('unknown', 'Family')])
		expect(files.has(JOIN_FILE)).toBe(true)
	})

	test('any other failure opens the form to retry, and keeps the file', async () => {
		const { ports, files, did } = world({ joinFails: new SyncError('network', 0) })
		const quiet = console.error
		console.error = () => {}
		try {
			await runJoinFile(ports)
		} finally {
			console.error = quiet
		}
		expect(did.asked).toHaveLength(1)
		expect(did.asked[0]).toContain("couldn't join this vault by itself")
		expect(files.has(JOIN_FILE)).toBe(true)
	})

	test("joined, but sync couldn't start: says so, and doesn't offer the join form (there's nothing to join)", async () => {
		const { ports, did, sticky } = world({ pairedThenFails: new Error('disk full') })
		const quiet = console.error
		console.error = () => {}
		try {
			await runJoinFile(ports)
		} finally {
			console.error = quiet
		}
		expect(did.asked).toEqual([])
		expect(did.told).toEqual([joinedNotStartedMessage('New laptop', 'disk full', 'Family')])
		expect(did.told[0]).toContain('tries again when Obsidian next starts')
		expect(sticky).toEqual([true])
	})

	test('what became of it: only a link that leads nowhere is worth looking for another', async () => {
		const quiet = console.error
		console.error = () => {}
		const usedUp = () => new Response('{"error":"invite-used"}', { status: 409 })
		try {
			const ends: [Parameters<typeof world>[0], string][] = [
				[{}, 'done'],
				[{ answer: new Response(JSON.stringify(info('person'))) }, 'done'],
				[{ joinFails: new SyncError('network', 0) }, 'done'],
				[{ pairedThenFails: new Error('disk full') }, 'done'],
				[{ joinFile: null }, 'none'],
				[{ joinFile: null, pending: '{}' }, 'none'],
				[{ paired: { server: file.server, vault: file.vault } }, 'none'],
				[{ joinFile: 'not json' }, 'dead'],
				[{ answer: usedUp() }, 'dead'],
				[{ joinFails: new SyncError('invite-used') }, 'dead']
			]
			for (const [opts, end] of ends) expect({ opts, end: await runJoinFile(world(opts).ports) }).toEqual({ opts, end: end as 'done' })
		} finally {
			console.error = quiet
		}
	})

	test('an unreadable file is reported and left alone, without asking any server', async () => {
		const { ports, files, did } = world({ joinFile: '{"server":"javascript:x"}' })
		await runJoinFile(ports)
		expect(did.fetched).toEqual([])
		expect(did.told[0]).toContain("can't be read")
		expect(files.has(JOIN_FILE)).toBe(true)
	})

	test('no join file, nothing happens', async () => {
		const { ports, did } = world({ joinFile: null })
		await runJoinFile(ports)
		expect(did).toEqual({ asked: [], fetched: [], joined: [], told: [], removed: [] })
	})
})

describe("the setup program's choices in the join file", () => {
	const link = inviteLink(file.server, file.vault, file.code)
	const onboarded = {
		...file,
		personName: 'Basia',
		deviceName: 'BASIA-LAPTOP',
		folders: [
			{ path: 'Archive', mode: 'skip' as const },
			{ path: 'Library', mode: 'demand' as const }
		],
		quietDays: 3
	}
	const person = () => new Response(JSON.stringify(info('person')))

	test('they are read with the file; a bad one is left out and the file still joins', () => {
		expect(readJoinFile(JSON.stringify(onboarded))).toEqual(onboarded)
		expect(readJoinFile(JSON.stringify({ ...onboarded, personName: '', quietDays: 'soon', folders: [{ path: '../x', mode: 'skip' }] }))).toEqual({
			...file,
			deviceName: 'BASIA-LAPTOP',
			folders: []
		})
	})

	test("a new person named in the file joins by itself; a device code ignores the name; YAOS or no answer still ask", () => {
		const usable = (kind: JoinInfo['kind']) => ({ state: 'usable', info: info(kind) }) as const
		expect(afterCheck(usable('person'), false, 'Basia')).toEqual({ do: 'join', by: 'Arthur', personName: 'Basia' })
		expect(afterCheck(usable('device'), false, 'Basia')).toEqual({ do: 'join', by: 'Arthur' })
		expect(afterCheck(usable('person'), true, 'Basia')).toEqual({ do: 'ask', why: 'yaos' })
		expect(afterCheck({ state: 'unknown', reason: 'offline' }, false, 'Basia')).toEqual({ do: 'ask', why: 'unknown' })
	})

	test('with a person code it joins with no form, under the names typed in the setup program, and welcomes them', async () => {
		const { ports, did } = world({ joinFile: JSON.stringify(onboarded), answer: person() })
		await runJoinFile(ports)
		expect(did.asked).toEqual([])
		expect(did.joined).toEqual([`${link} as BASIA-LAPTOP by Basia`])
		expect(did.told).toEqual(['Welcome, Basia! This device ("BASIA-LAPTOP") joined the vault "Family". Sync is starting.'])
	})

	test("a device code joins as the code's person, under the file's device name", async () => {
		const { ports, did } = world({ joinFile: JSON.stringify(onboarded) })
		await runJoinFile(ports)
		expect(did.joined).toEqual([`${link} as BASIA-LAPTOP`])
		expect(did.told.at(-1)).toStartWith('Oxidian: this device ("BASIA-LAPTOP") joined')
	})

	test('when the form has to open after all, it opens with the names filled in', async () => {
		const yaos = world({ joinFile: JSON.stringify(onboarded), answer: person(), yaos: true })
		await runJoinFile(yaos.ports)
		expect(yaos.did.joined).toEqual([])
		expect(yaos.askedNames).toEqual([{ personName: 'Basia', deviceName: 'BASIA-LAPTOP' }])

		const failed = world({ joinFile: JSON.stringify(onboarded), answer: person(), joinFails: new SyncError('network', 0) })
		const quiet = console.error
		console.error = () => {}
		try {
			await runJoinFile(failed.ports)
		} finally {
			console.error = quiet
		}
		expect(failed.askedNames).toEqual([{ personName: 'Basia', deviceName: 'BASIA-LAPTOP' }])
	})

	test('what the device keeps goes to the engine only for a join with this very code', async () => {
		const adapter = (text: string | null) => ({
			adapter: {
				exists: async () => text !== null,
				read: async () => text ?? '',
				remove: async () => {}
			}
		})
		const target = { server: file.server, vault: file.vault, code: file.code }
		expect(await joinChoicesFor(adapter(JSON.stringify(onboarded)), target)).toEqual({ folders: onboarded.folders, quietDays: 3 })
		expect(await joinChoicesFor(adapter(JSON.stringify(onboarded)), { ...target, server: `${file.server}/` })).toEqual({
			folders: onboarded.folders,
			quietDays: 3
		})
		// Another link (another code, vault or server): its choices aren't this join's.
		expect(await joinChoicesFor(adapter(JSON.stringify(onboarded)), { ...target, code: 'OtherCode123' })).toBeNull()
		expect(await joinChoicesFor(adapter(JSON.stringify(onboarded)), { ...target, vault: 'work' })).toBeNull()
		expect(await joinChoicesFor(adapter(JSON.stringify(onboarded)), { ...target, server: 'https://other.example.com' })).toBeNull()
		// No file, an unreadable one, or one that chose nothing (the join page's and the phone app's): nothing to apply.
		expect(await joinChoicesFor(adapter(null), target)).toBeNull()
		expect(await joinChoicesFor(adapter('not json'), target)).toBeNull()
		expect(await joinChoicesFor(adapter(JSON.stringify(file)), target)).toBeNull()
		// Only a quiet period: it still applies, with no folder choices.
		expect(await joinChoicesFor(adapter(JSON.stringify({ ...file, quietDays: 0 })), target)).toEqual({ folders: [], quietDays: 0 })
	})
})

describe('joining with an invite keeps the join file\'s choices with the pairing', () => {
	const invite = { server: file.server, vault: file.vault, code: file.code }
	const onboarded = JSON.stringify({ ...file, folders: [{ path: 'Archive', mode: 'skip' }], quietDays: 3 })
	const device = { server: file.server, vault: file.vault, personId: 'p', deviceId: 'd' }

	/** A vault holding `joinFile`, and what claiming and pairing did. */
	function joining(joinFile: string | null) {
		const files = new Map<string, string>(joinFile === null ? [] : [[JOIN_FILE, joinFile]])
		const did = { claimed: [] as string[], paired: [] as DeviceState[], hashes: [] as string[] }
		const ports = {
			adapter: { exists: async (p: string) => files.has(p), read: async (p: string) => files.get(p) ?? '' },
			claim: async (inv: typeof invite, deviceName: string, personName?: string) => {
				did.claimed.push(`${inv.code} as ${deviceName}${personName ? ` by ${personName}` : ''}`)
				// Claiming is what makes the join file a leftover: the choices must have been read before.
				files.delete(JOIN_FILE)
				return { device, keys: { publicKey: 'k', secretKey: 's' } as never }
			},
			paired: async (state: DeviceState, joinedCodeHash: string) => {
				did.paired.push(state)
				did.hashes.push(joinedCodeHash)
			}
		}
		return { ports, did }
	}

	test("the pairing carries what the file says this device keeps, read before the code is used", async () => {
		const { ports, did } = joining(onboarded)
		await joinWith(ports, invite, 'BASIA-LAPTOP', 'Basia')
		expect(did.claimed).toEqual([`${file.code} as BASIA-LAPTOP by Basia`])
		expect(did.paired).toEqual([
			{ device, keys: { publicKey: 'k', secretKey: 's' } as never, deviceName: 'BASIA-LAPTOP', joined: true, joinChoices: { folders: [{ path: 'Archive', mode: 'skip' }], quietDays: 3 } }
		])
	})

	test("the pairing is kept with the hash of the code it was claimed with (the phone app's file list names it), and the code isn't kept", async () => {
		const { ports, did } = joining(null)
		await joinWith(ports, invite, 'Laptop')
		expect(did.hashes).toEqual([await seedCodeHash(invite.code)])
		expect(JSON.stringify(did.paired)).not.toContain(invite.code)
	})

	test('without a join file for this code, the pairing has no choices at all', async () => {
		for (const joinFile of [null, JSON.stringify(file), JSON.stringify({ ...JSON.parse(onboarded), code: 'OtherCode123' })]) {
			const { ports, did } = joining(joinFile)
			await joinWith(ports, invite, 'Laptop')
			expect(did.paired).toHaveLength(1)
			expect('joinChoices' in did.paired[0]).toBe(false)
		}
	})

	test("the join form starts from the file's names, else empty and this device's name", () => {
		expect(joinFormNames({ personName: 'Basia', deviceName: 'BASIA-LAPTOP' }, 'Computer')).toEqual({ personName: 'Basia', deviceName: 'BASIA-LAPTOP' })
		expect(joinFormNames({}, 'Computer')).toEqual({ personName: '', deviceName: 'Computer' })
	})

	test("this plugin's own version takes the choices, so the server's gate lets a vault running it through", () => {
		expect(olderVersion(manifest.version, JOIN_CHOICES_PLUGIN)).toBe(false)
	})

	test("this plugin's own version imports the setup program's file list, so setup may download a vault running it", () => {
		expect(olderVersion(manifest.version, SETUP_SYNC_PLUGIN)).toBe(false)
	})
})
