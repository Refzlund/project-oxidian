import { describe, expect, test } from 'bun:test'
import type { App, MarkdownPostProcessorContext } from 'obsidian'
import type OxidianPlugin from '../../main'
import { doc } from '../../testing/obsidian-dom'
import { variablesReadingView } from './reading-view'
import { VariablesService } from './service'

/*
	Answers in an embedded note (`![[Note]]`) and a hover preview (`reading-view.ts` `embedAnswers`): Obsidian
	renders the note's sections with no place in it, so each section's calculations are paired in order with
	the embedded note's own answers, worked out with its own variables, and shown read-only.
*/

const here = { path: 'Here.md', extension: 'md', basename: 'Here' }
const on = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' }

/** What Obsidian's metadata cache holds for `note`: its headings with their offsets. */
const cacheOf = (note: string) => ({
	frontmatter: {},
	headings: [...note.matchAll(/^(#{1,6}) (.*)$/gm)].map((m) => ({ heading: m[2], level: m[1].length, position: { start: { offset: m.index } } })),
	blocks: {}
})

/** Obsidian's rendered maths: what MathJax draws stands in as the LaTeX itself. */
const maths = (latex: string) => `<span class="math math-inline is-loaded"><mjx-container>${latex}</mjx-container></span>`

/** An answer as Reading view shows it after its `=`. */
const answer = (text: string) => `<span class="oxidian-answer"> ${text}</span>`

/**
 * Post-processes each section of `note` in turn as an embed or hover preview does: no place in the note.
 * @param src - the embed's link (`Here#Total`), or null for none (a hover preview)
 * @param shared - whether the sections share a rendering container, as Obsidian's do
 * @param math - the maths settings
 * @param together - hand every section over before any is done, as Obsidian does, rather than one by one
 */
async function renderEmbed(
	note: string,
	sections: string[],
	{ src = 'Here', shared = true, math = on, together = false }: { src?: string | null; shared?: boolean; math?: typeof on; together?: boolean } = {}
) {
	const app = {
		vault: { getFileByPath: () => here, cachedRead: async () => note },
		metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => cacheOf(note) }
	} as unknown as App
	const plugin = { app, settings: { data: { variables: on, math } } } as unknown as OxidianPlugin
	const process = variablesReadingView(plugin, new VariablesService(app))
	const embed = doc.createElement('span')
	embed.className = 'internal-embed'
	if (src !== null) embed.setAttribute('src', src)
	const container = embed.appendChild(doc.createElement('div'))
	const elements: HTMLElement[] = []
	const working: unknown[] = []
	for (const html of sections) {
		const el = container.appendChild(doc.createElement('div'))
		el.innerHTML = html
		elements.push(el)
		const ctx = { sourcePath: here.path, getSectionInfo: () => null, ...(shared ? { containerEl: container } : {}) }
		const done = process(el, ctx as unknown as MarkdownPostProcessorContext)
		if (together) working.push(done)
		else await done
	}
	await Promise.all(working)
	return elements.map((el) => el.innerHTML)
}

describe('answers in an embed or hover preview', () => {
	test('a calculation shows its answer, worked out with the embedded note’s own variables', async () => {
		const note = '**$x = 2**\n\n$x * 3 =\n\n2 + 2 ='
		expect(await renderEmbed(note, ['<p><strong>$x = 2</strong></p>', '<p>$x * 3 =</p>', '<p>2 + 2 =</p>'])).toEqual([
			'<p><strong>$x = 2</strong></p>',
			`<p>$x * 3 =${answer('6')}</p>`,
			`<p>2 + 2 =${answer('4')}</p>`
		])
	})

	test('the same calculation twice answers as at each place, in order', async () => {
		const note = '**$x = 2**\n\n$x =\n\n**$x = 5**\n\n$x ='
		const sections = ['<p><strong>$x = 2</strong></p>', '<p>$x =</p>', '<p><strong>$x = 5</strong></p>', '<p>$x =</p>']
		expect(await renderEmbed(note, sections)).toEqual([sections[0], `<p>$x =${answer('2')}</p>`, sections[2], `<p>$x =${answer('5')}</p>`])
	})

	test('a heading’s embed answers from where its heading is, never with a calculation above it', async () => {
		const note = '**$x = 2**\n\n$x =\n\n## Later\n\n**$x = 5**\n\n$x ='
		const heading = '<h2 data-heading="Later">Later</h2>'
		expect(await renderEmbed(note, [heading, '<p><strong>$x = 5</strong></p>', '<p>$x =</p>'], { src: 'Here#Later' })).toEqual([
			heading,
			'<p><strong>$x = 5</strong></p>',
			`<p>$x =${answer('5')}</p>`
		])
	})

	test('with no place known, a calculation that answers differently elsewhere in the note shows nothing', async () => {
		const note = '**$x = 2**\n\n$x =\n\n**$x = 5**\n\n$x =\n\n7 * 6 ='
		// A section of a hover preview with no shared container and nothing telling its place.
		const lonely = { src: null, shared: false }
		expect(await renderEmbed(note, ['<p>dummy</p>', '<p>$x =</p>'], lonely)).toEqual(['<p>dummy</p>', '<p>$x =</p>'])
		expect(await renderEmbed(note, ['<p>dummy</p>', '<p>7 * 6 =</p>'], lonely)).toEqual(['<p>dummy</p>', `<p>7 * 6 =${answer('42')}</p>`])
	})

	test('a display block asking with its own =: its answer inside it, after its maths, on its line', async () => {
		const note = 'Intro\n\n$$\n1 + 2 \\cdot 3 =\n$$'
		const block = '<div class="el-div"><div class="math math-block is-loaded">1+2·3=</div></div>'
		expect(await renderEmbed(note, ['<p>Intro</p>', block])).toEqual([
			'<p>Intro</p>',
			`<div class="el-div"><div class="math math-block is-loaded">1+2·3=${answer('7')}</div></div>`
		])
	})

	test('maths and a formula get their answers too', async () => {
		const note = '$\\frac12$ =\n\n=SUM(1, 2)'
		expect(await renderEmbed(note, [`<p>${maths('½')} =</p>`, '<p>=SUM(1, 2)</p>'])).toEqual([
			`<p>${maths('½')} =${answer('0.5')}</p>`,
			'<p>=SUM(1, 2)<span class="oxidian-answer"> = 3</span></p>'
		])
	})

	test('sections handed over at once, as Obsidian does, still pair in order though the note’s text reaches each later', async () => {
		const note = '## One\n\n**$x = 2**\n\n$x =\n\n## Two\n\n**$x = 5**\n\n$x ='
		const sections = [
			'<h2 data-heading="One">One</h2>',
			'<p><strong>$x = 2</strong></p>',
			'<p>$x =</p>',
			'<h2 data-heading="Two">Two</h2>',
			'<p><strong>$x = 5</strong></p>',
			'<p>$x =</p>'
		]
		expect(await renderEmbed(note, sections, { together: true })).toEqual([
			...sections.slice(0, 2),
			`<p>$x =${answer('2')}</p>`,
			...sections.slice(3, 5),
			`<p>$x =${answer('5')}</p>`
		])
	})

	test('a line takes its own calculation, never a shorter one it ends with that answers elsewhere', async () => {
		const note = '**$x = 2**\n\n2 * $x =\n\n**$x = 5**\n\n2 * $x =\n\n$x ='
		const sections = ['<p><strong>$x = 2</strong></p>', '<p>2 * $x =</p>', '<p><strong>$x = 5</strong></p>', '<p>2 * $x =</p>', '<p>$x =</p>']
		// A hover preview with nothing telling its place: `2 * $x` answers twice, differently, so it shows none.
		expect(await renderEmbed(note, sections, { src: null })).toEqual([...sections.slice(0, 4), `<p>$x =${answer('5')}</p>`])
		expect(await renderEmbed(note, sections)).toEqual([
			sections[0],
			`<p>2 * $x =${answer('4')}</p>`,
			sections[2],
			`<p>2 * $x =${answer('10')}</p>`,
			`<p>$x =${answer('5')}</p>`
		])
		// A shorter calculation earlier in the note, which the line also ends with, is not its answer.
		const shorter = '**$x = 2**\n\n$x =\n\n2 * $x ='
		expect(await renderEmbed(shorter, ['<p>2 * $x =</p>'], { src: null, shared: false })).toEqual([`<p>2 * $x =${answer('4')}</p>`])
	})

	test('drawn maths take their own region’s answer: one the note asks nothing for shifts no other', async () => {
		// The first maths has a block id after its `=`, which Obsidian hides: the scanner asks nothing for it.
		const note = '$\\frac12$ = ^half\n\n$\\frac13$ ='
		const sections = [`<p>${maths('½')} =</p>`, `<p>${maths('⅓')} =</p>`]
		expect(await renderEmbed(note, sections)).toEqual([sections[0], `<p>${maths('⅓')} =${answer('0.333333333333')}</p>`])
		// The same rules as a section's own maths: an `=` inside the formula, and a calculation holding one.
		const formulas = '$\\frac12=$\n\n$\\frac12$ + 1 ='
		expect(await renderEmbed(formulas, [`<p>${maths('½=')}</p>`, `<p>${maths('½')} + 1 =</p>`])).toEqual([
			`<p>${maths('½=')}${answer('0.5')}</p>`,
			`<p>${maths('½')} + 1 =${answer('1.5')}</p>`
		])
		// With no place known, no maths is answered.
		expect(await renderEmbed(note, sections, { src: null })).toEqual(sections)
		// A section of maths asking nothing still counts: the next one's maths follow on from it.
		const counted = '$a$ and $b$\n\n$\\frac12$ ='
		expect(await renderEmbed(counted, [`<p>${maths('a')} and ${maths('b')}</p>`, `<p>${maths('½')} =</p>`])).toEqual([
			`<p>${maths('a')} and ${maths('b')}</p>`,
			`<p>${maths('½')} =${answer('0.5')}</p>`
		])
	})

	test('maths Reading view draws across a plain assignment line counts as drawn, so later maths keep their answers', async () => {
		// Reading view draws `500 last year⏎` as one formula with the next line's `$`, where the scanner reads
		// `$rent = 650` as an assignment (as Live Preview shows it): the drawn formula is still paired with a region.
		const note = 'Rent was $500 last year\n$rent = 650\n\n$\\frac12$ =\n$\\frac13$ =\n\n$\\frac14$ ='
		const sections = [`<p>Rent was ${maths('500 last year')}rent = 650</p>`, `<p>${maths('½')} =<br>${maths('⅓')} =</p>`, `<p>${maths('¼')} =</p>`]
		expect(await renderEmbed(note, sections)).toEqual([
			sections[0],
			`<p>${maths('½')} =${answer('0.5')}<br>${maths('⅓')} =${answer('0.333333333333')}</p>`,
			`<p>${maths('¼')} =${answer('0.25')}</p>`
		])
		// Arthur's note: the maths after `$a = 2` asks in Live Preview, but Reading view draws no formula of its own
		// for it, so it gets no answer here, and the maths after it still gets its own.
		const own = '$a = 2\n$a^2+2=$\n\n$\\frac12$ ='
		const drawn = [`<p>${maths('a = 2')}a^2+2=$</p>`, `<p>${maths('½')} =</p>`]
		expect(await renderEmbed(own, drawn)).toEqual([drawn[0], `<p>${maths('½')} =${answer('0.5')}</p>`])
	})

	test('with answers in Reading view off, an embed shows none either', async () => {
		const off = { ...on, readingView: false }
		expect(await renderEmbed('2 + 2 =', ['<p>2 + 2 =</p>'], { math: off })).toEqual(['<p>2 + 2 =</p>'])
	})
})
