import { describe, expect, test } from 'bun:test'
import type { App, MarkdownPostProcessorContext } from 'obsidian'
import type OxidianPlugin from '../../main'
import { doc } from '../../testing/obsidian-dom'
import { evaluateNote } from './evaluate'
import { variablesReadingView } from './reading-view'
import { answerHover } from './render'
import { scan } from './scan'
import { VariablesService } from './service'

/*
	Reading view answers to maths regions ([[Calculate LaTeX formulas]]): Obsidian draws `$…$` as a `.math`
	element (MathJax inside it), so the answer goes after the `=` that follows that element.
*/

const here = { path: 'Here.md', extension: 'md', basename: 'Here' }
const app = {
	vault: { getFileByPath: (path: string) => (path === here.path ? here : null) },
	metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => ({ frontmatter: {} }) }
} as unknown as App
const service = new VariablesService(app)
const on = { enabled: true, readingView: true, livePreview: true }
const plugin = { settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
const postProcess = variablesReadingView(plugin, service)

/** Obsidian's rendered maths: what MathJax draws stands in as the LaTeX itself. */
const maths = (latex: string) => `<span class="math math-inline is-loaded"><mjx-container>${latex}</mjx-container></span>`

/** Renders the note's lines `line` to `lastLine` as `html`, as Obsidian hands a section to the post-processor. */
function render(note: string, html: string, line = 0, lastLine = line): string {
	const el = doc.createElement('div')
	el.innerHTML = html
	const ctx = { sourcePath: here.path, getSectionInfo: () => ({ text: note, lineStart: line, lineEnd: lastLine }) } as unknown as MarkdownPostProcessorContext
	service.invalidate()
	void postProcess(el, ctx)
	return el.innerHTML
}

describe('Reading view: answers to maths regions', () => {
	test('the answer goes after the = following the rendered maths', () => {
		expect(render('$\\frac{1}{2} + \\frac{1}{3}$ =', `<p>${maths('½ + ⅓')} =</p>`)).toBe(`<p>${maths('½ + ⅓')} =<span class="oxidian-answer"> 0.833333333333</span></p>`)
	})

	test("several in one paragraph, each beside its own, on the formula's line", () => {
		const note = '**$a = 3**\n$a^2$ =\n$2a$ ='
		const html = `<p><strong>$a = 3</strong><br>${maths('a²')} =<br>${maths('2a')} =</p>`
		expect(render(note, html, 0, 2)).toBe(
			`<p><strong>$a = 3</strong><br>${maths('a²')} =<span class="oxidian-answer"> 9</span><br>${maths('2a')} =<span class="oxidian-answer"> 6</span></p>`
		)
		// With soft line breaks the lines are one text node, and each answer still ends its own line.
		const soft = `<p><strong>$a = 3</strong>\n${maths('a²')} =\n${maths('2a')} =</p>`
		expect(render(note, soft, 0, 2)).toBe(
			`<p><strong>$a = 3</strong>\n${maths('a²')} =<span class="oxidian-answer"> 9</span>\n${maths('2a')} =<span class="oxidian-answer"> 6</span></p>`
		)
	})

	test('an answer that is an error shows a muted ?, its reason on hover, as for any calculation', () => {
		const marker = (reason: string) => `<span class="oxidian-answer oxidian-answer--notice" aria-label="${reason}"> ?</span>`
		expect(render('$2E$ =', `<p>${maths('2E')} =</p>`)).toBe(`<p>${maths('2E')} =${marker('$E is not assigned above this line')}</p>`)
	})

	test('a formula asking with its own = gets its answer after the maths; typeset maths ending in = gets nothing', () => {
		expect(render('$\\frac12=$', `<p>${maths('½=')}</p>`)).toBe(`<p>${maths('½=')}<span class="oxidian-answer"> 0.5</span></p>`)
		expect(render('$1/2=$ ', `<p>${maths('1/2=')} </p>`)).toBe(`<p>${maths('1/2=')}<span class="oxidian-answer"> 0.5</span> </p>`)
		expect(render('$f(x)=$', `<p>${maths('f(x)=')}</p>`)).toBe(`<p>${maths('f(x)=')}</p>`)
		expect(render('$E=mc^2$', `<p>${maths('E=mc²')}</p>`)).toBe(`<p>${maths('E=mc²')}</p>`)
	})

	test('a calculation with a formula inside gets its answer after its own =', () => {
		expect(render('$\\frac12$ + 1 =', `<p>${maths('½')} + 1 =</p>`)).toBe(`<p>${maths('½')} + 1 =<span class="oxidian-answer"> 1.5</span></p>`)
		expect(render('EXACTLY($\\frac12*\\frac13$) =', `<p>EXACTLY(${maths('½·⅓')}) =</p>`)).toBe(
			`<p>EXACTLY(${maths('½·⅓')}) =<span class="oxidian-answer"> 1/6</span></p>`
		)
		// Rendered text after the maths that isn't the note's is no place for it.
		expect(render('$\\frac12$ + 1 =', `<p>${maths('½')} + 2 =</p>`)).toBe(`<p>${maths('½')} + 2 =</p>`)
	})

	test('maths not followed by = alone gets nothing, and answers are never paired with the wrong maths', () => {
		// The first maths has text after its `=` on its line: the scanner asks nothing for it, and neither does this.
		const note = '$1$ = one and $2$ =\n$\\frac12$ ='
		const html = `<p>${maths('1')} = one and ${maths('2')} =<br>${maths('½')} =</p>`
		expect(render(note, html, 0, 1)).toBe(
			`<p>${maths('1')} = one and ${maths('2')} =<span class="oxidian-answer"> 2</span><br>${maths('½')} =<span class="oxidian-answer"> 0.5</span></p>`
		)
		// Rendered maths asking for more answers than the note's text has (an unexpected rendering): none is shown.
		expect(render('$2$ =', `<p>${maths('2')} =<br>${maths('3')} =</p>`)).toBe(`<p>${maths('2')} =<br>${maths('3')} =</p>`)
	})

	test("a plain assignment line before maths: Reading view's one formula across both lines gets no answer", () => {
		// The scanner reads `$a = 2` as an assignment and the next line's maths as asking (as Live Preview shows
		// them, plain-assignments.test.ts), where Reading view draws the first `$` to the second as one formula.
		// That formula is paired with the region Reading view draws (`Scan.drawnMaths`), which no answer asks for.
		const own = '$a = 2\n$a^2+2=$'
		const ownHtml = `<p>${maths('a = 2')}a^2+2=$</p>`
		expect(render(own, ownHtml, 0, 1)).toBe(ownHtml)
		const after = '$a = 2\n$a^2$ ='
		const afterHtml = `<p>${maths('a = 2')}a^2$ =</p>`
		expect(render(after, afterHtml, 0, 1)).toBe(afterHtml)
		// Other maths in that paragraph keep their answers: the formulas drawn and the regions paired with them agree.
		const rent = 'Rent was $500 last year\n$rent = 650\n$\\frac12$ ='
		const rentHtml = `<p>Rent was ${maths('500 last year')}rent = 650<br>${maths('½')} =</p>`
		expect(render(rent, rentHtml, 0, 2)).toBe(`<p>Rent was ${maths('500 last year')}rent = 650<br>${maths('½')} =<span class="oxidian-answer"> 0.5</span></p>`)
	})

	test('maths with more text after its = on its line is passed by, so the next one still gets its answer', () => {
		const note = '$2$ = *one* and $3$ ='
		const html = `<p>${maths('2')} = <em>one</em> and ${maths('3')} =</p>`
		expect(render(note, html)).toBe(`<p>${maths('2')} = <em>one</em> and ${maths('3')} =<span class="oxidian-answer"> 3</span></p>`)
	})

	test('drawn maths that only looks like it asks (its comment hidden) never takes another formula’s answer', () => {
		// The first line's `=` is followed by a comment, so it asks for nothing, though it draws as just ` =`.
		const note = '$x$ = %%note%%\n$2$ ='
		const html = `<p>${maths('x')} = <br>${maths('2')} =</p>`
		expect(render(note, html, 0, 1)).toBe(`<p>${maths('x')} = <br>${maths('2')} =<span class="oxidian-answer"> 2</span></p>`)
	})

	test('a calculation ending as a formula does is answered as itself, never with the formula’s answer', () => {
		const note = '$2$ =\n1 + 2 ='
		const html = `<p>${maths('2')} =<br>1 + 2 =</p>`
		expect(render(note, html, 0, 1)).toBe(`<p>${maths('2')} =<span class="oxidian-answer"> 2</span><br>1 + 2 =<span class="oxidian-answer"> 3</span></p>`)
	})

	test('a unit in a formula says on hover how it was read, from its LaTeX', () => {
		// (The test DOM's `createSpan` drops `attr`, so the hover is read from `answerHover`, which the answer's span shows.)
		const [answer] = evaluateNote(scan('$5\\,\\mathrm{gal}$ ='), { external: () => ({ error: 'none' }), isThisNote: () => false }).answers
		expect(answerHover(answer)).toBe('gal is the US gallon; write gal_UK for the UK one')
	})

	test("an embed's maths is its own section's", () => {
		const html = `<p>${maths('2')} =</p><div class="internal-embed">${maths('3')} =</div>`
		expect(render('$2$ =', html)).toBe(`<p>${maths('2')} =<span class="oxidian-answer"> 2</span></p><div class="internal-embed">${maths('3')} =</div>`)
	})
})

describe('Reading view: a display block’s answer (`$$⏎…=⏎$$`), inside the block after its maths', () => {
	/** A display block as the maths editor draws it (its drawing stands in as the LaTeX), `is-loaded` once drawn. */
	const block = (latex: string, drawn = true) => `<div class="math math-block${drawn ? ' is-loaded' : ''}">${latex}</div>`
	const answer = (text: string) => `<span class="oxidian-answer"> ${text}</span>`

	test('a block on lines of its own: on its line, not below it at the start of the next', () => {
		expect(render('$$\n1 + 2 \\cdot 3 =\n$$', `<div class="el-div">${block('1+2·3=')}</div>`, 0, 2)).toBe(
			`<div class="el-div"><div class="math math-block is-loaded">1+2·3=${answer('7')}</div></div>`
		)
	})

	test('followed by a line break in its paragraph (a list item, a quote) it still goes inside, not after the break', () => {
		const html = `<blockquote>\n<p><span class="math math-block is-loaded">4+5=</span>\n</p>\n</blockquote>`
		expect(render('> $$\n> 4 + 5 =\n> $$', html, 0, 2)).toBe(
			`<blockquote>\n<p><span class="math math-block is-loaded">4+5=${answer('9')}</span>\n</p>\n</blockquote>`
		)
	})

	test('drawn later by MathJax: after it until then, inside once drawn (MathJax reads its LaTeX from what it holds)', async () => {
		const el = doc.createElement('div')
		el.innerHTML = block('1 + 2 =', false)
		const ctx = { sourcePath: here.path, getSectionInfo: () => ({ text: '$$\n1 + 2 =\n$$', lineStart: 0, lineEnd: 2 }) } as unknown as MarkdownPostProcessorContext
		service.invalidate()
		void postProcess(el, ctx)
		const maths = el.querySelector('.math')!
		expect(maths.textContent).toBe('1 + 2 =')
		expect(el.innerHTML).toBe(`${block('1 + 2 =', false)}${answer('3')}`)
		// Obsidian's post-processor draws it and marks it loaded.
		maths.classList.add('is-loaded')
		await new Promise((resolve) => setTimeout(resolve, 5))
		expect(el.innerHTML).toBe(`<div class="math math-block is-loaded">1 + 2 =${answer('3')}</div>`)
	})

	test('followed by =, its answer goes after that = as before', () => {
		expect(render('$$1 + 2$$ =', `<p><span class="math math-block is-loaded">1+2</span> =</p>`)).toBe(`<p><span class="math math-block is-loaded">1+2</span> =${answer('3')}</p>`)
	})

	test('drawn again with the element drawn before (Obsidian’s recycler): one answer, the new one', () => {
		const section = (note: string, maths: Element) => {
			const el = doc.createElement('div')
			el.innerHTML = '<ul><li><p></p></li><li><p></p></li></ul>'
			el.querySelectorAll('p')[0].textContent = '$a = …'
			el.querySelectorAll('p')[1].append(maths)
			const ctx = { sourcePath: here.path, getSectionInfo: () => ({ text: note, lineStart: 0, lineEnd: 3 }) } as unknown as MarkdownPostProcessorContext
			service.invalidate()
			void postProcess(el, ctx)
			return el
		}
		const holder = doc.createElement('div')
		holder.innerHTML = '<span class="math math-block is-loaded">a+1=</span>'
		const maths = holder.firstElementChild!
		section('- **$a = 2**\n- $$\n  a + 1 =\n  $$', maths)
		expect(maths.innerHTML).toBe(`a+1=${answer('3')}`)

		// `$a` changed in another pane: Obsidian draws the section again, putting the formula's old element (its
		// LaTeX is the same) in the new drawing's place, answer and all, before the post-processor runs.
		section('- **$a = 5**\n- $$\n  a + 1 =\n  $$', maths)
		expect(maths.innerHTML).toBe(`a+1=${answer('6')}`)
	})
})
