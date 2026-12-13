import { describe, expect, test } from 'bun:test'
import { labelText, MermaidError, plainLabel, settingValue, Shapes, sourceLines, statementsOf, wrappedLabel, type MeasureLabel } from './mermaid-common'
import { isPath } from './model'

/** A stand-in for the editor's text measuring: half the font size a character, 1.25 a line. */
const measure: MeasureLabel = (text, size) => {
	const lines = text.split('\n')
	return { w: Math.max(...lines.map((line) => line.length)) * size * 0.5, h: lines.length * size * 1.25 }
}

describe('reading the code', () => {
	test('sourceLines drops a fence, front matter, directives (over several lines too), comments and blank lines, keeping indents', () => {
		const lines = sourceLines('```mermaid\n---\ntitle: T\n---\n%%{init: {\n  "theme": "dark"\n}}%%\nmindmap\n\n  %% a comment\n  Root\n\tTabbed\n```')
		expect(lines).toEqual([
			{ text: 'mindmap', indent: 0 },
			{ text: 'Root', indent: 2 },
			{ text: 'Tabbed', indent: 1 }
		])
		// An unclosed front matter is all settings: nothing is left.
		expect(sourceLines('---\ngraph TD\nA-->B')).toEqual([])
	})

	test('statementsOf splits at ; outside quotes and brackets, and keeps a quoted label over lines whole', () => {
		expect(statementsOf('graph LR;A-->B;B["x;y"]-->C %% note\n"a\nb"')).toEqual(['graph LR', 'A-->B', 'B["x;y"]-->C', '"a\nb"'])
		// The `;` ending a character code isn't a statement's end.
		expect(statementsOf('graph LR\nA -- I #9829; it --> B;C')).toEqual(['graph LR', 'A -- I #9829; it --> B', 'C'])
	})

	test('labelText reads quotes, <br>, character codes and Markdown strings; plainLabel escapes what Markdown would read', () => {
		expect(labelText('"A #quot;q#quot; #9829;<br/>next"')).toBe('A "q" ♥\nnext')
		expect(labelText('"`**kept**`"')).toBe('**kept**')
		expect(plainLabel('List<int> *x* $y #h')).toBe('List\\<int\\> \\*x\\* \\$y \\#h')
		expect(plainLabel('- item\n1. step')).toBe('\\- item\n1\\. step')
	})
})

describe('labels and settings', () => {
	test('wrappedLabel breaks at blanks to fit, keeps a long word whole, and escapes after wrapping', () => {
		expect(wrappedLabel('one two three four', 8 * 8, measure)).toBe('one two\nthree\nfour')
		expect(wrappedLabel('unbreakableword x', 8 * 4, measure)).toBe('unbreakableword\nx')
		// A wrapped line that starts like a list is escaped, so it isn't one.
		expect(wrappedLabel('steps 1 - 2', 8 * 7, measure)).toBe('steps 1\n\\- 2')
		expect(wrappedLabel('"`**kept**`"', 100, measure)).toBe('**kept**')
	})

	test('settingValue reads front matter (any depth, rest of the line) and directives, quoted or not', () => {
		const source = "---\nconfig:\n  gitGraph:\n    mainBranchName: 'MetroLine1'\n    mainBranchOrder: 2\n---\ngitGraph\n  commit"
		expect(settingValue(source, 'mainBranchName')).toBe('MetroLine1')
		expect(settingValue(source, 'mainBranchOrder')).toBe('2')
		expect(settingValue(source, 'showBranches')).toBeUndefined()
		const directive = "%%{init: { 'gitGraph': {'showBranches': false, 'mainBranchName': \"trunk\"}} }%%\ngitGraph\n  commit"
		expect(settingValue(directive, 'showBranches')).toBe('false')
		expect(settingValue(directive, 'mainBranchName')).toBe('trunk')
		// The diagram's own lines aren't settings.
		expect(settingValue('timeline\n  title: x : y', 'title')).toBeUndefined()
		const fenced = '```mermaid\n---\ntitle: "TCP Packet"\nconfig:\n  xyChart:\n    plotColorPalette: #000000, #0000FF\n    showTitle: no\n---\npacket\n```'
		expect(settingValue(fenced, 'title')).toBe('TCP Packet')
		// A front-matter value is the rest of its line, commas and all.
		expect(settingValue(fenced, 'plotColorPalette')).toBe('#000000, #0000FF')
		expect(settingValue('packet\n0-1: "a"', 'title')).toBeUndefined()
	})
})

describe('Shapes', () => {
	test('gives each element its own id, rounds boxes, and returns frames, then boxes, then lines, moved to the point given', () => {
		const shapes = new Shapes(() => 0.5)
		const a = shapes.box('rectangle', { x: 0.4, y: 0.6, w: 99.6, h: 40 }, 'A')
		const line = shapes.connect(a, shapes.box('ellipse', { x: 200, y: 0, w: 60, h: 40 }, 'B'), { endHead: 'arrow', text: 'go' })
		shapes.frame({ x: -20, y: -20, w: 300, h: 80 }, 'Group')
		shapes.text({ x: 0, y: 100, w: 50, h: 20 }, 'note')
		const { elements, warnings } = shapes.result({ x: 10, y: 20 }, 'empty')
		expect(elements.map((el) => el.type)).toEqual(['frame', 'rectangle', 'ellipse', 'text', 'arrow'])
		expect(new Set(elements.map((el) => el.id)).size).toBe(5)
		expect(elements[1]).toMatchObject({ x: 10, y: 21, w: 100, h: 40, text: 'A', fontSize: 16 })
		expect(line).toMatchObject({ start: { id: a.id }, endHead: 'arrow', text: 'go', fontSize: 16 })
		expect(warnings).toEqual([])
	})

	test('a frame’s name loses the characters that would stop it being embedded', () => {
		const shapes = new Shapes(Math.random)
		expect(shapes.frame({ x: 0, y: 0, w: 10, h: 10 }, 'Loop [every #1 | ^x]').name).toBe('Loop every 1 x')
	})

	test('a path without heads is a line; "none" heads are left out; nothing made is an error', () => {
		const shapes = new Shapes(Math.random)
		const plain = shapes.path([{ x: 0, y: 0 }, { x: 10, y: 0 }], { startHead: 'none', endHead: 'none' })
		expect(plain.type).toBe('line')
		expect('startHead' in plain).toBe(false)
		expect(isPath(plain)).toBe(true)
		expect(() => new Shapes(Math.random).result({ x: 0, y: 0 }, 'Nothing here.')).toThrow(MermaidError)
		expect(() => new Shapes(Math.random).result({ x: 0, y: 0 }, 'Nothing here.')).toThrow('Nothing here.')
	})
})
