import { expect, test } from 'bun:test'
import { checkDue, checkPlugin, CHECK_EVERY_MS, latestServer, PLUGIN_REPO, waitingText, type UpdatePorts } from './updater'

const MAIN = 'module.exports = class extends Plugin {};'.padEnd(200, ' ')

/** Whether the person asked. */
const byHand = () => true
const byItself = () => false

function ports(over: Partial<UpdatePorts> & { release?: Record<string, unknown>; files?: Record<string, string> } = {}) {
	const written: [string, string][] = []
	const disk = new Map<string, string>(Object.entries({ ...OLD, ...(over.version ? { 'manifest.json': JSON.stringify({ id: 'project-oxidian', version: over.version }) } : {}) }))
	let reloads = 0
	const files: Record<string, string> = {
		'main.js': MAIN,
		'manifest.json': JSON.stringify({ id: 'project-oxidian', version: '0.2.0', minAppVersion: '1.14.0' }),
		'styles.css': '.x{}',
		...over.files
	}
	const p: UpdatePorts = {
		getJson: async (url) => {
			if (url === `https://api.github.com/repos/${PLUGIN_REPO}/releases/latest`) {
				return over.release ?? { tag_name: '0.2.0', assets: Object.keys(files).map((name) => ({ name, browser_download_url: `https://dl/${name}` })) }
			}
			if (url.includes('project-oxidian-server')) return { version: '0.1.9' }
			throw new Error('unexpected ' + url)
		},
		getText: async (url) => files[url.replace('https://dl/', '')],
		id: 'project-oxidian',
		version: '0.1.0',
		appVersion: '1.15.1',
		installsByItself: async () => true,
		waits: () => {},
		progress: () => {},
		serverProtocol: async () => null,
		alone: (run) => run(false),
		read: async (file) => disk.get(file) ?? null,
		write: async (file, text) => {
			written.push([file, text])
			disk.set(file, text)
		},
		reload: () => void reloads++,
		...over
	}
	return { p, written, disk, reloads: () => reloads }
}

/** The files of the version installed before. */
const OLD = { 'main.js': 'the old code', 'manifest.json': JSON.stringify({ id: 'project-oxidian', version: '0.1.0' }), 'styles.css': '.old{}' }

