import { describe, expect, test } from 'bun:test'
import {
	convertToMarks,
	lineKinds,
	markerPairs,
	mendMarks,
	nestMarks,
	findHighlightSpans,
	findMarkSpans,
	findSection,
	MarkAllocator,
	onlyHas,
	parseStyleText,
	renumberMarks,
	sameStyle,
	sectionEdit,
	stringLines,
	styleText,
	usedMarkIds,
	withoutMarkTags,
	type FormatSection
} from './marks'
import type { TextStyle } from './extended'

const styles = new Map<number, TextStyle>([
	[1, { color: 'red' }],
	[2, { highlight: 'yellow' }]
])
const styleOf = (id: number) => styles.get(id)
const sectionOf = (text: string) => findSection(stringLines(text))

describe('finding marks on a line', () => {
	test('a mark, its parts and its style', () => {
		expect(findMarkSpans('a <o-1>red</o-1> b', styleOf)).toEqual([
			{ from: 2, openTo: 7, closeFrom: 10, to: 16, tag: 'o-1', id: 1, thread: null, spec: 'o-1', style: { color: 'red' } }
		])
	})

	test('nested marks close innermost first, and pair by number', () => {
		const spans = findMarkSpans('<o-1>a <o-2>b</o-2> c</o-1>', styleOf)
		expect(spans.map((s) => [s.id, s.from, s.to])).toEqual([
			[1, 0, 27],
			[2, 7, 19]
		])
	})

	test('a closing tag closes the mark with its own number, even past another', () => {
		const spans = findMarkSpans('<o-1>a<o-2>b</o-1>c</o-2>', styleOf)
		expect(spans.map((s) => [s.id, s.from, s.to])).toEqual([
			[1, 0, 18],
			[2, 6, 25]
		])
	})

	test('tags without a partner, escaped tags and skipped text are not marks', () => {
		expect(findMarkSpans('<o-1>open only', styleOf)).toEqual([])
		expect(findMarkSpans('\\<o-1>a</o-1>', styleOf)).toEqual([])
		expect(findMarkSpans('`<o-1>a</o-1>`', styleOf, (i) => i < 14)).toEqual([])
		expect(findMarkSpans('<o->a</o->', styleOf)).toEqual([])
	})

	test('a mark without a rule is still a mark, unstyled', () => {
		expect(findMarkSpans('<o-9>a</o-9>', styleOf)[0].style).toEqual({})
	})

	test('every number used in a text', () => {
		expect([...usedMarkIds('<o-3>a</o-3> <o-12>b</o-12> </o-5>')]).toEqual([3, 12])
	})
})

describe('styles as written in the section', () => {
	test('each style, and written back in a fixed order', () => {
		const { style, unknown } = parseStyleText('underline; red; highlight yellow; background #ff0/20; font serif; size large')
		expect(unknown).toEqual([])
		expect(style).toEqual({
			underline: 'underline',
			color: 'red',
			highlight: 'yellow',
			background: '#ff0',
			backgroundStrength: 20,
			font: 'serif',
			size: 'large'
		})
		expect(styleText(style)).toBe('red; highlight yellow; background #ff0/20; underline; font serif; size large')
	})

	test('plain highlight, case and spacing', () => {
		expect(parseStyleText('  Highlight ;  BLUE ').style).toEqual({ highlight: true, color: 'blue' })
		expect(styleText({ highlight: true })).toBe('highlight')
	})

	test('unknown parts are reported, and do nothing', () => {
		const { style, unknown } = parseStyleText('red; url(x); background nope; font comic')
		expect(style).toEqual({ color: 'red' })
		expect(unknown).toEqual(['url(x)', 'background nope', 'font comic'])
	})

	test('a full-strength background is written without a strength', () => {
		expect(styleText(parseStyleText('background red/100').style)).toBe('background red')
	})

	test('sameStyle and onlyHas', () => {
		expect(sameStyle({ color: 'red', underline: 'underline' }, parseStyleText('underline; red').style)).toBe(true)
		expect(onlyHas({ color: 'red' }, 'color')).toBe(true)
		expect(onlyHas({ color: 'red', underline: 'underline' }, 'color')).toBe(false)
		expect(onlyHas({}, 'color')).toBe(false)
		expect(onlyHas({ background: 'red', backgroundStrength: 20 }, 'background')).toBe(true)
	})
})

