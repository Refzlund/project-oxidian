/*
	──────────────────────────────
	  Headless maths measurements
	──────────────────────────────
	What can be measured without Obsidian, in Bun (JavaScriptCore, as on iOS; desktop and Android
	run V8, so treat these as relative figures):
	- a build's size, raw and gzipped;
	- how long main.js takes to parse, and to evaluate its top level (each in a fresh process, as
	  Obsidian loads it once per start);
	- what parsing the worker code as a string literal costs, against parsing it as code;
	- the engine: start-up, round trips and the heavy examples, through the same `measureMathEngine`
	  as the "Measure maths engine" command, in a Blob-URL worker and on the main-thread fallback.

	  bun scripts/measure-math.ts [main.js …]      # sizes and load times for each, then the engine
	  bun scripts/measure-math.ts --load main.js   # one process's load times, as JSON (used by the above)

	→ NOTE: "evaluate" runs main.js's top level only, not `onload`. CodeMirror is loaded before the
	  clock starts (Obsidian has it loaded already); `obsidian` and `electron` are inert stand-ins.
*/

import { browserPlatform } from '../src/features/math/engines/browser-platform'
import { MathHost } from '../src/features/math/engines/host'
import { measureMathEngine, measurementText } from '../src/features/math/measure'
import { buildMathWorker } from './math-worker'

/** How many fresh processes each load time is the median of. */
const runs = 7

/** Anything at all: callable, constructible, every property another stand-in. For main.js's imports. */
function inert(): unknown {
	const target = function () {} as unknown as object
	return new Proxy(target, {
		get: (_, key) => (key === 'then' ? undefined : key === Symbol.toPrimitive ? () => '' : key === 'prototype' ? {} : inert()),
		apply: () => inert(),
		construct: () => inert() as object
	})
}

/**
 * @description Times one load of a CommonJS bundle in this process.
 * @param file - the bundle's path
 * @returns milliseconds to parse it (`new Function`) and to run its top level
 */
async function loadOnce(file: string): Promise<{ parseMs: number; evaluateMs: number }> {
	const text = await Bun.file(file).text()
	// The DOM names main.js's top level (Svelte, mostly) touches, as `load-check.ts` stands them in.
	const globals = globalThis as Record<string, unknown>
	globals.window ??= globalThis
	globals.document ??= inert()
	globals.activeDocument ??= globals.document
	globals.navigator ??= { language: 'en' }
	// Svelte reads these two getters off Node.prototype when it starts.
	globals.Node ??= class Node {
		get firstChild() {
			return null
		}
		get nextSibling() {
			return null
		}
	}
	globals.Element ??= class Element extends (globals.Node as typeof Object) {}
	const dom = ['EventTarget', 'HTMLElement', 'HTMLInputElement', 'HTMLDivElement', 'HTMLImageElement', 'HTMLIFrameElement']
	for (const name of [...dom, 'SVGElement', 'Text', 'Comment', 'DocumentFragment', 'Event', 'CustomEvent']) {
		globals[name] ??= class {}
	}
	for (const name of ['MutationObserver', 'ResizeObserver', 'IntersectionObserver']) globals[name] ??= class {}
	globals.requestAnimationFrame ??= () => 0
	globals.cancelAnimationFrame ??= () => {}

	// Obsidian has its CodeMirror loaded already: load the real packages before the clock starts.
	// `obsidian` and `electron` have no code to load here, so they get the stand-in.
	const externals = new Map<string, unknown>()
	for (const [, name] of text.matchAll(/require\(["`]([^"`]+)["`]\)/g)) {
		if (name) externals.set(name, name === 'obsidian' || name === 'electron' ? inert() : require(name))
	}

	const parseStart = performance.now()
	const wrapper = new Function('module', 'exports', 'require', text)
	const parseMs = performance.now() - parseStart

	const module = { exports: {} }
	const evaluateStart = performance.now()
	wrapper(module, module.exports, (name: string) => externals.get(name) ?? inert())
	return { parseMs, evaluateMs: performance.now() - evaluateStart }
}

/** The median of some numbers. */
function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b)
	return sorted[Math.floor(sorted.length / 2)] as number
}

/** Size and median load times of one bundle, each load in a fresh process. */
async function bundleReport(file: string): Promise<string> {
	const bytes = await Bun.file(file).bytes()
	const loads: { parseMs: number; evaluateMs: number }[] = []
	for (let i = 0; i < runs; i++) {
		const child = Bun.spawnSync([process.execPath, import.meta.path, '--load', file], { stdout: 'pipe', stderr: 'pipe' })
		if (child.exitCode !== 0) throw new Error(`Loading ${file} failed:\n${child.stderr.toString()}`)
		loads.push(JSON.parse(child.stdout.toString()))
	}
	const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`
	return [
		file,
		`  size       ${kb(bytes.length)} (gzip ${kb(Bun.gzipSync(bytes).length)})`,
		`  parse      ${median(loads.map((load) => load.parseMs)).toFixed(1)} ms   (median of ${runs} fresh processes)`,
		`  evaluate   ${median(loads.map((load) => load.evaluateMs)).toFixed(1)} ms`
	].join('\n')
}

/**
 * @description What shipping the worker as a string saves main.js: parsing the source as a string literal
 * (what main.js does) against parsing it as code (what inlining the libraries would do). Each run adds a
 * different comment so no parse is reused.
 * @param source - the worker's code
 * @returns two report lines, medians of `runs` parses in this process
 */
function sourceParseReport(source: string): string {
	const time = (text: (i: number) => string, params: string[]) => {
		const times: number[] = []
		for (let i = 0; i < runs; i++) {
			const body = text(i)
			const start = performance.now()
			new Function(...params, body)
			times.push(performance.now() - start)
		}
		return median(times).toFixed(1)
	}
	const literal = JSON.stringify(source)
	return [
		`Worker code parsed as a string literal: ${time((i) => `return ${literal} // ${i}`, [])} ms`,
		`Worker code parsed as code:             ${time((i) => `${source}\n// ${i}`, ['self'])} ms`
	].join('\n')
}

/** Measures the engine through a fresh host; `workers: false` takes Bun's Worker away to measure the fallback. */
async function engineReport(source: string, workers: boolean): Promise<string> {
	const platform = browserPlatform(0)
	const host = new MathHost(source, workers ? platform : { ...platform, startWorker: () => null }, {
		timeLimitMs: 60_000,
		idleMs: 60_000
	})
	try {
		return measurementText(await measureMathEngine(host, source, () => performance.now()))
	} finally {
		host.dispose()
	}
}

if (process.argv[2] === '--load') {
	console.log(JSON.stringify(await loadOnce(process.argv[3] as string)))
	process.exit(0)
}

for (const file of process.argv.slice(2)) console.log(`\n${await bundleReport(file)}`)

const buildStart = performance.now()
const source = await buildMathWorker()
console.log(`\nWorker build (Bun.build): ${(performance.now() - buildStart).toFixed(0)} ms`)
console.log(`${sourceParseReport(source)}\n`)
console.log(`In a Blob-URL worker:\n${await engineReport(source, true)}\n`)
console.log(`On the main thread (fallback):\n${await engineReport(source, false)}\n`)
process.exit(0)