test('a newer release is downloaded, checked, written with the manifest last, and the plugin reloads', async () => {
	const { p, written, reloads } = ports()
	expect(await checkPlugin(p, byHand)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	expect(written.map(([f]) => f)).toEqual(['styles.css', 'main.js', 'manifest.json'])
	expect(reloads()).toBe(1)
})

test('the same or an older version changes nothing', async () => {
	const { p, written } = ports({ version: '0.2.0' })
	expect(await checkPlugin(p, byHand)).toEqual({ kind: 'current', version: '0.2.0' })
	const older = ports({ version: '0.3.0' })
	expect((await checkPlugin(older.p, byHand)).kind).toBe('current')
	expect(written).toEqual([])
})

test("by itself, the device of someone who isn't an admin only says an update exists; asked, it installs it at once", async () => {
	const member = ports({ installsByItself: async () => false })
	expect(await checkPlugin(member.p, byItself)).toEqual({ kind: 'available', version: '0.2.0', reason: null })
	expect(member.written).toEqual([])
	expect(await checkPlugin(member.p, byHand)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	expect([member.written.length, member.reloads()]).toEqual([3, 1])
})

test('the new files are here and the old code still runs: asked, it reloads into them; by itself it says so, never that the old one is the newest', async () => {
	const files = { 'manifest.json': JSON.stringify({ id: 'project-oxidian', version: '0.2.0' }) }
	const waiting = ports()
	waiting.disk.set('manifest.json', files['manifest.json'])
	expect(await checkPlugin(waiting.p, byItself)).toEqual({ kind: 'available', version: '0.2.0', reason: 'It is on this device already, and starts when Oxidian reloads.' })
	expect(waiting.reloads()).toBe(0)
	expect(await checkPlugin(waiting.p, byHand)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	expect([waiting.written, waiting.reloads()]).toEqual([[], 1])
})

test("a release that can't sync with this device's server stays out, whoever asks", async () => {
	const { p, written } = ports({ serverProtocol: async () => 2 })
	expect(await checkPlugin(p, byHand)).toEqual({ kind: 'available', version: '0.2.0', reason: "It can't sync with your server as it is now; update the server first." })
	expect(written).toEqual([])
	expect((await checkPlugin(ports({ serverProtocol: async () => 1 }).p, byHand)).kind).toBe('installed')
})

test("nothing is written when the release isn't right: another plugin, a mismatched version, an empty main.js, a missing file", async () => {
	for (const files of [
		{ 'manifest.json': JSON.stringify({ id: 'evil', version: '0.2.0' }) } as Record<string, string>,
		{ 'manifest.json': JSON.stringify({ id: 'project-oxidian', version: '0.1.5' }) },
		{ 'main.js': '' }
	]) {
		const { p, written, reloads } = ports({ files })
		expect((await checkPlugin(p, byHand)).kind).toBe('failed')
		expect(written).toEqual([])
		expect(reloads()).toBe(0)
	}
	const missing = ports({ release: { tag_name: '0.2.0', assets: [{ name: 'manifest.json', browser_download_url: 'https://dl/manifest.json' }] } })
	expect(await checkPlugin(missing.p, byHand)).toEqual({ kind: 'failed', message: 'The release lacks main.js.', version: '0.2.0' })
	expect(missing.written).toEqual([])
})

test("a file that doesn't arrive on the disk whole, or can't be written, puts the old ones back, and nothing reloads", async () => {
	for (const bad of ['styles.css', 'main.js', 'manifest.json']) {
		for (const how of ['cut short', 'throws'] as const) {
			const { p, disk, reloads } = ports()
			const write = p.write
			let failed = false
			p.write = async (file, text) => {
				if (file !== bad || failed) return write(file, text)
				failed = true
				await write(file, text.slice(0, 2))
				if (how === 'throws') throw new Error('No space left on device.')
			}
			expect(await checkPlugin(p, byHand)).toEqual({ kind: 'failed', message: how === 'throws' ? 'No space left on device.' : `${bad} could not be written whole.`, version: '0.2.0' })
			expect(Object.fromEntries(disk)).toEqual(OLD)
			expect(reloads()).toBe(0)
		}
	}
})

test("the old files that can't be put back are said along with what went wrong first", async () => {
	const { p } = ports()
	p.write = async () => Promise.reject(new Error('No space left on device.'))
	expect(await checkPlugin(p, byHand)).toEqual({ kind: 'failed', message: 'No space left on device. The old files could not all be put back either: No space left on device.', version: '0.2.0' })
})

test('stopped after any of its writes, it leaves code that loads: the manifest goes last', async () => {
	for (let last = 0; last <= 3; last++) {
		const { p, disk } = ports()
		const write = p.write
		let n = 0
		p.write = (file, text) => (n++ < last ? write(file, text) : new Promise(() => {}))
		await Promise.race([checkPlugin(p, byHand), Bun.sleep(5)])
		expect(disk.get('manifest.json')).toBe(last < 3 ? OLD['manifest.json'] : JSON.stringify({ id: 'project-oxidian', version: '0.2.0', minAppVersion: '1.14.0' }))
		expect(disk.get('main.js')).toBe(last < 2 ? OLD['main.js'] : MAIN)
	}
})

test("every write is made in the updater's turn, none before or after, and the reload only once it is over", async () => {
	let turn = false
	const { p, written } = ports()
	const write = p.write
	p.alone = async (run) => {
		turn = true
		try {
			return await run(false)
		} finally {
			turn = false
		}
	}
	p.write = (file, text) => (expect([file, turn]).toEqual([file, true]), write(file, text))
	let reloaded = false
	p.reload = () => {
		expect(turn).toBe(false)
		reloaded = true
	}
	expect(await checkPlugin(p, byHand)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	expect(written).toHaveLength(3)
	expect(reloaded).toBe(true)
})

test("a build on its way from the vault goes in first: nothing is written over it", async () => {
	const { p, written, reloads } = ports({ alone: (run) => run(true) })
	expect(await checkPlugin(p, byHand)).toEqual({ kind: 'available', version: '0.2.0', reason: 'Another version is on its way from your vault to this device; it goes in first.' })
	expect(written).toEqual([])
	expect(reloads()).toBe(0)
})

test("a build went in from the vault while it waited for its turn: the release goes in only when it is newer than that one", async () => {
	for (const [there, result] of [
		['0.3.0', { kind: 'available', version: '0.3.0', reason: 'It is on this device already, and starts when Oxidian reloads.' }],
		['0.2.0', { kind: 'available', version: '0.2.0', reason: 'It is on this device already, and starts when Oxidian reloads.' }],
		['0.1.5', { kind: 'installed', from: '0.1.0', to: '0.2.0' }]
	] as const) {
		const { p, written, disk, reloads } = ports()
		p.alone = (run) => {
			disk.set('manifest.json', JSON.stringify({ id: 'project-oxidian', version: there }))
			return run(false)
		}
		expect(await checkPlugin(p, byItself)).toEqual(result)
		expect([written.length, reloads()]).toEqual(result.kind === 'installed' ? [3, 1] : [0, 0])
	}
})

test("no build that could start is in the folder, and sync is still to bring it: that isn't an uninstall, and the release goes in, by itself too", async () => {
	for (const asked of [byHand, byItself]) {
		const { p, disk, reloads } = ports()
		disk.clear()
		p.alone = (run) => run(false, () => true)
		expect(await checkPlugin(p, asked)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
		expect([[...disk.keys()].sort(), reloads()]).toEqual([['main.js', 'manifest.json', 'styles.css'], 1])
	}
})

test('a manifest without its main.js, as new as the release or newer: nothing is reloaded into that, the release goes in over it', async () => {
	for (const there of ['0.2.0', '0.3.0']) for (const when of ['before', 'meanwhile']) for (const asked of [byHand, byItself]) {
		const { p, written, disk } = ports()
		const goes = () => (disk.delete('main.js'), disk.set('manifest.json', JSON.stringify({ id: 'project-oxidian', version: there })))
		if (when === 'before') goes()
		p.alone = (run) => (goes(), run(false))
		const reloaded: unknown[] = []
		p.reload = () => void reloaded.push([...disk.keys()].sort())
		expect(await checkPlugin(p, asked)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
		expect([written.length, reloaded]).toEqual([3, [['main.js', 'manifest.json', 'styles.css']]])
	}
})

test('uninstalled while it downloaded: its folder is not written back', async () => {
	const { p, written, disk, reloads } = ports()
	p.alone = (run) => (disk.clear(), run(false))
	expect(await checkPlugin(p, byHand)).toEqual({ kind: 'failed', message: 'Oxidian was uninstalled before its update could go in.', version: '0.2.0' })
	// Sync could have brought the files, and stopped just now.
	p.alone = (run) => run(false, () => false)
	expect((await checkPlugin(p, byHand)).kind).toBe('failed')
	expect([written, reloads()]).toEqual([[], 0])
})

test("its manifest gone or cut off, and the rest there: that is no uninstalling, and the update mends it", async () => {
	for (const manifest of [null, '{"id":']) {
		const { p, disk } = ports()
		if (manifest === null) disk.delete('manifest.json')
		else disk.set('manifest.json', manifest)
		expect((await checkPlugin(p, byHand)).kind).toBe('installed')
		expect(disk.get('manifest.json')).toContain('0.2.0')
	}
})

test('a release needing a newer Obsidian waits', async () => {
	const { p, written } = ports({ files: { 'manifest.json': JSON.stringify({ id: 'project-oxidian', version: '0.2.0', minAppVersion: '1.20.0' }) } })
	expect(await checkPlugin(p, byHand)).toEqual({ kind: 'available', version: '0.2.0', reason: 'It needs Obsidian 1.20.0 or newer.' })
	expect(written).toEqual([])
})

test('a network failure is reported, not thrown, and says whether it was the check or the update that failed', async () => {
	const { p } = ports({ getJson: async () => Promise.reject(new Error('offline')) })
	expect(await checkPlugin(p, byHand)).toEqual({ kind: 'failed', message: 'offline' })
	const later = ports({ getText: async () => Promise.reject(new Error('offline')) })
	expect(await checkPlugin(later.p, byHand)).toEqual({ kind: 'failed', message: 'offline', version: '0.2.0' })
})

test("it says what it is doing, and whether the person asked goes along to whoever gives it its turn", async () => {
	for (const asked of [true, false]) {
		const said: string[] = []
		const { p } = ports({
			progress: (text) => void said.push(text),
			waits: (version) => void said.push(`${version} waits`),
			alone: (run, by) => (said.push(`its turn, asked: ${by}`), run(false))
		})
		expect((await checkPlugin(p, () => asked)).kind).toBe('installed')
		expect(said).toEqual(['Looking for a newer version…', 'Downloading 0.2.0…', '0.2.0 waits', `its turn, asked: ${asked}`, 'Putting 0.2.0 in place…'])
	}
	expect(waitingText('0.2.0', true)).toBe("0.2.0 is downloaded, and goes in as soon as sync is done with the file it's on…")
	expect(waitingText('0.2.0', false)).toBe('0.2.0 is downloaded, and goes in by itself once sync is done with everything it has to do. To have it on this device now, press Update now.')
})

test('the person asks while a check that began by itself is under way: wherever that is, it goes on as theirs', async () => {
	// Asked just as the server says that this person isn't an admin.
	let asked = false
	const member = ports({ installsByItself: async () => ((asked = true), false) })
	expect(await checkPlugin(member.p, () => asked)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })

	// While it downloads: its turn is asked for as theirs.
	asked = false
	const turns: boolean[] = []
	const downloads = ports({ serverProtocol: async () => ((asked = true), null), alone: (run, by) => (turns.push(by), run(false)) })
	expect((await checkPlugin(downloads.p, () => asked)).kind).toBe('installed')
	expect(turns).toEqual([true])

	// While it waits, and sync puts that very version there meanwhile: it only has to reload.
	asked = false
	const waited = ports()
	waited.p.alone = (run) => {
		asked = true
		waited.disk.set('manifest.json', JSON.stringify({ id: 'project-oxidian', version: '0.2.0' }))
		return run(false)
	}
	expect(await checkPlugin(waited.p, () => asked)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	expect([waited.written, waited.reloads()]).toEqual([[], 1])
})

test('the newest server, and when a check is due', async () => {
	expect(await latestServer(ports().p)).toBe('0.1.9')
	expect(checkDue(true, 0, CHECK_EVERY_MS)).toBe(true)
	expect(checkDue(true, 1000, CHECK_EVERY_MS)).toBe(false)
	expect(checkDue(false, 0, CHECK_EVERY_MS * 10)).toBe(false)
})
