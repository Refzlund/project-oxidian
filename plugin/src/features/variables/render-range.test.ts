import { describe, expect, test } from 'bun:test'
import type { App, MarkdownPostProcessorContext, TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { SheetRangeReference } from '../sheets/address'
import { variablesReadingView } from './reading-view'
import { answerText, answerValueText, renderRangeTable, renderReference, writtenAnswer } from './render'
import { VariablesService } from './service'
import { doc } from '../../testing/obsidian-dom'

// Obsidian's DOM helpers on a happy-dom page (`createSpan`, `el.createEl`, `el.doc`, …).

const noRenderers = { renderers: [] } as unknown as VariablesService

describe('a range as a table', () => {
	test('one row per range row, error cells by their code with the reason on hover', () => {
		const table = renderRangeTable([
			[1, 'a'],
			[0.1 + 0.2, { error: '#DIV/0!', message: 'Divided by zero' }]
		])
		expect(table.className).toBe('oxidian-ref oxidian-ref--range markdown-rendered')
		expect(table.innerHTML).toBe(
			'<table><tbody><tr><td>1</td><td>a</td></tr><tr><td>0.3</td><td aria-label="Divided by zero">#DIV/0!</td></tr></tbody></table>'
		)
	})

	test('a reference to a range is a table on its own, but its values inside a calculation', () => {
		const target = { kind: 'property' as const, note: 'Budget', name: 'A1:B2' }
		const result = { value: [[1, 2], [3, 4]] }
		expect(renderReference(noRenderers, result, 'Budget:A1:B2', target, 'Here.md').querySelector('table')).not.toBeNull()
		const inline = renderReference(noRenderers, result, 'Budget:A1:B2', target, 'Here.md', undefined, true)
		expect(inline.querySelector('table')).toBeNull()
		expect(inline.textContent).toBe('1, 2, 3, 4')
	})

	test('one cell shows its value', () => {
		const target = { kind: 'property' as const, note: 'Budget', name: 'A6' }
		expect(renderReference(noRenderers, { value: 6 }, 'Budget:A6', target, 'Here.md').textContent).toBe('6')
	})
})

describe('answers as shown and as written into a note', () => {
	const query = { expression: '$a < 3', start: 0, end: 8, answerAt: 8, needsSpace: true }

	test('TRUE and FALSE as in Sheets, from a calculation as from a formula', () => {
		expect(answerValueText({ query, result: { value: true } })).toBe('TRUE')
		expect(answerValueText({ query: { ...query, formula: true }, result: { value: false } })).toBe('FALSE')
		expect(answerText({ query, result: { value: 1.5 } })).toBe(' 1.5')
	})

	test('each $ is written as \\$, so the answer opens or closes no inline maths; in code it is written as shown', () => {
		expect(writtenAnswer(' $5 or $6')).toBe(' \\$5 or \\$6')
		expect(writtenAnswer(' \\$5')).toBe(' \\$5')
		expect(writtenAnswer(' 147')).toBe(' 147')
		expect(writtenAnswer(' $5', true)).toBe(' $5')
	})
})

describe('Reading view', () => {
	type FakeFile = { path: string; extension: string; basename: string }
	const budget: FakeFile = { path: 'Budget.md', extension: 'md', basename: 'Budget' }
	const here: FakeFile = { path: 'Here.md', extension: 'md', basename: 'Here' }
	const app = {
		vault: { getFileByPath: (path: string) => [budget, here].find((f) => f.path === path) ?? null },
		metadataCache: {
			getFirstLinkpathDest: (link: string) => (link === 'Budget' ? budget : link === 'Here' ? here : null),
			getFileCache: () => ({ frontmatter: {} })
		}
	} as unknown as App
	const service = new VariablesService(app)
	// Budget's cells hold their row number.
	service.cellReader = (file: TFile, cells: SheetRangeReference) => {
		if (file.path !== budget.path) return null
		const { start, end } = cells.range
		const rows: number[][] = []
		for (let r = start.row; r <= end.row; r++) rows.push(Array.from({ length: end.col - start.col + 1 }, () => r + 1))
		return { value: rows.length === 1 && rows[0].length === 1 ? rows[0][0] : rows }
	}
	const on = { enabled: true, readingView: true, livePreview: true }
	const plugin = { settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
	const postProcess = variablesReadingView(plugin, service)

	/** Renders the note's lines `line` to `lastLine` (0-based) as `html`, the way Obsidian hands a section to the post-processor. */
	function render(note: string, line: number, html: string, lastLine = line): string {
		const el = doc.createElement('div')
		el.innerHTML = html
		const ctx = {
			sourcePath: here.path,
			getSectionInfo: () => ({ text: note, lineStart: line, lineEnd: lastLine })
		} as unknown as MarkdownPostProcessorContext
		service.invalidate()
		void postProcess(el, ctx)
		return el.innerHTML
	}

	test("a formula's answer goes after it", () => {
		expect(render('=SUM(123+24)', 0, '<p>=SUM(123+24)</p>')).toBe('<p>=SUM(123+24)<span class="oxidian-answer"> = 147</span></p>')
		expect(render('Total: =SUM(1, 2) =', 0, '<p>Total: =SUM(1, 2) =</p>')).toBe(
			'<p>Total: =SUM(1, 2) =<span class="oxidian-answer"> 3</span></p>'
		)
	})

	test('a formula Markdown formats (`=2*3*4` gets italics) still gets its answer, after its last part', () => {
		expect(render('=2*3*4', 0, '<p>=2<em>3</em>4</p>')).toBe('<p>=2<em>3</em>4<span class="oxidian-answer"> = 24</span></p>')
		expect(render('Total: =2*3*4 =', 0, '<p>Total: =2<em>3</em>4 =</p>')).toBe(
			'<p>Total: =2<em>3</em>4 =<span class="oxidian-answer"> 24</span></p>'
		)
		// An error marks each part of the formula, the formatting kept.
		expect(render('=$Q1*2*3', 0, '<p>=$Q1<em>2</em>3</p>')).toBe(
			'<p><span class="oxidian-formula--error" aria-label="Q1 is a cell; write {{$Q1}} for a variable of that name">=$Q1</span>' +
				'<em><span class="oxidian-formula--error" aria-label="Q1 is a cell; write {{$Q1}} for a variable of that name">2</span></em>' +
				'<span class="oxidian-formula--error" aria-label="Q1 is a cell; write {{$Q1}} for a variable of that name">3</span></p>'
		)
	})

	test('a calculation Markdown formats gets its answer after its `=`', () => {
		expect(render('2*3*4 =', 0, '<p>2<em>3</em>4 =</p>')).toBe('<p>2<em>3</em>4 =<span class="oxidian-answer"> 24</span></p>')
		expect(render('**2 + 2 =**', 0, '<p><strong>2 + 2 =</strong></p>')).toBe(
			'<p><strong>2 + 2 =<span class="oxidian-answer"> 4</span></strong></p>'
		)
		// Each line of a paragraph (a `<br>` between) is read on its own, as each table cell is.
		expect(render('1 + 1 =\n2 + 2 =', 0, '<p>1 + 1 =<br>2 + 2 =</p>', 1)).toBe(
			'<p>1 + 1 =<span class="oxidian-answer"> 2</span><br>2 + 2 =<span class="oxidian-answer"> 4</span></p>'
		)
		expect(render('| 1 + 1 = | 2 + 2 = |', 0, '<table><tr><td>1 + 1 =</td><td>2 + 2 =</td></tr></table>')).toBe(
			'<table><tbody><tr><td>1 + 1 =</td><td>2 + 2 =<span class="oxidian-answer"> 4</span></td></tr></tbody></table>'
		)
	})

	test('a comparison answers TRUE or FALSE', () => {
		const note = '**\\$a = 2**\n\n\\$a < 3 ='
		expect(render(note, 2, '<p>$a &lt; 3 =</p>')).toBe('<p>$a &lt; 3 =<span class="oxidian-answer"> TRUE</span></p>')
	})

	test('calculations in a plain code block get their answers inside the code, spaced as written', () => {
		const note = '```\n2 + 2 =\n3 * 3 = \n=SUM(1, 2)\n```'
		expect(render(note, 0, '<pre><code>2 + 2 =\n3 * 3 = \n=SUM(1, 2)\n</code></pre>', 4)).toBe(
			'<pre><code>2 + 2 =<span class="oxidian-answer"> 4</span>\n3 * 3 = <span class="oxidian-answer">9</span>\n' +
				'=SUM(1, 2)<span class="oxidian-answer"> = 3</span>\n</code></pre>'
		)
		// In a quote, whose markers the code leaves out; a written answer gets no other.
		const quoted = '> ```\n> 1 + 1 =\n> =SUM(1, 2) = 3\n> ```'
		expect(render(quoted, 0, '<blockquote><pre><code>1 + 1 =\n=SUM(1, 2) = 3\n</code></pre></blockquote>', 3)).toBe(
			'<blockquote><pre><code>1 + 1 =<span class="oxidian-answer"> 2</span>\n=SUM(1, 2) = 3\n</code></pre></blockquote>'
		)
	})

	test('a code-block answer goes at its own line, also when an earlier line reads the same and has none', () => {
		const note = '```\n\\$k * 2 =\n$k = 3\n\\$k * 2 =\n```'
		expect(render(note, 0, '<pre><code>\\$k * 2 =\n$k = 3\n\\$k * 2 =\n</code></pre>', 4)).toBe(
			'<pre><code>\\$k * 2 =<span class="oxidian-answer oxidian-answer--notice" aria-label="$k is not assigned above this line"> ?</span>\n$k = 3\n\\$k * 2 =<span class="oxidian-answer"> 6</span>\n</code></pre>'
		)
		// A block without answers, or with a language, before it is passed by.
		const two = '```js\nx = 2 + 2 =\n```\n```\nx = 2 + 2 =\n```'
		expect(render(two, 0, '<pre><code class="language-js">x = 2 + 2 =\n</code></pre><pre><code>x = 2 + 2 =\n</code></pre>', 5)).toBe(
			'<pre><code class="language-js">x = 2 + 2 =\n</code></pre><pre><code>x = 2 + 2 =<span class="oxidian-answer"> 4</span>\n</code></pre>'
		)
	})

	test('code with a language is no calculation, and inline code stays as written', () => {
		const note = '```js\nx = 2 + 2 =\n```'
		expect(render(note, 0, '<pre><code class="language-js">x = 2 + 2 =\n</code></pre>', 2)).toBe(
			'<pre><code class="language-js">x = 2 + 2 =\n</code></pre>'
		)
		expect(render('`2 + 2 =`', 0, '<p><code>2 + 2 =</code></p>')).toBe('<p><code>2 + 2 =</code></p>')
	})

	test('a written answer gets no other', () => {
		expect(render('=SUM(123+24) = 147', 0, '<p>=SUM(123+24) = 147</p>')).toBe('<p>=SUM(123+24) = 147</p>')
	})

	test('each answer goes after its own formula, also when an earlier one shows none', () => {
		const list = render('- =SUM(1,2) = 3\n- =SUM(1,2)', 0, '<ul><li>=SUM(1,2) = 3</li><li>=SUM(1,2)</li></ul>', 1)
		expect(list).toBe('<ul><li>=SUM(1,2) = 3</li><li>=SUM(1,2)<span class="oxidian-answer"> = 3</span></li></ul>')
		// The same text earlier in the line, mid-word and part of something longer, is not the formula.
		expect(render('x=SUM(1,2)*2 or =SUM(1,2)', 0, '<p>x=SUM(1,2)*2 or =SUM(1,2)</p>')).toBe(
			'<p>x=SUM(1,2)*2 or =SUM(1,2)<span class="oxidian-answer"> = 3</span></p>'
		)
		expect(render('(=SUM(1,2)) and =SUM(1,2)', 0, '<p>(=SUM(1,2)) and =SUM(1,2)</p>')).toBe(
			'<p>(=SUM(1,2)) and =SUM(1,2)<span class="oxidian-answer"> = 3</span></p>'
		)
		const longer = render('- =SUM(1,2)/2 =\n- =SUM(1,2)', 0, '<ul><li>=SUM(1,2)/2 =</li><li>=SUM(1,2)</li></ul>', 1)
		expect(longer).toBe(
			'<ul><li>=SUM(1,2)/2 =<span class="oxidian-answer"> 1.5</span></li><li>=SUM(1,2)<span class="oxidian-answer"> = 3</span></li></ul>'
		)
	})

	test('an error marks the formula, with the reason on hover', () => {
		const html = render('=$Q1 + 1', 0, '<p>=$Q1 + 1</p>')
		expect(html).toBe(
			'<p><span class="oxidian-formula--error" aria-label="Q1 is a cell; write {{$Q1}} for a variable of that name">=$Q1 + 1</span></p>'
		)
	})

	test('a range on its own is a table; inside a formula it is part of the formula', () => {
		expect(render('{{Budget:A1:A2}}', 0, '<p>{{Budget:A1:A2}}</p>')).toBe(
			'<p><span class="oxidian-ref oxidian-ref--range markdown-rendered"><table><tbody><tr><td>1</td></tr><tr><td>2</td></tr></tbody></table></span></p>'
		)
		expect(render('=SUM({{Budget:A1:A3}})', 0, '<p>=SUM({{Budget:A1:A3}})</p>')).toBe(
			'<p>=SUM(<span class="oxidian-ref oxidian-ref--property">1, 2, 3</span>)<span class="oxidian-answer"> = 6</span></p>'
		)
	})

	test('{{=…}} and {{$x = …}} show their value, as a variable does', () => {
		const value = (text: string) => `<strong class="oxidian-ref oxidian-ref--variable oxidian-ref--calculation">${text}</strong>`
		expect(render('{{=SUM(1, 2)}}', 0, '<p>{{=SUM(1, 2)}}</p>')).toBe(`<p>${value('3')}</p>`)
		// Obsidian renders the `\$` auto-escape typed as `$`.
		const note = '{{\\$t = 2 + 3}} then {{=\\$t * 2}} and {{$t}}'
		expect(render(note, 0, '<p>{{$t = 2 + 3}} then {{=$t * 2}} and {{$t}}</p>')).toBe(
			`<p>${value('5')} then ${value('10')} and <strong class="oxidian-ref oxidian-ref--variable">5</strong></p>`
		)
	})

	test('a nested reference in one; an error shows the {{…}} in red with the reason', () => {
		expect(render('{{=SUM({{Budget:A1:A3}})}}', 0, '<p>{{=SUM({{Budget:A1:A3}})}}</p>')).toContain('>6</strong>')
		expect(render('{{=$none + 1}}', 0, '<p>{{=$none + 1}}</p>')).toBe(
			'<p><span class="oxidian-ref oxidian-ref--error" aria-label="$none is not assigned above this line">{{=$none + 1}}</span></p>'
		)
	})

	test('a calculation Markdown split with italics is found across the elements and shown whole', () => {
		const value = (text: string) => `<strong class="oxidian-ref oxidian-ref--variable oxidian-ref--calculation">${text}</strong>`
		const note = '**\\$h = 2** gives {{=\\$h*60*60}} s and {{\\$m = \\$h*60}} min'
		expect(render(note, 0, '<p><strong>$h = 2</strong> gives {{=$h<em>60</em>60}} s and {{$m = $h*60}} min</p>')).toBe(
			`<p><strong>$h = 2</strong> gives ${value('7200')} s and ${value('120')} min</p>`
		)
		// Nothing that only looks like it is touched: other text with the same letters stays.
		expect(render('{{=\\$h*60*60}}', 0, '<p>=$h<em>60</em>60</p>')).toBe('<p>=$h<em>60</em>60</p>')
	})

	test('in an embed, {{$x = …}} shows its variable at the end of the note, not worked out again there', async () => {
		const note = '\\$count = 1\n\n{{\\$count = \\$count + 1}}\n\n{{\\$count = \\$count + 1}}\n\n{{=\\$count * 10}}'
		const embedApp = {
			...app,
			vault: { getFileByPath: () => here, cachedRead: async () => note }
		} as unknown as App
		const embedPlugin = { app: embedApp, settings: plugin.settings } as unknown as OxidianPlugin
		const embedService = new VariablesService(embedApp)
		const el = doc.createElement('div')
		el.innerHTML = '<p>{{$count = $count + 1}}</p><p>{{$count = $count + 1}}</p><p>{{=$count * 10}}</p>'
		const ctx = { sourcePath: here.path, getSectionInfo: () => null } as unknown as MarkdownPostProcessorContext
		await variablesReadingView(embedPlugin, embedService)(el, ctx)
		expect([...el.querySelectorAll('strong')].map((s) => s.textContent)).toEqual(['3', '3', '30'])
	})

	test('the page’s {{…}} pair with the note’s in order: an escaped one stays text, the counted one shows', () => {
		const value = (text: string) => `<strong class="oxidian-ref oxidian-ref--variable oxidian-ref--calculation">${text}</strong>`
		expect(render('\\{{=2}} and {{=2}}', 0, '<p>{{=2}} and {{=2}}</p>')).toBe(`<p>{{=2}} and ${value('2')}</p>`)
		// Also when italics split them.
		const note = '**\\$h = 2** \\{{=\\$h*60*60}} and {{=\\$h*60*60}}'
		expect(render(note, 0, '<p><strong>$h = 2</strong> {{=$h<em>60</em>60}} and {{=$h<em>60</em>60}}</p>')).toBe(
			`<p><strong>$h = 2</strong> {{=$h<em>60</em>60}} and ${value('7200')}</p>`
		)
	})

	test('in an embed, an escaped calculation stays text and one with a | shows its error', async () => {
		const note = '\\{{=1+1}} and {{\\$x = 3|0.00}}'
		const embedApp = { ...app, vault: { getFileByPath: () => here, cachedRead: async () => note } } as unknown as App
		const embedPlugin = { app: embedApp, settings: plugin.settings } as unknown as OxidianPlugin
		const el = doc.createElement('div')
		el.innerHTML = '<p>{{=1+1}} and {{$x = 3|0.00}}</p>'
		const ctx = { sourcePath: here.path, getSectionInfo: () => null } as unknown as MarkdownPostProcessorContext
		await variablesReadingView(embedPlugin, new VariablesService(embedApp))(el, ctx)
		expect(el.innerHTML).toBe(
			'<p>{{=1+1}} and <span class="oxidian-ref oxidian-ref--error" aria-label="A calculation in {{…}} takes no |options.">{{$x = 3|0.00}}</span></p>'
		)
	})

	test('a calculation the scan left out (after \\{{) stays text', () => {
		expect(render('\\{{=1 + 1}}', 0, '<p>{{=1 + 1}}</p>')).toBe('<p>{{=1 + 1}}</p>')
		// One the note doesn't have at all (the page and the note disagree) too.
		expect(render('plain text', 0, '<p>{{=1 + 1}}</p>')).toBe('<p>{{=1 + 1}}</p>')
	})

	test('an assignment of a cell-shaped name is marked with a warning', () => {
		const html = render('**$Q1 = 3**', 0, '<p><strong>$Q1 = 3</strong></p>')
		expect(html).toContain('class="oxidian-assignment--cell-name"')
		expect(html).toContain('aria-label="$Q1 reads as a cell inside formulas; write {{$Q1}} there"')
		// Obsidian shows `aria-label` as its own tooltip; a `title` too would add the browser's on top.
		expect(html).not.toContain('title=')
		expect(render('**$total = 3**', 0, '<p><strong>$total = 3</strong></p>')).toBe('<p><strong>$total = 3</strong></p>')
	})

	test('a plain assignment of a cell-shaped name is marked, starting its line in a paragraph, list or task', () => {
		const warning = 'aria-label="$Q1 reads as a cell inside formulas; write {{$Q1}} there"'
		expect(render('$Q1 = 3', 0, '<p>$Q1 = 3</p>')).toContain(warning)
		expect(render('intro\n$Q1 = 3', 0, '<p>intro<br>\n$Q1 = 3</p>', 1)).toContain(warning)
		expect(render('- [ ] $Q1 = 3', 0, '<ul><li><input type="checkbox">$Q1 = 3</li></ul>')).toContain(warning)
		expect(render('$total = 3', 0, '<p>$total = 3</p>')).toBe('<p>$total = 3</p>')
		// Mid-line it is prose, and the scan agrees: nothing is marked.
		expect(render('Price: $Q1 = 3', 0, '<p>Price: $Q1 = 3</p>')).toBe('<p>Price: $Q1 = 3</p>')
		// Only the text that starts the plain assignment's line: not text after other text, nor inside bold.
		const marks = (note: string, html: string) => render(note, 0, html, 1).split('oxidian-assignment--cell-name').length - 1
		expect(marks('$Q1 = 3\n*x*\\$Q1 = 4', '<p>$Q1 = 3<br>\n<em>x</em>$Q1 = 4</p>')).toBe(1)
		// As auto-escape types it, and unescaped: maths opened by `**$Q1` can't run past the bold's end (as measured).
		expect(marks('**\\$Q1 = 3**\n$Q1 = 4', '<p><strong>$Q1 = 3</strong><br>\n$Q1 = 4</p>')).toBe(2)
		expect(marks('**$Q1 = 3**\n$Q1 = 4', '<p><strong>$Q1 = 3</strong><br>\n$Q1 = 4</p>')).toBe(2)
		// A line that only looks like one: with inline code it is no assignment, so it stays unmarked.
		expect(marks('$Q1 = 3\n\\$Q2 = `x`', '<p>$Q1 = 3<br>\n$Q2 = <code>x</code></p>')).toBe(1)
	})

	/** The values shown in `html` (the section's page), in order, as text. */
	const shownValues = (html: string) => [...html.matchAll(/class="oxidian-ref[^"]*">([^<]*)</g)].map((m) => m[1])

	test('a {{…}} the page hides (a link’s destination, an image, a wikilink’s target) never takes a later one’s pair', () => {
		const note = (hidden: string) => `**\\$x = 1** ${hidden} **\\$x = 2** {{\\$x}}`
		const page = (hidden: string) => `<p><strong>$x = 1</strong> ${hidden} <strong>$x = 2</strong> {{$x}}</p>`
		expect(shownValues(render(note('[a](u{{\\$x}})'), 0, page('<a href="u{{$x}}">a</a>')))).toEqual(['2'])
		expect(shownValues(render(note('![alt {{\\$x}}](i.png)'), 0, page('<span class="internal-embed" alt="alt {{$x}}"></span>')))).toEqual(['2'])
		expect(shownValues(render(note('[[Note{{\\$x}}|al]]'), 0, page('<a href="Note{{$x}}">al</a>')))).toEqual(['2'])
		expect(shownValues(render(note('<span title="{{\\$x}}">t</span>'), 0, page('<span title="{{$x}}">t</span>')))).toEqual(['2'])
		// Not a link (a destination holds no space), so it shows, and pairs where it is.
		const shown = render(note('[a](u {{\\$x}})'), 0, page('[a](u {{$x}})'))
		expect(shownValues(shown)).toEqual(['1', '2'])
	})

	test('a footnote’s {{…}} shows among the page’s footnotes, worked out where its definition sits', () => {
		const note = '\\$x = 1\n\nSee[^1] then {{=14}} and {{\\$x}}\n\n[^1]: note {{=13}}, x is {{\\$x}}\n\n\\$x = 5\n'
		// The paragraph: the definition's {{…}} take none of its pairs.
		expect(shownValues(render(note, 2, '<p>See<sup class="footnote-ref"><a>[1]</a></sup> then {{=14}} and {{$x}}</p>'))).toEqual(['14', '1'])
		// The definition's own section shows nothing; the page's footnotes show its text.
		const footnotes =
			'<section class="footnotes"><hr><ol><li data-footnote-id="fn-1-abc"><p>note {{=13}}, x is {{$x}}<a class="footnote-backref">↩︎</a></p></li></ol></section>'
		expect(shownValues(render(note, 7, footnotes))).toEqual(['13', '1'])
	})

	test('footnotes are listed in the order they are first referred to, inline ones included', () => {
		const note = 'A^[inline {{=2+3}}] and B[^b]\n\n[^a]: unused {{=1}}\n[^b]: second {{=4}}\n'
		const footnotes =
			'<section class="footnotes"><ol><li data-footnote-id="fn-1-x">inline {{=2+3}}</li><li data-footnote-id="fn-2-x"><p>second {{=4}}</p></li></ol></section>'
		expect(shownValues(render(note, 4, footnotes))).toEqual(['5', '4'])
	})

	test('a {{…}} in a raw HTML block stays text and assigns nothing, as bold and plain assignments there', () => {
		const note = '<div>\n{{\\$x = 5}} and {{=1+1}} and {{\\$y}}\n</div>\n\n**\\$y = 2**\n\n{{\\$x}}'
		// Obsidian shows an HTML block's text as written, `\$` included.
		const block = '<div>\n{{\\$x = 5}} and {{=1+1}} and {{\\$y}}\n</div>'
		expect(render(note, 0, block, 2)).toBe(block)
		expect(render(note, 6, '<p>{{$x}}</p>')).toContain('$x is not assigned above this line')
		// Outside one, it assigns.
		expect(shownValues(render('{{\\$x = 5}}\n\n{{\\$x}}', 2, '<p>{{$x}}</p>'))).toEqual(['5'])
	})

	/** What Obsidian's metadata cache holds for `note`: its headings and block ids, with their offsets. */
	const cacheOf = (note: string) => {
		const headings = [...note.matchAll(/^(#{1,6}) (.*)$/gm)].map((m) => ({
			heading: m[2],
			level: m[1].length,
			position: { start: { offset: m.index } }
		}))
		const blocks: Record<string, { position: { start: { offset: number } } }> = {}
		for (const m of note.matchAll(/^.*\^([\w-]+)$/gm)) blocks[m[1]] = { position: { start: { offset: m.index } } }
		return { frontmatter: {}, headings, blocks }
	}

	/**
	 * Post-processes each section of `note` in turn as an embed or hover preview does: no place in the note.
	 * @param src - the embed's link (`Here#Total`), or null for none (a hover preview)
	 * @param shared - whether the sections share a rendering container, as Obsidian's do
	 */
	async function renderEmbed(note: string, sections: string[], { src = 'Here', shared = true }: { src?: string | null; shared?: boolean } = {}) {
		const embedApp = {
			...app,
			vault: { getFileByPath: () => here, cachedRead: async () => note },
			metadataCache: { ...app.metadataCache, getFileCache: () => cacheOf(note) }
		} as unknown as App
		const embedPlugin = { app: embedApp, settings: plugin.settings } as unknown as OxidianPlugin
		const process = variablesReadingView(embedPlugin, new VariablesService(embedApp))
		const embed = doc.createElement('span')
		embed.className = 'internal-embed'
		if (src !== null) embed.setAttribute('src', src)
		const container = embed.appendChild(doc.createElement('div'))
		const shown: string[] = []
		for (const html of sections) {
			const el = container.appendChild(doc.createElement('div'))
			el.innerHTML = html
			const ctx = { sourcePath: here.path, getSectionInfo: () => null, ...(shared ? { containerEl: container } : {}) }
			await process(el, ctx as unknown as MarkdownPostProcessorContext)
			shown.push(el.innerHTML)
		}
		return shown
	}

	test('an embed’s sections each pair with their own run of the note’s {{…}}, not from the note’s top', async () => {
		const value = (text: string) => `<strong class="oxidian-ref oxidian-ref--variable oxidian-ref--calculation">${text}</strong>`
		expect(await renderEmbed('\\{{=2}} top\n\n{{=2}} below', ['<p>{{=2}} top</p>', '<p>{{=2}} below</p>'])).toEqual([
			'<p>{{=2}} top</p>',
			`<p>${value('2')} below</p>`
		])
		expect(await renderEmbed('{{=2}} top\n\n\\{{=2}} below', ['<p>{{=2}} top</p>', '<p>{{=2}} below</p>'])).toEqual([
			`<p>${value('2')} top</p>`,
			'<p>{{=2}} below</p>'
		])
		// A section's run is found by all its {{…}}: here the second section's alone tells it apart.
		const runs = await renderEmbed('\\{{=1}} {{=2}}\n\n{{=1}} {{=3}}', ['<p>{{=1}} {{=3}}</p>'], { src: null, shared: false })
		expect(runs).toEqual([`<p>${value('1')} ${value('3')}</p>`])
	})

	test('a heading’s or block’s embed pairs from where its subpath starts, never from the note’s top', async () => {
		const value = (text: string) => `<strong class="oxidian-ref oxidian-ref--variable oxidian-ref--calculation">${text}</strong>`
		const heading = '<h2 data-heading="Total">Total</h2>'
		const sum = '<p>{{=1+1}}</p>'
		// `![[Here#Total]]`: its first section is the heading.
		expect(await renderEmbed('Write \\{{=1+1}} to show a sum.\n\n## Total\n\n{{=1+1}}', [heading, sum], { src: 'Here#Total' })).toEqual([
			heading,
			`<p>${value('2')}</p>`
		])
		expect(await renderEmbed('{{=1+1}} is the sum.\n\n## Total\n\n\\{{=1+1}}', [heading, sum], { src: 'Here#Total' })).toEqual([heading, sum])
		// By the embed's link alone, with no container shared between sections.
		expect(await renderEmbed('Write \\{{=1+1}} here.\n\n## Total\n\n{{=1+1}}', [sum], { src: 'Here#Total', shared: false })).toEqual([`<p>${value('2')}</p>`])
		// `![[Here#^blk]]`
		const block = '<p>block {{=3}}</p>'
		expect(await renderEmbed('\\{{=3}} top\n\nblock {{=3}} ^blk', [block], { src: 'Here#^blk' })).toEqual([`<p>block ${value('3')}</p>`])
		expect(await renderEmbed('{{=3}} top\n\nblock \\{{=3}} ^blk', [block], { src: 'Here#^blk' })).toEqual([block])
		// A hover preview has no link, but a heading in it tells where it is.
		expect(await renderEmbed('{{=1+1}} is the sum.\n\n## Total\n\n\\{{=1+1}}', [heading, sum], { src: null })).toEqual([heading, sum])
	})

	test('a heading name used twice anchors only by the link’s whole heading path, else not at all', async () => {
		const value = (text: string) => `<strong class="oxidian-ref oxidian-ref--variable oxidian-ref--calculation">${text}</strong>`
		const heading = '<h2 data-heading="Total">Total</h2>'
		const five = '<p>{{=5}}</p>'
		const escapedFirst = '# A\n\n## Total\n\n\\{{=5}}\n\n# B\n\n## Total\n\n{{=5}}'
		const countedFirst = '# A\n\n## Total\n\n{{=5}}\n\n# B\n\n## Total\n\n\\{{=5}}'
		// `![[Here#B#Total]]` names the second one.
		expect(await renderEmbed(escapedFirst, [heading, five], { src: 'Here#B#Total' })).toEqual([heading, `<p>${value('5')}</p>`])
		expect(await renderEmbed(countedFirst, [heading, five], { src: 'Here#B#Total' })).toEqual([heading, five])
		// `![[Here#Total]]` could be either: no anchor, and so no calculation paired with an escaped one.
		expect(await renderEmbed(escapedFirst, [heading, five], { src: 'Here#Total' })).toEqual([heading, `<p>${value('5')}</p>`])
		expect(await renderEmbed(countedFirst, [heading, five], { src: 'Here#Total' })).toEqual([heading, `<p>${value('5')}</p>`])
	})

	test('with nothing telling where a section is, a run that reads the same twice never pairs a calculation with an escaped one', async () => {
		const value = (text: string) => `<strong class="oxidian-ref oxidian-ref--variable oxidian-ref--calculation">${text}</strong>`
		expect(await renderEmbed('\\{{=1+1}} once\n\n{{=1+1}} twice', ['<p>{{=1+1}} twice</p>'], { src: null })).toEqual([
			`<p>${value('2')} twice</p>`
		])
		// Read once only, the run is paired as it is, escaped one included.
		expect(await renderEmbed('\\{{=1+1}} {{=5}}\n\n{{=1+1}} {{=6}}', ['<p>{{=1+1}} {{=5}}</p>'], { src: null })).toEqual([`<p>{{=1+1}} ${value('5')}</p>`])
	})

	test('an escaped calculation split by italics stays text in an embed, even when a counted one reads the same', async () => {
		const note = '**\\$h = 2** {{=\\$h*60*60}}\n\n\\{{=\\$h*60*60}} escaped'
		const sections = ['<p><strong>$h = 2</strong> {{=$h<em>60</em>60}}</p>', '<p>{{=$h<em>60</em>60}} escaped</p>']
		const [first, second] = await renderEmbed(note, sections)
		expect(first).toContain('>7200</strong>')
		expect(second).toBe('<p>{{=$h<em>60</em>60}} escaped</p>')
	})

	test('many calculations split by italics take linear time', () => {
		const count = 3000
		const note = `**\\$h = 2**\n\n${Array.from({ length: count }, () => '{{=\\$h*60*60}}').join(' ')}`
		const html = `<p>${Array.from({ length: count }, () => '{{=$h<em>60</em>60}}').join(' ')}</p>`
		const started = performance.now()
		const out = render(note, 2, html)
		expect(performance.now() - started).toBeLessThan(1500)
		expect(shownValues(out).length).toBe(count)
	})

	describe('Markdown rendered with no section (a canvas card): paired with the text it can read, else text', () => {
		const board = { path: 'Board.canvas', extension: 'canvas', basename: 'Board' }
		/** The post-processor on `html` as a canvas card renders it, the canvas file holding `cards` (null: no file). */
		async function renderCard(html: string, cards: string[] | null): Promise<string> {
			const json = JSON.stringify({ nodes: (cards ?? []).map((text, i) => ({ id: `c${i}`, type: 'text', text })) })
			const canvasApp = { ...app, vault: { getFileByPath: () => (cards ? board : null), cachedRead: async () => json } } as unknown as App
			const canvasPlugin = { app: canvasApp, settings: plugin.settings } as unknown as OxidianPlugin
			const el = doc.createElement('div')
			el.innerHTML = html
			const ctx = { sourcePath: board.path, getSectionInfo: () => null } as unknown as MarkdownPostProcessorContext
			const canvasService = new VariablesService(canvasApp)
			canvasService.cellReader = service.cellReader
			await variablesReadingView(canvasPlugin, canvasService)(el, ctx)
			return el.innerHTML
		}

		test('a canvas card still works out its calculations and references, from the canvas file’s cards', async () => {
			const card = 'Sum {{=SUM(1, 2)}} and {{Budget:A6}}'
			expect(shownValues(await renderCard('<p>Sum {{=SUM(1, 2)}} and {{Budget:A6}}</p>', [card]))).toEqual(['3', '6'])
		})

		test('one a card writes escaped (`\\{\\{`, as a PDF’s words are) stays text', async () => {
			expect(await renderCard('<p>See {{Budget:A6}}</p>', ['See \\{\\{Budget:A6}}'])).toBe('<p>See {{Budget:A6}}</p>')
		})

		test('with no text to read (no such file), every {{…}} stays text', async () => {
			const html = '<p>Sum {{=SUM(1, 2)}} and {{Budget:A6}}</p>'
			expect(await renderCard(html, null)).toBe(html)
		})
	})

	test('a canvas card rendered with its own text (no note path) works out its variables too', () => {
		const card = 'Sum {{=SUM(1, 2)}}\n\n{{\\$x = 5}} then {{\\$x}}'
		const el = doc.createElement('div')
		el.innerHTML = '<p>{{$x = 5}} then {{$x}}</p>'
		const ctx = { sourcePath: '', getSectionInfo: () => ({ text: card, lineStart: 2, lineEnd: 2 }) } as unknown as MarkdownPostProcessorContext
		void postProcess(el, ctx)
		expect(shownValues(el.innerHTML)).toEqual(['5', '5'])
	})

	describe('a {{…}} the page shows but the note never wrote (an escaped `\\{\\{`, which renders as `{{`) stays text', () => {
		// A quote of a PDF's words as *Copy quote* writes them: every `{` escaped, so the note holds no `{{…}}`.
		// Inert references shaped as the page shows them (nothing here reads another note but the fake Budget).
		const note = '**\\$total = 100**\n\n> [!quote]\n> Price \\{\\{\\$total}}, cell \\{\\{Budget:A6}}, picture \\{\\{\\$total|64}}, sum \\{\\{=1+1}}\n> — [[P.pdf#page=1|p. 1]]\n\n**\\$total = 200**'
		const page = '<div class="callout"><div class="callout-content"><p>Price {{$total}}, cell {{Budget:A6}}, picture {{$total|64}}, sum {{=1+1}}<br>— <a>p. 1</a></p></div></div>'

		test('in a note: neither a reference nor a calculation is worked out', () => {
			const shown = render(note, 2, page, 4)
			expect(shown).not.toContain('oxidian-ref')
			expect(shown).toContain('Price {{$total}}, cell {{Budget:A6}}, picture {{$total|64}}, sum {{=1+1}}')
		})

		test('in an embed or a hover preview too', async () => {
			const embedApp = { ...app, vault: { getFileByPath: () => here, cachedRead: async () => note } } as unknown as App
			const embedPlugin = { app: embedApp, settings: plugin.settings } as unknown as OxidianPlugin
			const el = doc.createElement('div')
			el.innerHTML = page
			const ctx = { sourcePath: here.path, getSectionInfo: () => null } as unknown as MarkdownPostProcessorContext
			await variablesReadingView(embedPlugin, new VariablesService(embedApp))(el, ctx)
			expect(el.innerHTML).not.toContain('oxidian-ref')
		})

		test('a reference the note writes still shows; the one beside it that the note only shows does not', () => {
			const written = '**\\$total = 100**\n\nNow {{\\$total}} and \\{\\{\\$total}}'
			expect(shownValues(render(written, 2, '<p>Now {{$total}} and {{$total}}</p>'))).toEqual(['100'])
		})

		test('one before the note’s own takes its place in order, so it stays text and the note’s own shows', () => {
			const note = '**\\$total = 100**\n\nPrice \\{\\{\\$total}} and mine {{\\$total}}'
			const shown = render(note, 2, '<p>Price {{$total}} and mine {{$total}}</p>')
			expect(shown).toStartWith('<p>Price {{$total}} and mine <strong')
			expect(shownValues(shown)).toEqual(['100'])
		})

		test('in an embed too', async () => {
			const note = '**\\$total = 100**\n\nPrice \\{\\{\\$total}} and mine {{\\$total}}'
			const embedApp = { ...app, vault: { getFileByPath: () => here, cachedRead: async () => note } } as unknown as App
			const embedPlugin = { app: embedApp, settings: plugin.settings } as unknown as OxidianPlugin
			const el = doc.createElement('div')
			el.innerHTML = '<p>Price {{$total}} and mine {{$total}}</p>'
			const ctx = { sourcePath: here.path, getSectionInfo: () => null } as unknown as MarkdownPostProcessorContext
			await variablesReadingView(embedPlugin, new VariablesService(embedApp))(el, ctx)
			expect(el.innerHTML).toStartWith('<p>Price {{$total}} and mine <strong')
		})
	})
})