describe('the section', () => {
	const note = 'Text <o-1>red</o-1>\n\n<!-- oxidian-format\no-1: red\no-2: highlight yellow\n-->'

	test('is found with its rules, and where hiding it starts', () => {
		const section = sectionOf(note)!
		expect(section.from).toBe(note.indexOf('<!--'))
		expect(section.to).toBe(note.length)
		expect(section.hideFrom).toBe('Text <o-1>red</o-1>'.length)
		expect([...section.rules.keys()]).toEqual([1, 2])
		expect(section.rules.get(2)).toEqual({ style: { highlight: 'yellow' }, text: 'highlight yellow' })
	})

	test('the last one counts; one without its end line does not', () => {
		const two = '<!-- oxidian-format\no-1: red\n-->\ntext\n<!-- oxidian-format\no-1: blue\n-->'
		expect(sectionOf(two)!.rules.get(1)!.text).toBe('blue')
		expect(sectionOf('<!-- oxidian-format\no-1: red\n')).toBeNull()
		expect(sectionOf('a\n<!-- oxidian-format\no-1: red\n-->\nmore')!.rules.get(1)!.text).toBe('red')
	})

	test('lines that are not rules are ignored', () => {
		expect([...sectionOf('<!-- oxidian-format\nhello\no-3:   blue  \n-->')!.rules]).toEqual([[3, { style: { color: 'blue' }, text: 'blue' }]])
	})

	const apply = (text: string, section: FormatSection | null, rules: Map<number, string>) => {
		const edit = sectionEdit(section, text.length, text.slice(-2), rules)
		return edit ? text.slice(0, edit.from) + edit.insert + text.slice(edit.to) : text
	}

	test('added at the end after a blank line of its own, keeping the blank lines the note ends with', () => {
		const rules = new Map([[1, 'red']])
		expect(apply('a', null, rules)).toBe('a\n\n<!-- oxidian-format\no-1: red\n-->')
		expect(apply('a\n', null, rules)).toBe('a\n\n\n<!-- oxidian-format\no-1: red\n-->')
		expect(apply('a\n\n', null, rules)).toBe('a\n\n\n\n<!-- oxidian-format\no-1: red\n-->')
		expect(apply('', null, rules)).toBe('<!-- oxidian-format\no-1: red\n-->')
	})

	test('rewritten in number order, unchanged when the same, removed when empty', () => {
		const section = sectionOf(note)
		expect(apply(note, section, new Map([[2, 'highlight yellow'], [1, 'red']]))).toBe(note)
		expect(sectionEdit(section, note.length, note.slice(-2), new Map([[1, 'red'], [2, 'highlight yellow']]))).toBeNull()
		expect(apply(note, section, new Map([[1, 'red']]))).toBe('Text <o-1>red</o-1>\n\n<!-- oxidian-format\no-1: red\n-->')
		expect(apply(note, section, new Map())).toBe('Text <o-1>red</o-1>')
		expect(apply('a\n\n<!-- oxidian-format\n-->\n', sectionOf('a\n\n<!-- oxidian-format\n-->\n'), new Map())).toBe('a\n')
	})
})

describe('choosing marks', () => {
	test('reuses a mark that looks the same; else the next number after every one in use', () => {
		const allocator = new MarkAllocator(styles, [7])
		expect(allocator.idFor({ color: 'red' })).toBe(1)
		expect(allocator.idFor({ color: 'blue' })).toBe(8)
		expect(allocator.idFor({ color: 'blue' })).toBe(8)
		expect(allocator.idFor({ underline: 'underline' })).toBe(9)
		expect([...allocator.created.keys()]).toEqual([8, 9])
		expect(allocator.markersFor({ highlight: 'yellow' })).toEqual(['<o-2>', '</o-2>'])
	})

	test('renumbering pasted text', () => {
		expect(renumberMarks('<o-1>a</o-1><o-2>b</o-2>', new Map([[1, 5]]))).toBe('<o-5>a</o-5><o-2>b</o-2>')
	})
})

describe("Obsidian's highlights", () => {
	test('plain and coloured', () => {
		const [plain, colored] = findHighlightSpans('==a== and ==🔴b c==')
		expect(plain).toMatchObject({ from: 0, openTo: 2, closeFrom: 3, to: 5, color: null })
		expect(colored).toMatchObject({ from: 10, openTo: 14, closeFrom: 17, to: 19, color: 'red', style: { highlight: 'red' } })
	})

	test('not around spaces, not as `===`, not in skipped text', () => {
		expect(findHighlightSpans('== a ==')).toEqual([])
		expect(findHighlightSpans('a === b === c')).toEqual([])
		expect(findHighlightSpans('`==a==`', (i) => i < 7)).toEqual([])
	})
})

