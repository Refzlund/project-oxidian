import { expect, test } from 'bun:test'
import { planPlugins, pluginPathKind, PluginSync } from './plugin-sync'

const runs = { runsHere: true }
const base = { desired: ['dataview', 'project-oxidian'], enabled: ['dataview', 'project-oxidian'], installed: { dataview: runs, 'project-oxidian': runs }, changed: [], self: 'project-oxidian' }

test('a plugin added and enabled on another device is turned on here', () => {
	const plan = planPlugins({ ...base, desired: [...base.desired, 'tasks'], installed: { ...base.installed, tasks: runs }, changed: ['tasks'] })
	expect(plan).toEqual({ enable: ['tasks'], disable: [], reload: [], skipped: [], held: [] })
})

test("disabled elsewhere: turned off here; its code isn't reloaded first", () => {
	const plan = planPlugins({ ...base, desired: ['project-oxidian'], changed: ['dataview'] })
	expect(plan.disable).toEqual(['dataview'])
	expect(plan.reload).toEqual([])
})

test('updated elsewhere: reloaded here', () => {
	expect(planPlugins({ ...base, changed: ['dataview'] }).reload).toEqual(['dataview'])
})

test('removed elsewhere (its folder gone): unloaded here', () => {
	const plan = planPlugins({ ...base, desired: ['project-oxidian'], installed: { 'project-oxidian': runs }, changed: ['dataview'] })
	expect(plan.disable).toEqual(['dataview'])
})

test("enabled before its files arrived, or desktop-only on a phone: waits, isn't forced", () => {
	const plan = planPlugins({ ...base, desired: [...base.desired, 'tasks', 'git'], installed: { ...base.installed, git: { runsHere: false } } })
	expect(plan.enable).toEqual([])
	expect(plan.skipped.sort()).toEqual(['git', 'tasks'])
})

test('Oxidian itself is never turned off or reloaded from here (self-update.ts asks the person to reload)', () => {
	expect(planPlugins({ ...base, desired: ['dataview'] }).disable).toEqual([])
	const plan = planPlugins({ ...base, changed: ['project-oxidian'] })
	expect(plan.reload).toEqual([])
	expect(plan.disable).toEqual([])
})

test("an unreadable list switches nothing (it never turns everything off)", () => {
	expect(planPlugins({ ...base, desired: null })).toEqual({ enable: [], disable: [], reload: [], skipped: [], held: [] })
})

