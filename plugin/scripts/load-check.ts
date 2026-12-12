/**
 * Loads a built main.js the way Obsidian does (require, `new Plugin(app, manifest)`, `onload()`) against a
 * stand-in for Obsidian, and fails if loading throws. It catches mistakes that only show at load time, such
 * as using something before it's defined, which unit tests and type checks miss, before the build is
 * installed. It doesn't check behaviour: the stand-in answers every call with another stand-in. It does
 * check that the plugin STARTED: `onload` must have added its settings tab once (the last thing `start.ts`
 * does), so a version check that wrongly refuses this Obsidian fails here too.
 *
 * The stand-in is the Obsidian the build is typed against (the `obsidian` package's version). With `--older`,
 * it is an Obsidian older than the manifest's `minAppVersion` that has only what `main.ts` may use before its
 * version check, and the plugin must load and say so in one notice. Obsidian loads a plugin whatever its
 * `minAppVersion` says, and a bundle that touches a newer API while loading fails with only "Failed to load
 * plugin" (see `src/main.ts`).
 *
 *   bun scripts/load-check.ts dist/main.js [manifest.json] [--older]
 *
 * The manifest handed to the plugin is the plugin's own `manifest.json` unless another is named.
 */
import { plugin } from 'bun'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const older = args.includes('--older')
const [mainArg, manifestArg] = args.filter((a) => !a.startsWith('--'))
const file = resolve(mainArg ?? 'dist/main.js')
const manifest = { ...(await Bun.file(manifestArg ? resolve(manifestArg) : join(import.meta.dir, '..', 'manifest.json')).json()), dir: '' }
/** The Obsidian the build is typed against (the `obsidian` package), which the usual check stands in for. */
const TYPED_VERSION: string = (await Bun.file(Bun.resolveSync('obsidian/package.json', import.meta.dir)).json()).version

/** What the plugin did that shows whether it started: its notices and its settings tabs. */
const shown = { notices: [] as string[], settingTabs: 0 }

/** Anything: callable, constructible, every property is another stand-in, never a promise. */
function anything(name = 'stub'): any {
	const cache = new Map<PropertyKey, unknown>()
	const target = function () {} as unknown as Record<PropertyKey, unknown>
	return new Proxy(target, {
		get(_, key) {
			if (key === 'then') return undefined
			if (key === Symbol.toPrimitive) return () => ''
			if (key === Symbol.iterator) return function* () {}
			if (key === 'prototype') return {}
			if (!cache.has(key)) cache.set(key, anything(`${name}.${String(key)}`))
			return cache.get(key)
		},
		set(_, key, value) {
			cache.set(key, value)
			return true
		},
		apply: () => anything(`${name}()`),
		construct: () => anything(`new ${name}`)
	})
}

class Events {
	on() {
		return {}
	}
	offref() {}
	off() {}
	trigger() {}
}

class Component extends Events {
	register() {}
	registerEvent() {}
	registerInterval(id: number) {
		return id
	}
	registerDomEvent() {}
	addChild<T>(c: T) {
		return c
	}
	load() {}
	unload() {}
}

const onloadErrors: unknown[] = []

class Plugin extends Component {
	app: any
	manifest: any
	constructor(app: any, manifest: any) {
		super()
		this.app = app
		this.manifest = manifest
	}
	async loadData() {
		return null
	}
	async saveData() {}
	addCommand(c: unknown) {
		return c
	}
	addSettingTab() {
		shown.settingTabs++
	}
	addRibbonIcon() {
		return anything('ribbon')
	}
	addStatusBarItem() {
		return anything('statusbar')
	}
	registerView() {}
	registerBasesView() {
		return true
	}
	registerExtensions() {}
	registerMarkdownPostProcessor() {
		return anything('postprocessor')
	}
	registerMarkdownCodeBlockProcessor() {}
	registerEditorExtension() {}
	registerEditorSuggest() {}
	registerObsidianProtocolHandler() {}
}

class Base extends Component {
	constructor(..._args: unknown[]) {
		super()
	}
}

/** Obsidian's `Notice`, writing down what it says. */
class Notice extends Base {
	constructor(message: unknown) {
		super()
		shown.notices.push(String(message))
	}
}

/** @description Whether version `a` is at least `b`, compared number by number. */
function atLeast(a: string, b: string): boolean {
	const [x, y] = [a, b].map((v) => v.split('.').map(Number))
	for (let i = 0; i < Math.max(x.length, y.length); i++) {
		if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
	}
	return true
}

const obsidian: Record<string, unknown> = {
	Plugin,
	Component,
	Events,
	ItemView: Base,
	View: Base,
	MarkdownView: class MarkdownView extends Base {},
	FileView: Base,
	TextFileView: Base,
	WorkspaceLeaf: class WorkspaceLeaf {
		async setViewState() {}
	},
	TFile: class TFile {},
	TFolder: class TFolder {},
	TAbstractFile: class TAbstractFile {},
	Modal: Base,
	Notice,
	PluginSettingTab: Base,
	SettingPage: Base,
	Setting: Base,
	AbstractInputSuggest: Base,
	PopoverSuggest: Base,
	SuggestModal: Base,
	FuzzySuggestModal: Base,
	EditorSuggest: Base,
	SecretComponent: Base,
	MarkdownRenderChild: Base,
	// Bases views (Obsidian 1.10+): the calendar's Month, Week and Schedule views extend it.
	BasesView: Base,
	Platform: { isDesktopApp: true, isMobile: false, isDesktop: true },
	debounce: (fn: (...a: unknown[]) => unknown) => Object.assign((...a: unknown[]) => void a, { cancel() {}, run() {} }),
	requestUrl: async () => anything('response'),
	setIcon() {},
	getLinkpath: (s: string) => s,
	normalizePath: (s: string) => s,
	getLanguage: () => 'en',
	prepareFuzzySearch: () => () => null,
	parseYaml: () => ({}),
	stringifyYaml: () => '',
	// Answers typeset with MathJax ask for it at load (`variables/index.ts`); Obsidian's returns a promise.
	loadMathJax: async () => {},
	editorInfoField: anything('editorInfoField'),
	editorLivePreviewField: anything('editorLivePreviewField'),
	// A minAppVersion above this (a typo such as 1.41.0) would keep the plugin from starting: the check fails.
	apiVersion: TYPED_VERSION,
	requireApiVersion: (version: string) => atLeast(TYPED_VERSION, version)
}

