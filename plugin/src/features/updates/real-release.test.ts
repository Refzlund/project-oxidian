import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPlugin, latestServer, type UpdatePorts } from './updater'

/**
 * Against the real published releases (needs the network; set OXIDIAN_OFFLINE=1 to skip): a device on an older
 * version downloads the latest release, checks it and writes it, as it would into its plugin folder.
 */
test.skipIf(!!process.env.OXIDIAN_OFFLINE)('updates from the real latest release on GitHub', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'oxidian-update-'))
	let reloaded = false
	const ports: UpdatePorts = {
		getJson: async (url) => {
			const res = await fetch(url, { headers: { accept: 'application/vnd.github+json' } })
			if (!res.ok) throw new Error(`${url}: ${res.status}`)
			return res.json()
		},
		getText: async (url) => {
			const res = await fetch(url)
			if (!res.ok) throw new Error(`${url}: ${res.status}`)
			return res.text()
		},
		id: 'project-oxidian',
		version: '0.0.9',
		appVersion: '1.15.1',
		installsByItself: async () => true,
		serverProtocol: async () => null,
		alone: (run) => run(false),
		read: async (file) => ((await Bun.file(join(dir, file)).exists()) ? Bun.file(join(dir, file)).text() : null),
		write: (file, text) => Bun.write(join(dir, file), text).then(() => {}),
		reload: () => void (reloaded = true),
		waits: () => {},
		progress: () => {}
	}
	try {
		// The build it updates from: with no files there, Oxidian was uninstalled and nothing is written.
		await Bun.write(join(dir, 'manifest.json'), JSON.stringify({ id: 'project-oxidian', version: '0.0.9' }))
		await Bun.write(join(dir, 'main.js'), 'old')
		const result = await checkPlugin(ports, () => true)
		expect(result.kind).toBe('installed')
		const manifest = await Bun.file(join(dir, 'manifest.json')).json()
		expect(manifest.id).toBe('project-oxidian')
		expect(result.kind === 'installed' && result.to).toBe(manifest.version)
		expect((await Bun.file(join(dir, 'main.js')).text()).length).toBeGreaterThan(1000)
		expect(reloaded).toBe(true)
		// The same version installed: nothing to do.
		expect((await checkPlugin({ ...ports, version: manifest.version }, () => true)).kind).toBe('current')
		expect(await latestServer(ports)).toMatch(/^\d+\.\d+\.\d+$/)
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
}, 60_000)