test('applied to the running app once sync is quiet: enable, update, disable, and local changes sent', async () => {
	;(globalThis as unknown as { window: typeof globalThis }).window ??= globalThis
	const calls: string[] = []
	let list = '["dataview","tasks","project-oxidian"]'
	const manifests: Record<string, { id: string; name: string; version: string }> = {
		dataview: { id: 'dataview', name: 'Dataview', version: '1' },
		'project-oxidian': { id: 'project-oxidian', name: 'Oxidian', version: '1' }
	}
	let saved = ''
	// Obsidian's requestSaveConfig is a debounce made at start, holding the original saveConfig.
	const save = async () => {
		saved = JSON.stringify([...pm.enabledPlugins])
	}
	// Like Obsidian 1.15: `plugins` is what runs, `enabledPlugins` the saved list; only *AndSave touch the list.
	const pm = {
		manifests,
		plugins: { dataview: {}, 'project-oxidian': {} } as Record<string, object>,
		enabledPlugins: new Set(['dataview', 'project-oxidian']),
		loadManifests: async () => {
			manifests.tasks = { id: 'tasks', name: 'Tasks', version: '1' }
			manifests.calendar = { id: 'calendar', name: 'Calendar', version: '1' }
		},
		enablePlugin: async (id: string) => {
			calls.push(`+${id}`)
			pm.plugins[id] = {}
			return true
		},
		disablePlugin: async (id: string) => {
			calls.push(`-${id}`)
			delete pm.plugins[id]
		},
		saveConfig: save,
		requestSaveConfig: Object.assign(() => void save(), { run: () => void save(), cancel: () => {} }),
		async enablePluginAndSave(id: string) {
			if (await pm.enablePlugin(id)) {
				pm.enabledPlugins.add(id)
				pm.requestSaveConfig()
			}
		}
	}
	const app = { plugins: pm, vault: { configDir: '.obsidian', adapter: { exists: async () => true, read: async () => list } } }
	let busy = true
	const notices: string[] = []
	const sync = new PluginSync(app as never, 'project-oxidian', () => busy, { notify: (m) => notices.push(m), isMobile: false })
	let sent = 0
	sync.watchLocal(() => sent++)

	sync.remoteFile('.obsidian/plugins/tasks/main.js')
	sync.remoteFile('.obsidian/plugins/tasks/manifest.json')
	sync.remoteFile('.obsidian/community-plugins.json')
	sync.remoteFile('.obsidian/plugins/dataview/main.js')
	sync.remoteFile('Notes/a.md')
	await Bun.sleep(1700)
	expect(calls).toEqual([]) // sync still busy: a plugin's files may be half there
	busy = false
	await Bun.sleep(1700)
	expect(calls).toEqual(['-dataview', '+dataview', '+tasks'])
	expect(notices).toEqual(['Plugins synced from another device: turned on Tasks; updated Dataview.'])

	calls.length = 0
	list = '["tasks","project-oxidian"]'
	sync.remoteFile('.obsidian/community-plugins.json')
	await Bun.sleep(1700)
	expect(calls).toEqual(['-dataview'])
	expect(Object.keys(pm.plugins).sort()).toEqual(['project-oxidian', 'tasks'])

	// Applying the same list again changes nothing and says nothing.
	calls.length = 0
	notices.length = 0
	sync.remoteFile('.obsidian/community-plugins.json')
	await Bun.sleep(1700)
	expect(calls).toEqual([])
	expect(notices).toEqual([])

	// The user turns Calendar on here: Obsidian saves the synced list plus Calendar (Dataview stays off), and the
	// save is sent straight away.
	await pm.enablePluginAndSave('calendar')
	expect(JSON.parse(saved)).toEqual(['tasks', 'project-oxidian', 'calendar'])
	expect(sent).toBe(1)
	// A save that changes no plugin (another setting) isn't sent as one.
	await pm.saveConfig()
	expect(sent).toBe(1)
	// Updating a plugin here (same id, new version) is.
	manifests.calendar = { id: 'calendar', name: 'Calendar', version: '2' }
	await pm.saveConfig()
	expect(sent).toBe(2)
	// Obsidian's quit and app-to-background handlers call these on the debounced save.
	expect(typeof (pm.requestSaveConfig as unknown as { run: unknown }).run).toBe('function')
	expect(typeof (pm.requestSaveConfig as unknown as { cancel: unknown }).cancel).toBe('function')
	;(pm.requestSaveConfig as unknown as { run(): void }).run()
	sync.unload()
	manifests.calendar = { id: 'calendar', name: 'Calendar', version: '3' }
	pm.requestSaveConfig()
	expect(sent).toBe(2)
}, 10_000)

test('which paths are plugin files', () => {
	expect(pluginPathKind('.obsidian/community-plugins.json', '.obsidian')).toBe('list')
	expect(pluginPathKind('.obsidian/plugins/dataview/main.js', '.obsidian')).toEqual({ plugin: 'dataview' })
	expect(pluginPathKind('.obsidian/plugins/dataview/data.json', '.obsidian')).toBeNull()
	expect(pluginPathKind('Notes/main.js', '.obsidian')).toBeNull()
})

test("a plugin whose new files haven't all arrived isn't started or reloaded yet, but can still be turned off", () => {
	const plan = planPlugins({
		...base,
		desired: [...base.desired, 'tasks'],
		installed: { ...base.installed, tasks: runs },
		changed: ['tasks', 'dataview', 'project-oxidian'],
		waiting: ['tasks', 'dataview', 'project-oxidian']
	})
	expect(plan.enable).toEqual([])
	expect(plan.reload).toEqual([])
	expect(plan.held.sort()).toEqual(['dataview', 'project-oxidian', 'tasks'])
	expect(planPlugins({ ...base, desired: ['project-oxidian'], changed: ['dataview'], waiting: ['dataview'] }).disable).toEqual(['dataview'])
})