describe('converting older notes', () => {
	test('a note ending inside an unclosed code block is left as it is (its section would be read as code)', () => {
		const text = '==a== b\n\n```\nunfinished'
		expect(convertToMarks(text)).toEqual({ text, converted: 0, unclosedBlock: true })
	})

	test('colours, underlines and highlights become marks with rules', () => {
		const { text, converted } = convertToMarks('A ~={red}red=~, ~={blue,underline}b=~ and ==🟡yellow== and ==plain==.')
		expect(converted).toBe(4)
		expect(text).toBe(
			'A <o-1>red</o-1>, <o-2>b</o-2> and <o-3>yellow</o-3> and <o-4>plain</o-4>.\n\n' +
				'<!-- oxidian-format\no-1: red\no-2: blue; underline\no-3: highlight yellow\no-4: highlight\n-->'
		)
	})

	test('nested stretches, the same look twice', () => {
		const { text } = convertToMarks('~={red}a ==b== c=~ ~={red}d=~')
		expect(text).toBe('<o-1>a <o-2>b</o-2> c</o-1> <o-1>d</o-1>\n\n<!-- oxidian-format\no-1: red\no-2: highlight\n-->')
	})

	test('code, maths blocks and frontmatter stay as they are', () => {
		const note = '---\ntitle: ==x==\n---\n`~={red}a=~` ~={red}b=~\n```\n==c==\n```\n$$\n==d==\n$$'
		const { text, converted } = convertToMarks(note)
		expect(converted).toBe(1)
		expect(text.startsWith('---\ntitle: ==x==\n---\n`~={red}a=~` <o-1>b</o-1>\n```\n==c==\n```\n$$\n==d==\n$$')).toBe(true)
	})

	test('an existing section is reused and kept; a second run changes nothing', () => {
		const note = 'x <o-1>y</o-1> ~={red}z=~\n\n<!-- oxidian-format\no-1: red\n-->'
		const once = convertToMarks(note)
		expect(once.text).toBe('x <o-1>y</o-1> <o-1>z</o-1>\n\n<!-- oxidian-format\no-1: red\n-->')
		expect(convertToMarks(once.text)).toEqual({ text: once.text, converted: 0 })
	})

	test('Windows line endings are kept', () => {
		expect(convertToMarks('a ~={red}b=~\r\nc').text).toBe('a <o-1>b</o-1>\r\nc\r\n\r\n<!-- oxidian-format\r\no-1: red\r\n-->')
	})
})

describe('finding the section safely', () => {
	test('it ends at the first `-->` after its start: a comment after it is not part of it', () => {
		const note = 'a\n\n<!-- oxidian-format\no-1: red\n-->\n\n## Appendix\nkeep me\n<!--\no-2: blue\n-->'
		const section = sectionOf(note)!
		expect(note.slice(section.from, section.to)).toBe('<!-- oxidian-format\no-1: red\n-->')
		expect([...section.rules.keys()]).toEqual([1])
		// Adding a rule rewrites only the section.
		const edit = sectionEdit(section, note.length, note.slice(-2), new Map([[1, 'red'], [3, 'green']]))!
		expect(note.slice(0, edit.from) + edit.insert + note.slice(edit.to)).toBe(
			'a\n\n<!-- oxidian-format\no-1: red\no-3: green\n-->\n\n## Appendix\nkeep me\n<!--\no-2: blue\n-->'
		)
	})

	test('an example in a code block (fenced, after a list mark, or indented) is not the section', () => {
		const fenced = 'Text\n\n```markdown\nx <o-1>y</o-1>\n\n<!-- oxidian-format\no-1: red\n-->\n```\n\nMore.'
		expect(sectionOf(fenced)).toBeNull()
		expect(sectionOf('- ```\n  <!-- oxidian-format\n  o-1: red\n  -->\n  ```')).toBeNull()
		expect(sectionOf('Text\n\n    <!-- oxidian-format\n    o-1: red\n    -->')).toBeNull()
		// …and a real one after the example is found.
		expect([...sectionOf(fenced + '\n\n<!-- oxidian-format\no-4: blue\n-->')!.rules.keys()]).toEqual([4])
	})

	test('what each line is', () => {
		const kinds = lineKinds(stringLines('---\na: 1\n---\ntext\n```\ncode\n```\n$$\nx\n$$\n\n    indented\n- item\n\n    more of the item'))
		expect(kinds.slice(1)).toEqual([
			'frontmatter', 'frontmatter', 'frontmatter', 'text', 'code', 'code', 'code', 'maths', 'maths', 'maths', 'text', 'code', 'text', 'text', 'text'
		])
	})
})

