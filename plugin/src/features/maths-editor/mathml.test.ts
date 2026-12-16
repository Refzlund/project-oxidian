import { describe, expect, test } from 'bun:test'
import { window } from './test-dom'
import { divideSign, minusSign, timesSigns } from '../math/notation-symbols'
import { mathmlToLatex } from './mathml'

/*
	MathML read as LaTeX, for pasting into a field. The markup is what the sources write: browsers and
	MathJax plain `<math>`, Word with an `mml:` prefix, Wikipedia with a TeX annotation.
*/

/** The LaTeX for MathML (`<math>` added around it when it has none). */
const latexOf = (markup: string) =>
	mathmlToLatex(/<(?:\w+:)?math/.test(markup) ? markup : `<math>${markup}</math>`, new window.DOMParser() as unknown as DOMParser)

describe('what is read', () => {
	test('a TeX annotation is the author’s LaTeX, without a style group around it', () => {
		const annotated = (tex: string) =>
			`<math><semantics><mrow><mi>q</mi></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math>`
		expect(latexOf(annotated('{\\displaystyle x^{2}}'))).toBe('x^{2}')
		expect(latexOf(annotated('{\\textstyle a+b}'))).toBe('a+b')
		// Two groups, not one around the whole: kept as written.
		expect(latexOf(annotated('{\\displaystyle a}{b}'))).toBe('{\\displaystyle a}{b}')
		expect(latexOf(annotated('\\frac{1}{2}'))).toBe('\\frac{1}{2}')
	})

	test('without one (or with another kind), the layout is written out', () => {
		expect(latexOf('<semantics><mi>q</mi><annotation encoding="text/plain">x</annotation></semantics>')).toBe('q')
		expect(latexOf('<semantics><mi>q</mi><annotation-xml encoding="MathML-Content"><ci>x</ci></annotation-xml></semantics>')).toBe('q')
	})

	test('Word’s MathML, with a namespace prefix', () => {
		const word = '<mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML"><mml:msup><mml:mi>x</mml:mi><mml:mn>2</mml:mn></mml:msup></mml:math>'
		expect(latexOf(word)).toBe('x^{2}')
		const annotated = '<mml:math><mml:semantics><mml:mi>q</mml:mi><mml:annotation encoding="TeX">t</mml:annotation></mml:semantics></mml:math>'
		expect(latexOf(annotated)).toBe('t')
	})

	test('several formulas in a row, in order', () => {
		expect(latexOf('<math><mi>a</mi></math> <math><mi>b</mi></math>')).toBe('a b')
	})

	test('nothing when there is no MathML, or prose around it', () => {
		expect(mathmlToLatex('', new window.DOMParser() as unknown as DOMParser)).toBeNull()
		expect(mathmlToLatex('<p>No maths here</p>', new window.DOMParser() as unknown as DOMParser)).toBeNull()
		expect(latexOf('<p>The area <math><mi>A</mi></math> is</p>')).toBeNull()
	})

	test('a page’s styles and scripts aren’t prose', () => {
		expect(latexOf('<style>p { color: red }</style><script>var x</script><math><mi>A</mi></math>')).toBe('A')
	})
})

