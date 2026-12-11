import { expect, test } from 'bun:test'
import { checkDue, checkPlugin, CHECK_EVERY_MS, latestServer, PLUGIN_REPO, type UpdatePorts } from './updater'

const MAIN = 'module.exports = class extends Plugin {};'.padEnd(200, ' ')

function ports(over: Partial<UpdatePorts> & { release?: Record<string, unknown>; files?: Record<string, string> } = {}) {
	const written: [string, string][] = []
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
		mayInstall: async () => ({ ok: true }),
		write: async (file, text) => void written.push([file, text]),
		reload: () => void reloads++,
		...over
	}
	return { p, written, reloads: () => reloads }
}

test('a newer release is downloaded, checked, written with the manifest last, and the plugin reloads', async () => {
	const { p, written, reloads } = ports()
	expect(await checkPlugin(p, true)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	expect(written.map(([f]) => f)).toEqual(['styles.css', 'main.js', 'manifest.json'])
	expect(reloads()).toBe(1)
})

test('the same or an older version changes nothing', async () => {
	const { p, written } = ports({ version: '0.2.0' })
	expect(await checkPlugin(p, true)).toEqual({ kind: 'current', version: '0.2.0' })
	const older = ports({ version: '0.3.0' })
	expect((await checkPlugin(older.p, true)).kind).toBe('current')
	expect(written).toEqual([])
})

test('with automatic updates off, or on a device that may not install, it only says an update exists', async () => {
	expect(await checkPlugin(ports().p, false)).toEqual({ kind: 'available', version: '0.2.0', reason: 'Automatic updates are off.' })
	const member = ports({ mayInstall: async () => ({ ok: false, reason: "Your vault's admins update its plugins." }) })
	expect(await checkPlugin(member.p, true)).toEqual({ kind: 'available', version: '0.2.0', reason: "Your vault's admins update its plugins." })
	expect(member.written).toEqual([])
})

test("nothing is written when the release isn't right: another plugin, a mismatched version, an empty main.js, a missing file", async () => {
	for (const files of [
		{ 'manifest.json': JSON.stringify({ id: 'evil', version: '0.2.0' }) } as Record<string, string>,
		{ 'manifest.json': JSON.stringify({ id: 'project-oxidian', version: '0.1.5' }) },
		{ 'main.js': '' }
	]) {
		const { p, written, reloads } = ports({ files })
		expect((await checkPlugin(p, true)).kind).toBe('failed')
		expect(written).toEqual([])
		expect(reloads()).toBe(0)
	}
	const missing = ports({ release: { tag_name: '0.2.0', assets: [{ name: 'manifest.json', browser_download_url: 'https://dl/manifest.json' }] } })
	expect(await checkPlugin(missing.p, true)).toEqual({ kind: 'failed', message: 'The release lacks main.js.' })
	expect(missing.written).toEqual([])
})

test('a release needing a newer Obsidian waits', async () => {
	const { p, written } = ports({ files: { 'manifest.json': JSON.stringify({ id: 'project-oxidian', version: '0.2.0', minAppVersion: '1.20.0' }) } })
	expect(await checkPlugin(p, true)).toEqual({ kind: 'available', version: '0.2.0', reason: 'It needs Obsidian 1.20.0 or newer.' })
	expect(written).toEqual([])
})

test('a network failure is reported, not thrown', async () => {
	const { p } = ports({ getJson: async () => Promise.reject(new Error('offline')) })
	expect(await checkPlugin(p, true)).toEqual({ kind: 'failed', message: 'offline' })
})

test('the newest server, and when a check is due', async () => {
	expect(await latestServer(ports().p)).toBe('0.1.9')
	expect(checkDue(true, 0, CHECK_EVERY_MS)).toBe(true)
	expect(checkDue(true, 1000, CHECK_EVERY_MS)).toBe(false)
	expect(checkDue(false, 0, CHECK_EVERY_MS * 10)).toBe(false)
})
