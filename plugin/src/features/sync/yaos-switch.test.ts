import { expect, test } from 'bun:test'
import { backupFolder, backupSkips, isYaosConflict, removeYaos, yaosState, type YaosDeps } from './yaos-switch'

function fake(over: Partial<YaosDeps> = {}) {
	const folders = new Set(['.obsidian/plugins/yaos', '.obsidian/plugins/dataview'])
	const dbs = ['yaos:vault-1', 'yaos-server-receipt', 'oxidian-sync/v/p', 'yaosish']
	const calls: string[] = []
	const pm = {
		manifests: { yaos: {}, dataview: {} } as Record<string, unknown>,
		enabledPlugins: new Set(['yaos', 'dataview']),
		disablePluginAndSave: async (id: string) => {
			calls.push(`off ${id}`)
			pm.enabledPlugins.delete(id)
		},
		disablePlugin: async () => {}
	}
	const deps: YaosDeps = {
		configDir: '.obsidian',
		exists: async (p) => folders.has(p),
		removeFolder: async (p) => void (folders.delete(p), calls.push(`rm ${p}`)),
		plugins: pm,
		databases: async () => dbs.map((name) => ({ name })),
		deleteDatabase: async (name) => void (dbs.splice(dbs.indexOf(name), 1), calls.push(`db ${name}`)),
		...over
	}
	return { deps, folders, dbs, calls, pm }
}

test("YAOS's conflict files are recognised, other files aren't", () => {
	expect(isYaosConflict('Notes/Plan (YAOS conflict - crdt from Phone 2026-12-01T10:00:00Z).md')).toBe(true)
	expect(isYaosConflict('Plan (YAOS conflict - disk from Laptop 2026-12-01).md')).toBe(true)
	expect(isYaosConflict('Projects/Oxidian/Test File 1 (YAOS conflict 2026-11-30).md')).toBe(true)
	// As found in this vault.
	expect(isYaosConflict('+/Untitled (YAOS conflict - crdt from device-mxeacbwz 2026-12-08T19-54-24Z).md')).toBe(true)
	expect(isYaosConflict('Claude (YAOS conflict - crdt from device-mxeacbwz 2026-12-08T17-17-01Z) 2.md')).toBe(true)
	expect(isYaosConflict('Notes/Plan.md')).toBe(false)
	expect(isYaosConflict('Notes/Plan (conflict Basia Phone 2026-12-09 1530).md')).toBe(false)
	expect(isYaosConflict('Notes (YAOS conflict)/Plan.md')).toBe(false)
})

test('found when enabled, when only installed, and not when gone', async () => {
	const { deps, pm, folders } = fake()
	expect(await yaosState(deps)).toEqual({ installed: true, enabled: true })
	pm.enabledPlugins.delete('yaos')
	expect(await yaosState(deps)).toEqual({ installed: true, enabled: false })
	delete pm.manifests.yaos
	expect(await yaosState(deps)).toEqual({ installed: true, enabled: false })
	folders.delete('.obsidian/plugins/yaos')
	expect(await yaosState(deps)).toEqual({ installed: false, enabled: false })
})

test('removing YAOS turns it off (saved), deletes its folder and only its databases, and leaves other plugins', async () => {
	const { deps, folders, dbs, calls, pm } = fake()
	const done = await removeYaos(deps)
	expect(done).toEqual({ turnedOff: true, folder: true, databases: ['yaos:vault-1', 'yaos-server-receipt'] })
	expect(calls).toEqual(['off yaos', 'rm .obsidian/plugins/yaos', 'db yaos:vault-1', 'db yaos-server-receipt'])
	expect(folders.has('.obsidian/plugins/dataview')).toBe(true)
	expect(pm.enabledPlugins.has('dataview')).toBe(true)
	expect(dbs).toEqual(['oxidian-sync/v/p', 'yaosish'])
	expect(await yaosState(deps)).toEqual({ installed: false, enabled: false })
	// Again: nothing left to do, no error.
	expect(await removeYaos(deps)).toEqual({ turnedOff: false, folder: false, databases: [] })
})

test('without a database list (older platforms) the rest is still done', async () => {
	const { deps, folders } = fake({ databases: undefined })
	expect((await removeYaos(deps)).databases).toEqual([])
	expect(folders.has('.obsidian/plugins/yaos')).toBe(false)
})

test('the backup goes next to the vault folder, never inside it, and skips node_modules', () => {
	const at = new Date(2026, 11, 10, 9, 5)
	expect(backupFolder('C:\\Users\\Arthur\\Documents\\Vault\\', at)).toBe('C:\\Users\\Arthur\\Documents\\Vault (backup before Oxidian sync 2026-12-10 0905)')
	expect(backupFolder('/home/a/Vault', at).startsWith('/home/a/Vault/')).toBe(false)
	expect(backupSkips('node_modules')).toBe(true)
	expect(backupSkips('.obsidian')).toBe(false)
})
