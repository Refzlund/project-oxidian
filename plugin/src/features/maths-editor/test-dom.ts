/*
	For tests: happy-dom's DOM as globals, with the two things MathLive needs that happy-dom doesn't
	have, and MathLive's BROWSER build. Bun resolves `mathlive` with the `node` condition, which is
	MathLive's server-side renderer (no `MathfieldElement`); the plugin's build takes the browser one.

	→ GOTCHA: what happy-dom can't show: layout (no sizes, so no baselines, line heights or
	  `getOffsetFromPoint`), fonts (the stand-in reports every font loaded), focus moving on a real click,
	  and phones. Those are open questions in `Docs/Maths editor (design).md`.
*/

import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'
import type { MathLiveModule } from './mathlive-runtime'

export const window = new Window({ url: 'https://oxidian.test/' })

/**
 * Makes this file's DOM the global one (test files share one process, and each sets its own).
 * @returns puts back what was there, for a file that runs before others that need the real `Event`
 */
export function useTestDom(): () => void {
	const doc = window.document as unknown as Document
	// happy-dom has no FontFaceSet; MathLive waits on `document.fonts.ready` and lists `document.fonts`.
	if (!('fonts' in doc)) {
		Object.defineProperty(doc, 'fonts', {
			value: { ready: Promise.resolve(), status: 'loaded', add() {}, check: () => true, load: async () => [], [Symbol.iterator]: [][Symbol.iterator] }
		})
	}
	// happy-dom's window never has the system's focus; the editor treats that as the user switching apps.
	doc.hasFocus = () => true
	const ours = {
		window,
		document: doc,
		navigator: window.navigator,
		HTMLElement: window.HTMLElement,
		customElements: window.customElements,
		Node: window.Node,
		Element: window.Element,
		CustomEvent: window.CustomEvent,
		Event: window.Event,
		UIEvent: window.UIEvent,
		FocusEvent: window.FocusEvent,
		KeyboardEvent: window.KeyboardEvent,
		InputEvent: window.InputEvent,
		// MathLive makes both when it hands a paste on (`ModeEditor.onPaste`).
		ClipboardEvent: window.ClipboardEvent,
		DataTransfer: window.DataTransfer,
		MutationObserver: window.MutationObserver,
		ResizeObserver: window.ResizeObserver,
		DocumentFragment: window.DocumentFragment,
		ShadowRoot: window.ShadowRoot,
		CSSStyleSheet: window.CSSStyleSheet,
		getComputedStyle: window.getComputedStyle.bind(window),
		matchMedia: window.matchMedia.bind(window),
		requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
		cancelAnimationFrame: clearTimeout
	}
	const before = Object.keys(ours).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
	Object.assign(globalThis, ours)
	return () => {
		for (const [name, was] of before) {
			if (was) Object.defineProperty(globalThis, name, was)
			else Reflect.deleteProperty(globalThis, name)
		}
	}
}

/** Where MathLive's browser build is. */
export const mathliveBrowserBuild = join(dirname(createRequire(import.meta.url).resolve('mathlive')), 'mathlive.mjs')

/** Imports MathLive's browser build (the module the plugin's build bundles), on the test DOM. */
export const importMathLive = () => import(mathliveBrowserBuild) as Promise<MathLiveModule>

/** Lets MathLive's `setTimeout` notifications (`input`) and CodeMirror's updates run. */
export const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))