test('a plugin held back (its code not all here) is retried, the person is told once after a while, and it updates when complete', async () => {
	;(globalThis as unknown as { window: typeof globalThis }).window ??= globalThis
	const calls: string[] = []
	const pm = {
		manifests: { dataview: { id: 'dataview', name: 'Dataview', version: '2' }, 'project-oxidian': { id: 'project-oxidian', version: '1' } },
		plugins: { dataview: {}, 'project-oxidian': {} } as Record<string, object>,
		enabledPlugins: new Set(['dataview', 'project-oxidian']),
		loadManifests: async () => {},
		enablePlugin: async (id: string) => (calls.push(`+${id}`), true),
		disablePlugin: async (id: string) => void calls.push(`-${id}`)
	}
	const app = { plugins: pm, vault: { configDir: '.obsidian', adapter: { exists: async () => true, read: async () => '["dataview","project-oxidian"]' } } }
	const notices: string[] = []
	let waiting = true
	const asked: string[] = []
	const sync = new PluginSync(app as never, 'project-oxidian', () => false, {
		notify: (m) => notices.push(m),
		isMobile: false,
		waiting: (dir) => (asked.push(dir), waiting)
	})
	const apply = () => (sync as unknown as { apply(): Promise<void> }).apply()
	sync.remoteFile('.obsidian/plugins/dataview/main.js')
	for (let i = 0; i < 12; i++) await apply()
	expect(calls).toEqual([])
	expect(asked).toContain('.obsidian/plugins/dataview')
	expect(notices).toEqual(["Dataview isn't updated here yet: some of its files haven't synced to this device. See Settings → Oxidian → Sync → Status."])
	waiting = false
	await apply()
	expect(calls).toEqual(['-dataview', '+dataview'])
	sync.unload()
})

test('Obsidian learns the new version of an updated plugin, and that a removed one is gone: it keeps both as they were by itself', async () => {
	;(globalThis as unknown as { window: typeof globalThis }).window ??= globalThis
	const disk: Record<string, { id: string; version: string }> = { dataview: { id: 'dataview', version: '2' }, 'project-oxidian': { id: 'project-oxidian', version: '1' } }
	const known = (id: string) => ({ id, version: '1', dir: `.obsidian/plugins/${id}` })
	const calls: string[] = []
	const pm = {
		manifests: { dataview: known('dataview'), tasks: known('tasks'), 'project-oxidian': known('project-oxidian') } as Record<string, ReturnType<typeof known>>,
		plugins: { dataview: {}, tasks: {}, 'project-oxidian': {} } as Record<string, object>,
		enabledPlugins: new Set(['dataview', 'tasks', 'project-oxidian']),
		loadManifests: async () => {},
		loadManifest: async (dir: string) => void (pm.manifests[dir.split('/')[2]] = { ...disk[dir.split('/')[2]], dir }),
		enablePlugin: async (id: string) => (calls.push(`+${id} ${pm.manifests[id].version}`), true),
		disablePlugin: async (id: string) => void calls.push(`-${id}`)
	}
	const adapter = { exists: async (path: string) => !!disk[path.split('/')[2]], read: async () => '["dataview","tasks","project-oxidian"]' }
	const sync = new PluginSync({ plugins: pm, vault: { configDir: '.obsidian', adapter } } as never, 'project-oxidian', () => false, { notify: () => {}, isMobile: false })
	sync.remoteFile('.obsidian/plugins/dataview/manifest.json')
	sync.remoteFile('.obsidian/plugins/tasks/manifest.json')
	await (sync as unknown as { apply(): Promise<void> }).apply()
	sync.unload()
	expect(calls).toEqual(['-tasks', '-dataview', '+dataview 2'])
	expect(Object.keys(pm.manifests).sort()).toEqual(['dataview', 'project-oxidian'])
})
