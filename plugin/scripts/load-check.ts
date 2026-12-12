/**
 * Loads a built main.js the way Obsidian does (require, `new Plugin(app, manifest)`, `onload()`) against a
 * stand-in for Obsidian, and fails if loading throws. It catches mistakes that only show at load time, such
 * as using something before it's defined, which unit tests and type checks miss, before the build is
 * installed. It doesn't check behaviour: the stand-in answers every call with another stand-in.
 *
 *   bun scripts/load-check.ts dist/main.js
 */
import { plugin } from 'bun'
import { resolve } from 'node:path'

const file = resolve(process.argv[2] ?? 'dist/main.js')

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
	addSettingTab() {}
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
	Notice: Base,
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
	editorLivePreviewField: anything('editorLivePreviewField')
}

plugin({
	name: 'obsidian stand-in',
	setup(build) {
		build.module('obsidian', () => ({
			// Anything not listed above is a stand-in too.
			exports: new Proxy(obsidian, { get: (t, k) => (k in t ? t[k as string] : anything(String(k))) }),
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
	const instance = new PluginClass(app, { id: 'project-oxidian', version: '0.0.0', dir: '' })
	await instance.onload()
	clearTimeout(watchdog)
	console.log('Load check passed: onload() ran without errors.')
	// The plugin's timers would keep this process running.
	process.exit(0)
} catch (error) {
	onloadErrors.push(error)
	console.error('Load check FAILED: the plugin throws while loading.')
	console.error(error)
	process.exit(1)
}