describe('keeping marks well nested', () => {
	test('a mark crossing the end of bold is split around its closer', () => {
		const text = '**ab<o-1>cd** ef</o-1> g'
		expect(nestMarks(text, markerPairs(text, '**')).text).toBe('**ab<o-1>cd</o-1>**<o-1> ef</o-1> g')
	})

	test('a mark crossing the start of bold is split around its opener', () => {
		const text = 'a <o-1>b **c</o-1> d**'
		expect(nestMarks(text, markerPairs(text, '**')).text).toBe('a <o-1>b </o-1>**<o-1>c</o-1> d**')
	})

	test('two marks that cross are split so they nest, each word keeping its marks', () => {
		const out = nestMarks('<o-2>ab<o-3>cd</o-2>ef</o-3>', []).text
		expect(out).toBe('<o-2>ab</o-2><o-3><o-2>cd</o-2>ef</o-3>')
		// Every mark now closes before the one around it does.
		const spans = findMarkSpans(out, () => ({}))
		for (const a of spans) for (const b of spans) expect(a.from < b.from && b.from < a.closeFrom && a.closeFrom < b.closeFrom).toBe(false)
	})

	test('marks left empty are removed; well-nested text is unchanged', () => {
		expect(nestMarks('**<o-1>ab** c</o-1>', markerPairs('**<o-1>ab** c</o-1>', '**')).text).toBe('**<o-1>ab</o-1>**<o-1> c</o-1>')
		expect(nestMarks('a<o-1></o-1>b', []).text).toBe('ab')
		const fine = '<o-1>a **b** <o-2>c</o-2></o-1>'
		expect(nestMarks(fine, markerPairs(fine, '**')).text).toBe(fine)
	})

	test('positions map into the nested text', () => {
		const { text, map } = nestMarks('<o-2>ab<o-3>cd</o-2>ef</o-3>', [])
		// `e` (offset 20) and `c` (offset 12) are still the same letters.
		expect(text[map(20, 1)]).toBe('e')
		expect(text[map(12, 1)]).toBe('c')
	})

	test('marker pairs', () => {
		expect(markerPairs('a **b** c ~~d~~', '**')).toEqual([{ from: 2, openTo: 4, closeFrom: 5, to: 7 }])
		expect(markerPairs('*a* ***b***', '*').length).toBe(2)
	})
})

describe('converting without breaking what is not text', () => {
	test('link destinations, wikilinks, comments and code are left alone', () => {
		const note = [
			'[doc](https://x.test/?a=YQ==&b=Yg==) ==hi==',
			'[[Page==x==]] and <https://a.test/==b==>',
			'%% ==hidden== %% and <!-- ==note== -->',
			'%% opens',
			'==still a comment==',
			'%%',
			'- ```js',
			'  ==code==',
			'  ```',
			'',
			'    ==indented code=='
		].join('\n')
		const { text, converted } = convertToMarks(note)
		expect(converted).toBe(1)
		expect(text.split('\n')[0]).toBe('[doc](https://x.test/?a=YQ==&b=Yg==) <o-1>hi</o-1>')
		expect(text.split('\n').slice(1, 11).join('\n')).toBe(note.split('\n').slice(1).join('\n'))
	})

	test('mixed line endings are kept line by line', () => {
		expect(convertToMarks('a ~={red}b=~\r\nc\nd').text.startsWith('a <o-1>b</o-1>\r\nc\nd')).toBe(true)
	})

	test('a section example in a code block doesn\'t stop the conversion', () => {
		const note = '```\n<!-- oxidian-format\no-1: red\n-->\n```\nLater ==hi== here.'
		const { text, converted } = convertToMarks(note)
		expect(converted).toBe(1)
		expect(text).toContain('Later <o-1>hi</o-1> here.')
		expect(text.startsWith('```\n<!-- oxidian-format\no-1: red\n-->\n```')).toBe(true)
	})
})