/** The Obsidian of the `--older` check: what installer 1.7.6 runs until it restarts into its own downloaded update. */
const OLDER_VERSION = '1.7.6'

/**
 * An Obsidian older than the manifest asks for. It has only what `main.ts` may use before its version check:
 * every other export is missing, as a newer API is in a real older Obsidian (`require('obsidian').BasesView`
 * is undefined in 1.7.6), so any other module's code running while the plugin loads fails this check.
 */
const olderObsidian = {
	Plugin,
	Notice,
	apiVersion: OLDER_VERSION,
	requireApiVersion: (version: string) => atLeast(OLDER_VERSION, version)
}

plugin({
	name: 'obsidian stand-in',
	setup(build) {
		build.module('obsidian', () => ({
			// In the usual check, anything not listed above is a stand-in too.
			exports: older ? olderObsidian : new Proxy(obsidian, { get: (t, k) => (k in t ? t[k as string] : anything(String(k))) }),
			loader: 'object'
		}))
		build.module('electron', () => ({ exports: { ipcRenderer: anything('ipcRenderer') }, loader: 'object' }))
	}
})

// Obsidian's DOM helpers on globals; the documents and windows are stand-ins.
const g = globalThis as any
g.window ??= g
g.document ??= anything('document')
g.activeDocument ??= g.document
g.activeWindow ??= g
g.navigator ??= { language: 'en' }
g.createEl ??= () => anything('el')
g.createDiv ??= () => anything('div')
g.createSpan ??= () => anything('span')
g.createFragment ??= () => anything('fragment')
// Svelte reads a few DOM getters when it starts.
g.EventTarget ??= class EventTarget {}
g.Node ??= class Node extends g.EventTarget {
	get firstChild() {
		return null
	}
	get nextSibling() {
		return null
	}
}
g.Element ??= class Element extends g.Node {}
for (const name of [
	'HTMLElement',
	'HTMLInputElement',
	'HTMLDivElement',
	'HTMLImageElement',
	'HTMLIFrameElement',
	'SVGElement',
	'Text',
	'Comment',
	'DocumentFragment',
	'Event',
	'CustomEvent',
	'MutationObserver',
	'ResizeObserver',
	'IntersectionObserver'
]) {
	g[name] ??= class {}
}
g.requestAnimationFrame ??= () => 0
g.cancelAnimationFrame ??= () => {}

const app = anything('app')
// What the plugin reads as data rather than calls.
app.metadataTypeManager = {
	registeredTypeWidgets: {},
	assignedWidgets: {},
	async setType() {},
	on: () => ({}),
	trigger() {}
}
app.workspace = new Proxy(
	{
		layoutReady: true,
		onLayoutReady: (cb: () => void) => cb(),
		getLeavesOfType: () => [],
		iterateAllLeaves() {},
		getActiveFile: () => null,
		on: () => ({}),
		offref() {}
	} as Record<string, unknown>,
	{ get: (t, k) => (k in t ? t[k as string] : anything(`workspace.${String(k)}`)) }
)

const watchdog = setTimeout(() => {
	console.error('Load check FAILED: onload() did not finish within 15 seconds.')
	process.exit(1)
}, 15_000)

try {
	const mod = require(file)
	const PluginClass = mod.default ?? mod
	const instance = new PluginClass(app, manifest)
	await instance.onload()
	clearTimeout(watchdog)
	const notices = JSON.stringify(shown.notices)
	if (older) {
		// Loading quietly would leave the person with a plugin that does nothing and no reason why.
		const said = shown.notices.length === 1 && shown.notices[0].includes(OLDER_VERSION) && shown.notices[0].includes(manifest.minAppVersion)
		if (!said) {
			console.error(`Load check FAILED: in Obsidian ${OLDER_VERSION} (older than ${manifest.minAppVersion}) the plugin loaded but didn't say why it isn't running, once and naming both versions. Notices: ${notices}`)
			process.exit(1)
		}
		console.log(`Load check passed: in Obsidian ${OLDER_VERSION} the plugin loads and says it needs ${manifest.minAppVersion}.`)
		process.exit(0)
	}
	// Notices aren't a sign here: against stand-ins the plugin may rightly complain (the join file is a stand-in).
	if (shown.settingTabs !== 1) {
		console.error(`Load check FAILED: in Obsidian ${TYPED_VERSION} onload() ran but the plugin didn't start (settings tabs added: ${shown.settingTabs}; notices: ${notices}).`)
		process.exit(1)
	}
	console.log(`Load check passed: in Obsidian ${TYPED_VERSION} onload() ran without errors and the plugin started.`)
	// The plugin's timers would keep this process running.
	process.exit(0)
} catch (error) {
	onloadErrors.push(error)
	const where = older ? ` in Obsidian ${OLDER_VERSION}, older than the manifest's minAppVersion ${manifest.minAppVersion}` : ''
	console.error(`Load check FAILED: the plugin throws while loading${where}.`)
	console.error(error)
	process.exit(1)
}
