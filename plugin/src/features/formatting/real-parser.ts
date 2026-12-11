/**
 * For tests: Obsidian's own Markdown tokenizer (its CodeMirror 5 "markdown" mode, copied out of the
 * installed app into a file outside this repository, since it isn't ours to ship), run as a CodeMirror 6
 * stream parser the way Obsidian runs it. Without the outer HyperMD layer, which only adds line classes
 * and resets inline formatting in tables. Tests using it are skipped when the file isn't there.
 *
 * The file: `OBSIDIAN_MARKDOWN_MODE`, or `obs-markdown.js` in OpenCode's temp folder.
 */
import { StreamLanguage } from '@codemirror/language'
import { EditorSelection, EditorState, type Extension } from '@codemirror/state'
import { Tag } from '@lezer/highlight'

export const markdownModePath =
	process.env.OBSIDIAN_MARKDOWN_MODE ?? `${process.env.LOCALAPPDATA ?? ''}/Temp/opencode/obs-markdown.js`.replace(/\\/g, '/')

export const hasRealParser = await Bun.file(markdownModePath).exists()
if (!hasRealParser) console.warn(`Skipping the tests with Obsidian's own parser: no ${markdownModePath}`)

/** Obsidian's Markdown mode itself (CodeMirror 5), once loaded: its `token` can be wrapped in tests. */
export let realMarkdownMode: { token: any; startState: (...args: unknown[]) => unknown } | null = null

/**
 * CodeMirror 5's `overlay.js` (`overlayMode`, MIT-licensed, kept in `fixtures/` as Obsidian ships it):
 * Obsidian's editor runs the Markdown mode under an overlay. `OBSIDIAN_OVERLAY_MODE` points elsewhere.
 */
export const overlayModePath = process.env.OBSIDIAN_OVERLAY_MODE ?? new URL('./fixtures/codemirror5-overlay.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
export const hasRealOverlay = hasRealParser && (await Bun.file(overlayModePath).exists())

/**
 * A fresh Markdown mode under an overlay, as Obsidian runs it (its own mode object, so wrapping it doesn't
 * touch `realMarkdownMode`). The overlay steps one character at a time and styles the word "red" `overlay`,
 * so the two modes stop at different places, as they do in Obsidian.
 */
export let realOverlayMode: { token: any; startState: (...args: unknown[]) => unknown } | null = null

async function load(): Promise<StreamLanguage<unknown> | null> {
	if (!hasRealParser) return null
	const modes: Record<string, any> = {}
	const mimes: Record<string, any> = {}
	const CM: any = {
		Pass: {},
		modes,
		mimeModes: mimes,
		defineMode: (name: string, factory: any) => (modes[name] = factory),
		defineMIME: (mime: string, spec: any) => (mimes[mime] = spec),
		getMode(cfg: any, spec: any): any {
			if (typeof spec === 'string' && mimes[spec]) spec = mimes[spec]
			const name = typeof spec === 'string' ? spec : spec?.name
			const factory = modes[name]
			if (!factory) return { name: 'null', token: (s: any) => (s.skipToEnd(), null) }
			const mode = factory(cfg, typeof spec === 'string' ? {} : spec)
			mode.name = name
			return mode
		},
		startState: (mode: any, a?: any, b?: any) => (mode.startState ? mode.startState(a, b) : true),
		copyState(mode: any, state: any) {
			if (state === true) return state
			if (mode.copyState) return mode.copyState(state)
			const copy: any = {}
			for (const k in state) copy[k] = Array.isArray(state[k]) ? state[k].concat([]) : state[k]
			return copy
		},
		innerMode(mode: any, state: any) {
			while (mode.innerMode) {
				const info = mode.innerMode(state)
				if (!info || info.mode == mode) break
				state = info.state
				mode = info.mode
			}
			return { mode, state }
		}
	}
	const source = await Bun.file(markdownModePath).text()
	new Function('CodeMirror', 'exports', 'module', 'define', source)(CM, undefined, undefined, undefined)
	const md = CM.getMode(
		{ indentUnit: 4 },
		{
			name: 'markdown',
			highlightFormatting: true,
			strikethrough: true,
			highlight: true,
			taskLists: true,
			// As Obsidian configures it: inline code is `inline-code`, not the mode's `comment`.
			tokenTypeOverrides: { code: 'inline-code' }
		}
	)
	realMarkdownMode = md
	if (hasRealOverlay) {
		new Function('CodeMirror', 'exports', 'module', 'define', await Bun.file(overlayModePath).text())(CM, undefined, undefined, undefined)
		const base = CM.getMode({ indentUnit: 4 }, { name: 'markdown', highlightFormatting: true, strikethrough: true, highlight: true, taskLists: true, tokenTypeOverrides: { code: 'inline-code' } })
		const stepper = {
			startState: () => ({}),
			token: (stream: any) => {
				if (stream.match(/^red/)) return 'overlay'
				stream.next()
				return null
			}
		}
		realOverlayMode = CM.overlayMode(base, stepper)
		overlayLanguage = languageOf(realOverlayMode)
	}
	return languageOf(md)
}

let overlayLanguage: StreamLanguage<unknown> | null = null

function languageOf(md: any): StreamLanguage<unknown> {
	const CMcopy = (s: any) => (md.copyState ? md.copyState(s) : { ...s })
	const sorted = (t: string | null) => (t ? t.split(' ').filter(Boolean).sort().join(' ') : null)
	const tags: Record<string, Tag> = {}
	const tokenTable = new Proxy({}, { get: (_t, k: string) => (tags[k] ??= Tag.define()) })
	return StreamLanguage.define<any>({
		tokenTable,
		startState: () => md.startState(),
		copyState: (s) => CMcopy(s),
		token: (stream: any, state) => {
			stream.lookAhead ??= () => null
			return sorted(md.token(stream, state))
		},
		blankLine: (state) => md.blankLine?.(state)
	})
}

const language = await load()

/** Like `realEditorState`, with the Markdown mode under an overlay, as in Obsidian (raw: no selection marks). */
export function realOverlayEditorState(doc: string, extensions: Extension = []): EditorState {
	return EditorState.create({ doc, extensions: [overlayLanguage!, extensions] })
}

/** Like `editorState` in test-editor.ts, with Obsidian's parser (`raw`: no cursor or selection marks). */
export function realEditorState(doc: string, extensions: Extension = [], raw = false): EditorState {
	if (raw) return EditorState.create({ doc, extensions: [language!, extensions] })
	const cursor = doc.includes('|')
	const a = doc.search(cursor ? /\|/ : /[|[]/)
	const text = doc.replace(cursor ? /\|/g : /[|[\]]/g, '')
	const b = cursor ? a : doc.indexOf(']') - 1
	return EditorState.create({
		doc: text,
		selection: a < 0 ? undefined : EditorSelection.range(a, b),
		extensions: [language!, extensions]
	})
}