describe('symbols and identifiers', () => {
	test('symbols as the notation table writes them, and others as LaTeX', () => {
		expect(latexOf('<mi>α</mi><mo>≤</mo><mi>β</mi><mo>→</mo><mi>∞</mi>')).toBe('\\alpha\\le\\beta\\to\\infty')
		expect(latexOf('<mi>ϵ</mi><mi>ε</mi><mi>ϕ</mi><mi>φ</mi>')).toBe('\\epsilon\\varepsilon\\phi\\varphi')
		expect(latexOf('<mn>2</mn><mo>×</mo><mn>3</mn><mo>−</mo><mn>1</mn><mo>∈</mo><mi>ℝ</mi>')).toBe('2\\times3-1\\in\\mathbb{R}')
		expect(latexOf('<mn>6</mn><mo>·</mo><mn>7</mn><mo>⋅</mo><mn>8</mn><mo>÷</mo><mn>2</mn>')).toBe('6\\cdot7\\cdot8\\div2')
	})

	test('the signs nothing typed becomes are written as the table spells them', () => {
		for (const sign of [...Object.values(timesSigns), divideSign, minusSign])
			expect([sign.symbol, latexOf(`<mn>6</mn><mo>${sign.symbol}</mo><mn>2</mn>`)]).toEqual([sign.symbol, `6${sign.latex}2`])
	})

	test('a command never runs into the letter after it', () => {
		expect(latexOf('<mi>α</mi><mi>x</mi>')).toBe('\\alpha x')
		expect(latexOf('<mi>π</mi><mn>2</mn>')).toBe('\\pi2')
	})

	test('LaTeX’s special characters are escaped', () => {
		expect(latexOf('<mo>{</mo><mi>a</mi><mo>}</mo><mo>%</mo><mo>#</mo><mo>&amp;</mo><mo>_</mo>')).toBe('\\{a\\}\\%\\#\\&\\_')
	})

	test('MathML’s invisible operators write nothing', () => {
		expect(latexOf('<mn>2</mn><mo>⁢</mo><mi>x</mi><mo>⁡</mo>')).toBe('2x')
	})

	test('operator names, words and styled letters', () => {
		expect(latexOf('<mi>sin</mi><mo>⁡</mo><mi>x</mi>')).toBe('\\sin x')
		expect(latexOf('<mi>speed</mi>')).toBe('\\mathrm{speed}')
		expect(latexOf('<mi>a_b</mi>')).toBe('\\mathrm{a\\_b}')
		expect(latexOf('<mi mathvariant="double-struck">R</mi><mi mathvariant="bold">v</mi><mi mathvariant="normal">d</mi>')).toBe(
			'\\mathbb{R}\\mathbf{v}\\mathrm{d}'
		)
		expect(latexOf('<mi mathvariant="bold">ab</mi>')).toBe('\\mathbf{ab}')
	})

	test('text and strings', () => {
		expect(latexOf('<mi>x</mi><mtext> if  $5 &amp; </mtext><ms>s</ms><mtext> </mtext>')).toBe('x\\text{ if \\$5 \\& }\\text{"s"}')
	})
})