describe('round 2: what each line is', () => {
	test('$$maths$$ closed on its own line is text after it; a quoted code block ends with its quote', () => {
		const kinds = lineKinds(stringLines('$$E=mc^2$$ is famous.\nnext\n> ```\n> code\nafter the quote'))
		expect(kinds.slice(1)).toEqual(['text', 'text', 'code', 'code', 'text'])
	})

	test('a stretch an edit took apart is not nested around (no runaway splitting)', () => {
		// `==` markers gone, but a stretch for them carried over in an impossible shape.
		const out = nestMarks('a <o-1>hi</o-1> b', [{ from: 7, openTo: 2, closeFrom: 15, to: 9 }])
		expect(out.text).toBe('a <o-1>hi</o-1> b')
	})
})

describe('blank lines at the end of a note', () => {
	test("are the note's: hiding and removing the section starts below them", () => {
		const note = 'a\n\n\n\n<!-- oxidian-format\no-1: red\n-->'
		const section = sectionOf(note)!
		// Hidden from the end of the last blank line before the section's own one.
		expect(note.slice(0, section.hideFrom)).toBe('a\n\n')
		const edit = sectionEdit(section, note.length, note.slice(-2), new Map())!
		expect(note.slice(0, edit.from) + edit.insert + note.slice(edit.to)).toBe('a\n\n')
	})

	test('a section right after the text (no blank line) hides from the end of the text', () => {
		const note = 'a\n<!-- oxidian-format\no-1: red\n-->'
		expect(sectionOf(note)!.hideFrom).toBe(1)
	})
})

describe('mendMarks', () => {
	const mend = (text: string, cuts: number[], skip?: (i: number) => boolean, broken?: Parameters<typeof mendMarks>[3]) => {
		let out = ''
		let at = 0
		for (const e of mendMarks(text, cuts, skip, broken)) {
			out += text.slice(at, e.from) + e.insert
			at = e.to
		}
		return out + text.slice(at)
	}

	test('a line with no lone tags is left alone', () => {
		expect(mendMarks('a <o-1>b</o-1> c', [])).toEqual([])
	})

	test('a lone opening tag is closed at the next cut, or at the line end', () => {
		expect(mend('<o-1>ab cd', [7])).toBe('<o-1>ab</o-1> cd')
		expect(mend('<o-1>ab cd', [3])).toBe('<o-1>ab cd</o-1>')
		expect(mend('<o-1>ab cd', [])).toBe('<o-1>ab cd</o-1>')
	})

	test('a lone closing tag is opened at the last cut before it, or where the text starts', () => {
		expect(mend('xy ab</o-1>', [3])).toBe('xy <o-1>ab</o-1>')
		expect(mend('xy ab</o-1>', [9])).toBe('<o-1>xy ab</o-1>')
		expect(mend('- [ ] ab</o-1>', [])).toBe('- [ ] <o-1>ab</o-1>')
		expect(mend('> ab</o-1>', [])).toBe('> <o-1>ab</o-1>')
		expect(mend('## Title</o-1>', [])).toBe('## <o-1>Title</o-1>')
	})

	test('tags landing on one spot nest', () => {
		expect(mend('<o-1>a<o-2>b', [])).toBe('<o-1>a<o-2>b</o-2></o-1>')
		expect(mend('a</o-2>b</o-1>', [])).toBe('<o-1><o-2>a</o-2>b</o-1>')
	})

	test('a lone closing tag is opened at the LAST cut before it, not the first', () => {
		expect(mend('ab cd ef</o-1>', [2, 6])).toBe('ab cd <o-1>ef</o-1>')
	})

	test('added tags nest with tags already at their spot (cuts on the seam, before the tags)', () => {
		// An opener goes after the closers at its cut; a closer before the openers at its cut.
		expect(mend('<o-1>a</o-1>b</o-2>', [6])).toBe('<o-1>a</o-1><o-2>b</o-2>')
		expect(mend('<o-2>a<o-1>b</o-1>', [11])).toBe('<o-2>a</o-2><o-1>b</o-1>')
		// Over the whole run of seam tags, not just one.
		expect(mend('<o-1><o-3>a</o-3></o-1>b</o-2>', [11])).toBe('<o-1><o-3>a</o-3></o-1><o-2>b</o-2>')
		expect(mend('<o-2>a<o-1><o-3>b</o-3></o-1>', [16])).toBe('<o-2>a</o-2><o-1><o-3>b</o-3></o-1>')
	})

	test('a closer and an opener added at one cut: the closer first', () => {
		expect(mend('<o-1>a b</o-2>', [6])).toBe('<o-1>a</o-1><o-2> b</o-2>')
	})

	test('a tag whose mark would hold no text is removed', () => {
		expect(mend('x <o-7>', [])).toBe('x ')
		expect(mend('</o-7>y', [0])).toBe('y')
	})

	test('only the tags it is told are broken', () => {
		expect(mend('<o-1>a <o-2>b', [], undefined, (t) => t.from > 0)).toBe('<o-1>a <o-2>b</o-2>')
	})

	test('tags inside code are text', () => {
		expect(mendMarks('`<o-1>` x', [], (i) => i < 7)).toEqual([])
	})
})

