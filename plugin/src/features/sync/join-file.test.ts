import { describe, expect, test } from 'bun:test'
import { JOIN_CHOICES_PLUGIN, JOIN_FILE, olderVersion, seedCodeHash, SETUP_PENDING_FILE, SETUP_SYNC_PLUGIN, SyncError, type JoinInfo } from '@oxidian/protocol'
import manifest from '../../../manifest.json'
import { FOLDER_ID_FILE, folderIdIn, wasGiven } from '@oxidian/sync-client'
import { loadDevice, type DeviceState } from './device-store'
import { inviteLink } from './invite'
import {
	afterCheck,
	askAgainMs,
	askJoinMessage,
	checkJoinCode,
	joinChoicesFor,
	joinedNotStartedMessage,
	joinFormNames,
	joinWith,
	notYoursMessage,
	planJoinFile,
	readJoinFile,
	runJoinFile,
	settlePairing,
	setupPendingMessage,
	setupWelcomeMessage,
	tidyJoinFile,
	unusableJoinMessage,
	welcomesSetupPairing,
	type InfoFetch,
	type SettlePorts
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
	test('a device that has joined no vault yet checks the code', () => {
		expect(planJoinFile(null, file)).toBe('check')
		expect(planJoinFile(null, null)).toBe('invalid')
	})

	test('it never runs on a device that has joined: a file for its very vault is told apart from any other', () => {
		expect(planJoinFile({ server: file.server, vault: file.vault }, file)).toBe('this-vault')
		expect(planJoinFile({ server: `${file.server}/`, vault: file.vault }, file)).toBe('this-vault')
		// Someone else's vault, or an unreadable file, is left alone.
		expect(planJoinFile({ server: file.server, vault: 'work' }, file)).toBe('none')
		expect(planJoinFile({ server: 'https://other.example.com', vault: file.vault }, file)).toBe('none')
		expect(planJoinFile({ server: file.server, vault: file.vault }, null)).toBe('none')
	})

	test("a device code joins by itself; a new person is asked their name; a used one is reported, naming who made it when known", () => {
		expect(afterCheck({ state: 'usable', info: info('device') }, false)).toEqual({ do: 'join', by: 'Arthur' })
		expect(afterCheck({ state: 'usable', info: info('person') }, false)).toEqual({ do: 'ask', why: 'name' })
		expect(afterCheck({ state: 'unusable' }, false)).toEqual({ do: 'unusable' })
		expect(unusableJoinMessage('Arthur')).toContain('Ask Arthur for a new one')
		expect(unusableJoinMessage()).toContain('Ask whoever invited you for a new one')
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
	/** The setup program's pending marker (absent: none). */
	pending?: string
	/** The folder's id (absent: none), and the one that the pairing's database recorded. */
	folderId?: string
	recorded?: string
	paired?: { server: string; vault: string } | null
	answer?: Response
	joinFails?: unknown
	/** The join claims and keeps the pairing, then fails (syncing couldn't start). */
	pairedThenFails?: unknown
	yaos?: boolean
}) {
	const files = new Map<string, string>()
	if (opts.joinFile !== null) files.set(JOIN_FILE, opts.joinFile ?? JSON.stringify(file))
	if (opts.pending !== undefined) files.set(SETUP_PENDING_FILE, opts.pending)
	if (opts.folderId !== undefined) files.set(FOLDER_ID_FILE, opts.folderId)
	let stored: unknown = opts.paired
		? { device: { ...opts.paired, personId: 'p', deviceId: 'd' }, keys: { publicKey: 'k' }, deviceName: 'Old laptop' }
		: null
	const did = { asked: [] as string[], fetched: [] as string[], joined: [] as string[], told: [] as string[], removed: [] as string[] }
	/** The names each `ask` filled the form with. */
	const askedNames: unknown[] = []
	/** Whether each notice stays until dismissed. */
	const sticky: boolean[] = []
	const ports: SettlePorts = {
		app: { loadLocalStorage: () => stored },
		adapter: {
			exists: async (p) => files.has(p),
			read: async (p) => files.get(p) ?? Promise.reject(new Error('missing')),
			write: async (p, text) => void files.set(p, text),
			remove: async (p) => {
				did.removed.push(p)
				files.delete(p)
			}
		},
		isOver: () => false,
		recordedFolder: async () => opts.recorded ?? null,
		letGo: async () => void (stored = null),
		fetch: async (url) => {
			did.fetched.push(url)
			return opts.answer ?? new Response(JSON.stringify(info('device')))
		},
		yaosEnabled: () => !!opts.yaos,
		deviceName: () => 'New laptop',
		// As SyncController.join does: claim, save the pairing, then tidy the join file.
		join: async (link, deviceName, personName) => {
			did.joined.push(`${link} as ${deviceName}${personName ? ` by ${personName}` : ''}`)
			if (opts.joinFails) throw opts.joinFails
			stored = { device: { server: file.server, vault: file.vault, personId: 'p', deviceId: 'new' }, keys: { publicKey: 'k' }, deviceName }
			if (opts.pairedThenFails) throw opts.pairedThenFails
			await tidyJoinFile(ports)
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
	/** What came of it, and what is there then: which device's pairing, the join file, the folder's id, and what was done. */
	async function settled(opts: Parameters<typeof world>[0], over: (ports: SettlePorts) => Partial<SettlePorts> = () => ({})) {
		const { ports, files, did } = world({ paired: here, ...opts })
		const quiet = console.error
		const errors: string[] = []
		console.error = (text: string) => void errors.push(text)
		try {
			const { go, ...rest } = await settlePairing({ ...ports, ...over(ports) }, 30)
			return { go, ...rest, device: loadDevice(ports.app)?.device.deviceId ?? null, file: files.has(JOIN_FILE), id: folderIdIn(files.get(FOLDER_ID_FILE) ?? ''), did, errors }
		} finally {
			console.error = quiet
		}
	}

	test('a folder whose id the database recorded is its own: a join file in it goes, whoever it is for, and nobody is asked', async () => {
		const own = await settled({ folderId: 'SameFolder12\n', recorded: 'SameFolder12', answer: usable('device', 'someone-else') })
		expect(own).toMatchObject({ go: 'start', device: 'd', file: false, did: { fetched: [], joined: [], told: [] } })
		// (One for another vault isn't its business.)
		expect(await settled({ paired: { ...here, vault: 'work' }, folderId: 'SameFolder12', recorded: 'SameFolder12' })).toMatchObject({ go: 'start', device: 'd', file: true, did: { fetched: [] } })
	})

	test('a folder with no id gets one before the server is asked, so its files are not taken for the old ones whatever comes after', async () => {
		for (const recorded of [undefined, 'OldFolder12']) {
			const { ports, files } = world({ paired: here, recorded })
			let id: string | null = null
			await settlePairing({
				...ports,
				fetch: async () => {
					id = folderIdIn(files.get(FOLDER_ID_FILE) ?? '')
					throw new TypeError('Failed to fetch')
				}
			})
			expect(id).not.toBeNull()
			expect(id!).toBe(folderIdIn(files.get(FOLDER_ID_FILE)!)!)
			// It goes on saying that nothing was known of the folder, if nothing was.
			expect(wasGiven(id!)).toBe(!recorded)
		}
		// One that it has stays, and one that can't be used counts as none.
		expect((await settled({ folderId: 'NewFolder12', answer: used() })).id).toBe('NewFolder12')
		expect((await settled({ folderId: '?', answer: used() })).id).not.toBeNull()
	})

	test('a code for a device that can still be used was never used by this pairing: the device joins anew with the file', async () => {
		for (const ids of [{}, { folderId: 'NewFolder12' }, { recorded: 'OldFolder12' }, { folderId: 'NewFolder12', recorded: 'OldFolder12' }])
			expect(await settled({ ...ids, answer: usable('device') })).toMatchObject({ go: 'joined', device: 'new', file: false })
	})

	test('for another person only where an id says that the folder is new; else the pairing stays, the file goes, and the person is told', async () => {
		const answer = () => usable('device', 'someone-else')
		for (const ids of [{ folderId: 'NewFolder12' }, { recorded: 'OldFolder12' }, { folderId: 'given-NewFolder12', recorded: 'OldFolder12' }]) expect(await settled({ ...ids, answer: answer() })).toMatchObject({ go: 'joined', device: 'new' })
		// (The second: Oxidian gave it that id at an earlier try, and nothing had been known.)
		for (const ids of [{}, { folderId: 'given-NewFolder12' }])
			expect(await settled({ ...ids, answer: answer() })).toMatchObject({ go: 'start', device: 'd', file: false, did: { joined: [], told: [notYoursMessage('Basia')] } })
	})

	test('a code that was used, or is for a new person, leaves the pairing, and the leftover file goes', async () => {
		for (const answer of [used(), usable('person')]) expect(await settled({ folderId: 'NewFolder12', answer })).toMatchObject({ go: 'start', device: 'd', file: false, did: { joined: [], told: [] } })
	})

	test('without a word from the server nothing is touched, and sync waits', async () => {
		const says = [
			[() => Promise.reject(new TypeError('Failed to fetch')), 'Failed to fetch'],
			[async () => new Response(null, { status: 503 }), 'the server answered 503'],
			[async () => new Response(null, { status: 404 }), 'the server answered 404'],
			[() => new Promise<Response>(() => {}), 'the server gave no answer']
		] as const
		for (const [fetch, why] of says) expect(await settled({}, () => ({ fetch }))).toMatchObject({ go: 'wait', why, device: 'd', file: true })
	})

	test('as long as joining fails, the pairing it had stays, and it is tried again; joined but not started, it is told and left at that', async () => {
		expect(await settled({ joinFails: new SyncError('network', 0) })).toMatchObject({ go: 'wait', why: new SyncError('network', 0).message, device: 'd', file: true, did: { told: [] } })
		expect(await settled({ pairedThenFails: new Error('disk full') })).toMatchObject({ go: 'joined', device: 'new', did: { told: [joinedNotStartedMessage('New laptop', 'disk full', 'Family')] } })
	})

	test('with YAOS on it never joins by itself: the pairing is let go of, and the person finishes in settings as on any new device', async () => {
		expect(await settled({ yaos: true })).toMatchObject({ go: 'start', device: null, file: true, did: { joined: [] } })
	})

	test('one that was unpaired, or joined anew, while the server was asked is left alone, and so is the file', async () => {
		for (const answer of [usable('device'), used()])
			for (const now of [null, { device: { ...here, personId: 'p', deviceId: 'new' }, keys: { publicKey: 'k' }, deviceName: 'Phone' }]) {
				let asked = false
				const left = await settled({}, (ports) => ({
					app: { loadLocalStorage: (key: string) => (asked ? now : ports.app.loadLocalStorage(key)) as unknown },
					fetch: async () => ((asked = true), answer.clone())
				}))
				expect(left).toMatchObject({ go: 'start', file: true, did: { joined: [] } })
			}
	})

	test('Oxidian switched off while the server was asked does nothing more: its next instance may be at work', async () => {
		for (const opts of [{ answer: usable('device') }, { answer: used() }, { yaos: true }]) {
			let asked = false
			const left = await settled(opts, (ports) => ({ isOver: () => asked, fetch: async (url) => ((asked = true), ports.fetch(url)) }))
			expect(left).toMatchObject({ device: 'd', file: true, did: { joined: [], removed: [], told: [] } })
		}
		const { ports, did } = world({})
		let asked = false
		await runJoinFile({ ...ports, isOver: () => asked, fetch: async (url) => ((asked = true), ports.fetch(url)) })
		expect(did).toMatchObject({ joined: [], asked: [], told: [] })
	})

	test('no server is asked without a pairing, without a join file, or with one for another vault or that can’t be understood', async () => {
		for (const [opts, isThere] of [[{ paired: null }, true], [{ joinFile: null }, false], [{ paired: { ...here, vault: 'work' } }, true], [{ joinFile: 'not json' }, true]] as const)
			expect(await settled(opts)).toMatchObject({ go: 'start', file: isThere, id: null, did: { fetched: [] } })
	})

	test('a join file that can’t be deleted keeps sync from nothing, and is reported; nor does one that is gone meanwhile', async () => {
		const locked = (ports: SettlePorts) => ({ adapter: { ...ports.adapter, remove: async () => Promise.reject(new Error('EBUSY')) } })
		for (const opts of [{ folderId: 'SameFolder12', recorded: 'SameFolder12' }, { answer: used() }]) {
			const left = await settled(opts, locked)
			expect(left).toMatchObject({ go: 'start', device: 'd', file: true })
			expect(left.errors).toHaveLength(1)
		}
		const gone = (ports: SettlePorts) => {
			let looked = false
			return { adapter: { ...ports.adapter, exists: async (path: string) => (path === JOIN_FILE ? !looked && (looked = true) : ports.adapter.exists(path)), read: async () => Promise.reject(new Error('ENOENT')) } }
		}
		expect(await settled({}, gone)).toMatchObject({ go: 'start', device: 'd', did: { fetched: [] } })
	})

	test('a join file that can’t be read from the disk says nothing of whose folder it is: that is thrown', async () => {
		await expect(settled({}, (ports) => ({ adapter: { ...ports.adapter, read: async () => Promise.reject(new Error('disk')) } }))).rejects.toThrow('disk')
	})

	test('it is asked again after two seconds, then ever later, up to a minute', () => {
		expect([1, 2, 3, 5, 6, 60].map(askAgainMs)).toEqual([2_000, 4_000, 8_000, 32_000, 60_000, 60_000])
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

	test('a new device with a device code joins by itself under its default name, and the file is gone afterwards', async () => {
		const { ports, files, did } = world({})
		await runJoinFile(ports)
		expect(did.fetched).toEqual(['https://sync.example.com/join/family/AbCd1234_x/info'])
		expect(did.joined).toEqual([`${inviteLink(file.server, file.vault, file.code)} as New laptop`])
		expect(files.has(JOIN_FILE)).toBe(false)
		expect(did.told.at(-1)).toContain('joined the vault "Family"')
		// And the next start does nothing more.
		const again = { ...did, fetched: [...did.fetched] }
		await runJoinFile(ports)
		expect(did.fetched).toEqual(again.fetched)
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
		const { ports, files, did } = world({ joinFile: JSON.stringify(onboarded), answer: person() })
		await runJoinFile(ports)
		expect(did.asked).toEqual([])
		expect(did.joined).toEqual([`${link} as BASIA-LAPTOP by Basia`])
		expect(did.told).toEqual(['Welcome, Basia! This device ("BASIA-LAPTOP") joined the vault "Family". Sync is starting.'])
		expect(files.has(JOIN_FILE)).toBe(false)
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