describe('layout', () => {
	test('fractions and roots', () => {
		expect(latexOf('<mfrac><mi>a</mi><mn>2</mn></mfrac>')).toBe('\\frac{a}{2}')
		// A full-size fraction as MathJax writes `\dfrac`, a display style of its own around it, stays full size.
		expect(latexOf('<mstyle displaystyle="true" scriptlevel="0"><mfrac><mn>1</mn><mn>2</mn></mfrac></mstyle>')).toBe('\\dfrac{1}{2}')
		expect(latexOf('<mi>x</mi><mo>+</mo><mstyle displaystyle="true"><mfrac><mi>a</mi><mrow><mi>b</mi><mo>+</mo><mn>1</mn></mrow></mfrac></mstyle>')).toBe(
			'x+\\dfrac{a}{b+1}'
		)
		// Any other style is the note's to choose: its content as it is.
		expect(latexOf('<mstyle displaystyle="false"><mfrac><mn>1</mn><mn>2</mn></mfrac></mstyle>')).toBe('\\frac{1}{2}')
		expect(latexOf('<mstyle displaystyle="true"><mi>x</mi><mfrac><mn>1</mn><mn>2</mn></mfrac></mstyle>')).toBe('x\\frac{1}{2}')
		// The author's own LaTeX keeps its `\dfrac`.
		expect(latexOf('<semantics><mi>q</mi><annotation encoding="application/x-tex">\\dfrac{1}{2}</annotation></semantics>')).toBe('\\dfrac{1}{2}')
		expect(latexOf('<msqrt><mn>2</mn><mi>x</mi></msqrt>')).toBe('\\sqrt{2x}')
		expect(latexOf('<mroot><mi>x</mi><mn>3</mn></mroot>')).toBe('\\sqrt[3]{x}')
	})

	test('scripts, with a base of several symbols in braces', () => {
		expect(latexOf('<msub><mi>a</mi><mrow><mi>n</mi><mo>+</mo><mn>1</mn></mrow></msub>')).toBe('a_{n+1}')
		expect(latexOf('<msup><mrow><mo>(</mo><mi>a</mi><mo>+</mo><mi>b</mi><mo>)</mo></mrow><mn>2</mn></msup>')).toBe('{(a+b)}^{2}')
		expect(latexOf('<msubsup><mi>x</mi><mi>i</mi><mn>2</mn></msubsup>')).toBe('x_{i}^{2}')
		expect(latexOf('<msup><mi>α</mi><mn>2</mn></msup>')).toBe('\\alpha^{2}')
		expect(latexOf('<msup><mi mathvariant="double-struck">R</mi><mi>n</mi></msup>')).toBe('{\\mathbb{R}}^{n}')
	})

	test('limits on large operators, whether MathML has them as identifiers or operators', () => {
		const sum = '<munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover><msub><mi>a</mi><mi>i</mi></msub>'
		expect(latexOf(sum)).toBe('\\sum_{i=1}^{n}a_{i}')
		expect(latexOf('<munder><mo movablelimits="true">lim</mo><mrow><mi>x</mi><mo>→</mo><mn>0</mn></mrow></munder>')).toBe('\\lim_{x\\to0}')
		expect(latexOf('<munder><mi>max</mi><mi>x</mi></munder>')).toBe('\\max_{x}')
		expect(latexOf('<mover><mo>∫</mo><mn>1</mn></mover>')).toBe('\\int^{1}')
	})

	test('accents, lines and braces over and under', () => {
		expect(latexOf('<mover><mi>x</mi><mo>¯</mo></mover>')).toBe('\\overline{x}')
		expect(latexOf('<mover accent="true"><mi>v</mi><mo>→</mo></mover>')).toBe('\\vec{v}')
		expect(latexOf('<mover><mi>x</mi><mo>^</mo></mover>')).toBe('\\hat{x}')
		expect(latexOf('<munder><mi>x</mi><mo>_</mo></munder>')).toBe('\\underline{x}')
		expect(latexOf('<munder><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mo>⏟</mo></munder>')).toBe('\\underbrace{a+b}')
	})

	test('one thing over or under another', () => {
		expect(latexOf('<mover><mi>a</mi><mi>b</mi></mover>')).toBe('\\overset{b}{a}')
		expect(latexOf('<munder><mi>a</mi><mi>b</mi></munder>')).toBe('\\underset{b}{a}')
		expect(latexOf('<munderover><mi>a</mi><mi>b</mi><mi>c</mi></munderover>')).toBe('\\underset{b}{\\overset{c}{a}}')
	})

	test('tables: a matrix, in the environment its fences name', () => {
		const table = '<mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr><mtd><mi>c</mi></mtd><mtd><mi>d</mi></mtd></mtr></mtable>'
		expect(latexOf(table)).toBe('\\begin{matrix}a & b \\\\ c & d\\end{matrix}')
		expect(latexOf(`<mrow><mo>(</mo>${table}<mo>)</mo></mrow>`)).toBe('\\begin{pmatrix}a & b \\\\ c & d\\end{pmatrix}')
		expect(latexOf(`<mrow><mo>[</mo>${table}<mo>]</mo></mrow>`)).toBe('\\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix}')
		expect(latexOf(`<mrow><mo>|</mo>${table}<mo>|</mo></mrow>`)).toBe('\\begin{vmatrix}a & b \\\\ c & d\\end{vmatrix}')
		expect(latexOf(`<mrow><mo>{</mo>${table}</mrow>`)).toBe('\\begin{cases}a & b \\\\ c & d\\end{cases}')
		expect(latexOf(`<mrow><mo>{</mo>${table}<mo></mo></mrow>`)).toBe('\\begin{cases}a & b \\\\ c & d\\end{cases}')
		expect(latexOf(`<mfenced open="[" close="]">${table}</mfenced>`)).toBe('\\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix}')
		// Fences that name no matrix, or more than a table between them: a row as it is.
		expect(latexOf(`<mrow><mo>⟨</mo>${table}<mo>⟩</mo></mrow>`)).toBe('\\langle\\begin{matrix}a & b \\\\ c & d\\end{matrix}\\rangle')
		expect(latexOf('<mrow><mo>(</mo><mi>a</mi><mo>)</mo></mrow>')).toBe('(a)')
	})

	test('a labelled row’s label (its equation number) is left out', () => {
		expect(latexOf('<mtable><mlabeledtr><mtd><mtext>(1)</mtext></mtd><mtd><mi>x</mi></mtd></mlabeledtr></mtable>')).toBe(
			'\\begin{matrix}x\\end{matrix}'
		)
	})

	test('fenced lists', () => {
		expect(latexOf('<mfenced><mi>a</mi><mi>b</mi></mfenced>')).toBe('(a,b)')
		expect(latexOf('<mfenced open="{" close="}" separators=";"><mi>a</mi><mi>b</mi></mfenced>')).toBe('\\{a;b\\}')
	})

	test('elements without a layout of their own: their children in a row', () => {
		expect(latexOf('<mstyle displaystyle="true"><mi>a</mi><mspace width="1em"></mspace><mi>b</mi></mstyle>')).toBe('ab')
		expect(latexOf('<apply><plus></plus><ci>a</ci><ci>b</ci></apply>')).toBe('ab')
	})
})
