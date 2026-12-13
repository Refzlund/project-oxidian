import { describe, expect, test } from 'bun:test'
import type { App, MarkdownPostProcessorContext, TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { SheetRangeReference } from '../sheets/address'
import { doc } from '../../testing/obsidian-dom'
import { variablesReadingView } from './reading-view'
import { VariablesService } from './service'

/*
	Renders Reading view's post-processor gets with no place in the note: Live Preview's callouts and table cells,
	another plugin's render (Admonition's block, Dataview's value), a hover preview of a note that isn't there.
	Each `{{…}}` they show works out its end-of-note value, whether or not the note's text on disk writes it
	(autosave lags up to 2 s behind the editor), as it always did. These broke when such a `{{…}}` was left as
	text for want of a pair; a PDF's braces are now kept from showing as `{{` instead (`markdown-escape.ts`).
*/

const here = { path: 'Here.md', extension: 'md', basename: 'Here' }
const budget = { path: 'Budget.md', extension: 'md', basename: 'Budget' }
const on = { enabled: true, readingView: true, livePreview: true }

/**
 * The post-processor's work on one render with no section, its sections' container its own element.
 * @param onDisk - the note's text as the vault reads it; null for a note that isn't there
 * @param html - what the render shows
 */
async function renderUnplaced(onDisk: string | null, html: string): Promise<HTMLElement> {
	const files = onDisk === null ? [budget] : [here, budget]
	const app = {
		vault: { getFileByPath: (path: string) => files.find((f) => f.path === path) ?? null, cachedRead: async () => onDisk ?? '' },
		metadataCache: {
			getFirstLinkpathDest: (link: string) => files.find((f) => f.basename === link) ?? null,
			getFileCache: () => ({ frontmatter: {} })
		}
	} as unknown as App
	const service = new VariablesService(app)
	// Budget's A6 holds 6.
	service.cellReader = (file: TFile, _cells: SheetRangeReference) => (file.path === budget.path ? { value: 6 } : null)
	const plugin = { app, settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
	const el = doc.createElement('div')
	el.innerHTML = html
	const ctx = { sourcePath: here.path, getSectionInfo: () => null, containerEl: el, el }
	await variablesReadingView(plugin, service)(el, ctx as unknown as MarkdownPostProcessorContext)
	return el
}

/** The values a render shows, in order. */
const valuesIn = (el: HTMLElement) => [...el.querySelectorAll('.oxidian-ref')].map((value) => value.textContent)

describe('a {{…}} in a render with no place in the note shows its end-of-note value', () => {
	test('in a Live Preview callout or table cell typed before autosave wrote it to disk', async () => {
		// The disk still has the callout and the table as they were before `{{$total}}` was typed into them.
		const onDisk = '$total = 5\n\n> [!note]\n> Spent so far\n\n| Item | Cost |\n| --- | --- |\n| Hotel | |\n\n$total = 7\n'
		const callout = await renderUnplaced(onDisk, '<div class="callout"><div class="callout-content"><p>Spent so far: {{$total}}</p></div></div>')
		expect(valuesIn(callout)).toEqual(['7'])
		const table = await renderUnplaced(onDisk, '<table><tbody><tr><td>Hotel</td><td>{{$total}}</td></tr></tbody></table>')
		expect(valuesIn(table)).toEqual(['7'])
	})

	test("in another plugin's render of what the note keeps as code (an Admonition block), or of a value it reads", async () => {
		const onDisk = '$total = 5\n\n```ad-note\nSpent so far: {{$total}}\n```\n\nCost:: {{Budget:A6}}\n'
		expect(valuesIn(await renderUnplaced(onDisk, '<div class="admonition-content"><p>Spent so far: {{$total}}</p></div>'))).toEqual(['5'])
		expect(valuesIn(await renderUnplaced(onDisk, '<span class="dataview inline-field-value">{{Budget:A6}}</span>'))).toEqual(['6'])
	})

	test('with no note text to read at all (a hover preview of a note not yet created)', async () => {
		expect(valuesIn(await renderUnplaced(null, '<p>See {{Budget:A6}}</p>'))).toEqual(['6'])
	})
})

describe('a {{…}} the page shows with fewer backslashes than the note writes', () => {
	test('`{{\\$a\\_b}}` shows its value: Markdown drops the `\\_` its pair in the note still has', async () => {
		const note = '$a_b = 5\n\n{{\\$a\\_b}}'
		const app = {
			vault: { getFileByPath: (path: string) => (path === here.path ? here : null), cachedRead: async () => note },
			metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => ({ frontmatter: {} }) }
		} as unknown as App
		const plugin = { app, settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
		const el = doc.createElement('div')
		el.innerHTML = '<p>{{$a_b}}</p>'
		const ctx = { sourcePath: here.path, getSectionInfo: () => ({ text: note, lineStart: 2, lineEnd: 2 }) }
		await variablesReadingView(plugin, new VariablesService(app))(el, ctx as unknown as MarkdownPostProcessorContext)
		expect(valuesIn(el)).toEqual(['5'])
	})
})