describe('comment anchors (`oc-` tags)', () => {
	const A = 'k3a9x2m1'
	const B = 'zz00aa11'
	const open = (id: string) => `<oc-${id}>`
	const close = (id: string) => `</oc-${id}>`

	test('never take part in style matching, but are found with every family', () => {
		const text = `a ${open(A)}b <o-1>c</o-1>${close(A)} d`
		expect(findMarkSpans(text, styleOf).map((s) => s.tag)).toEqual(['o-1'])
		const all = findMarkSpans(text, styleOf, undefined, 'all')
		expect(all.map((s) => [s.tag, s.id, s.thread, s.from, s.to])).toEqual([
			[`oc-${A}`, null, A, 2, 43],
			['o-1', 1, null, 17, 29]
		])
		// No look for an anchor, whatever a numbered rule says.
		expect(all[0].style).toEqual({})
	})

	test('a line holding only anchors is not skipped by the quick check', () => {
		expect(findMarkSpans(`${open(A)}x${close(A)}`, styleOf, undefined, 'all')).toHaveLength(1)
	})

	test('pair by name: two threads crossing are two anchors; a wrong-length id is not an anchor', () => {
		const text = `${open(A)}a${open(B)}b${close(A)}c${close(B)}`
		expect(findMarkSpans(text, styleOf, undefined, 'all').map((s) => s.thread)).toEqual([A, B])
		expect(findMarkSpans('<oc-short>a</oc-short>', styleOf, undefined, 'all')).toEqual([])
	})

	test('withoutMarkTags strips both families, not escaped ones', () => {
		expect(withoutMarkTags(`${open(A)}<o-3>1234.5</o-3>${close(A)}`)).toBe('1234.5')
		expect(withoutMarkTags(`\\${open(A)}x`)).toBe(`\\${open(A)}x`)
	})

	test('mending: a cut anchor is closed and reopened under the same name', () => {
		// The second half of a commented phrase dragged away: its closing tag left alone at the line's start.
		const text = `moved ${close(A)} rest`
		expect(mendMarks(text, [0])).toEqual([{ from: 0, to: 0, insert: open(A) }])
		// A lone opener whose anchor would hold nothing is removed.
		expect(mendMarks(`a ${open(A)}`, [])).toEqual([{ from: 2, to: 15, insert: '' }])
		// A lone opener (the rest moved away) is closed at the cut, before the mark's lone closer there.
		expect(mendMarks(`${open(A)}ab</o-1>cd`, [15], () => false, (t) => t.from === 0)).toEqual([{ from: 15, to: 15, insert: close(A) }])
	})

	test('nesting: an anchor crossing bold or a mark is split, each piece keeping its name', () => {
		const text = `${open(A)}a **b${close(A)} c**`
		expect(nestMarks(text, markerPairs(text, '**')).text).toBe(`${open(A)}a ${close(A)}**${open(A)}b${close(A)} c**`)
		const crossing = `<o-1>a${open(A)}b</o-1>c${close(A)}`
		const nested = nestMarks(crossing, []).text
		expect(findMarkSpans(nested, styleOf, undefined, 'all').every((m, _, all) => all.every((o) => o === m || o.to <= m.from || m.to <= o.from || (o.from >= m.openTo && o.to <= m.closeFrom) || (m.from >= o.openTo && m.to <= o.closeFrom)))).toBe(true)
		expect(withoutMarkTags(nested)).toBe('abc')
	})

	test('an emptied anchor is removed, which detaches its thread', () => {
		expect(nestMarks(`a${open(A)}${close(A)}b`, []).text).toBe('ab')
	})

	test('anchors get no number: renumbering, used ids and the allocator ignore them', () => {
		const text = `${open(A)}a${close(A)} <o-2>b</o-2>`
		expect([...usedMarkIds(text)]).toEqual([2])
		expect(renumberMarks(text, new Map([[2, 5]]))).toBe(`${open(A)}a${close(A)} <o-5>b</o-5>`)
		expect(new MarkAllocator(new Map(), usedMarkIds(text)).idFor({ color: 'red' })).toBe(3)
	})
})
