import { describe, expect, mock, test } from 'bun:test'
import { StateField } from '@codemirror/state'
import { defaultSettings } from '../../../settings/settings'

// Obsidian's Live Preview flag, always on (as the formatting tests: Bun shares module mocks between files).
const livePreview = StateField.define<boolean>({ create: () => true, update: (v) => v })
mock.module('obsidian', () => ({
	editorLivePreviewField: livePreview,
	editorInfoField: livePreview,
	setIcon: () => {},
	Menu: class {},
	Modal: class {},
	Notice: class {},
	TFile: class {},
	TFolder: class {},
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

const { editorState } = await import('../../formatting/test-editor')
const { formattingExtension } = await import('../../formatting/live-preview')
const { markNotation } = await import('../../formatting/format-section')
const { anchorInsertions, anchorRemovals, commentRefusal, findAnchors, headingRefusal, threadAt, anchorField } = await import('./note-anchor')

const options = { wysiwyg: () => defaultSettings.wysiwyg, textStyles: () => defaultSettings.textStyles }
const state = (doc: string) => editorState(doc, [livePreview, markNotation.of('marks'), formattingExtension(options), anchorField], true)

const A = 'k3a9x2m1'
const B = 'zz11yy22'
const o = (id = A) => `<oc-${id}>`
const c = (id = A) => `</oc-${id}>`

/** The refusal for the first occurrence of `word` in `doc`, selected. */
function refusalOn(doc: string, word: string): string | null {
	const s = state(doc)
	const from = doc.indexOf(word)
	return commentRefusal(s, from, from + word.length)
}

describe('finding anchors', () => {
	test('each thread is paired per line, in the order threads open', () => {
		const doc = `a ${o(B)}b${c(B)} and ${o()}c\n${c()}\n${o()}d${c()} e`
		const anchors = findAnchors(state(doc).doc)
		expect([...anchors.keys()]).toEqual([B, A])
		// (The first line's `<oc-A>` has no closer on its line: a tag without a partner anchors nothing.)
		expect(anchors.get(A)!.map((r) => doc.slice(r.openTo, r.closeFrom))).toEqual(['d'])
		expect(anchors.get(B)!.map((r) => doc.slice(r.from, r.to))).toEqual([`${o(B)}b${c(B)}`])
	})

	test('tags in code blocks and the frontmatter are text, not anchors', () => {
		const doc = `---\nx: ${o()}y${c()}\n---\n\`\`\`\n${o(B)}code${c(B)}\n\`\`\`\nplain`
		expect(findAnchors(state(doc).doc).size).toBe(0)
	})

	test('the field follows edits beside the text and re-reads when a tag is typed', () => {
		const doc = `ab ${o()}cd${c()}`
		let s = state(doc)
		s = s.update({ changes: { from: 0, insert: 'XY' } }).state
		const range = s.field(anchorField).get(A)![0]
		expect(s.doc.sliceString(range.openTo, range.closeFrom)).toBe('cd')
		s = s.update({ changes: { from: 0, insert: `${o(B)}z${c(B)}` } }).state
		expect([...s.field(anchorField).keys()]).toEqual([B, A])
		expect(threadAt(s.field(anchorField), s.doc.toString().indexOf('cd') + 1)).toBe(A)
	})
})

describe('where a comment may go', () => {
	test('plain text and list items are offered', () => {
		expect(refusalOn('Some words here', 'words')).toBeNull()
		expect(refusalOn('- one\n- two', 'two')).toBeNull()
	})

	test('an empty selection or only spaces is not', () => {
		const s = state('a   b')
		expect(commentRefusal(s, 1, 1)).not.toBeNull()
		expect(commentRefusal(s, 1, 4)).not.toBeNull()
	})

	test('not in code, maths or the frontmatter', () => {
		expect(refusalOn('```\nlet x\n```\nafter', 'let')).toMatch(/code/)
		expect(refusalOn('text `inline code` text', 'inline')).toMatch(/code/)
		expect(refusalOn('$$\nx^2\n$$\nafter', 'x^2')).toMatch(/maths/)
		expect(refusalOn('---\ntitle: Plan\n---\nbody', 'Plan')).toMatch(/properties/)
		// A selection reaching from text into code is refused too.
		expect(refusalOn('word\n```\ncode\n```', 'word\n```\nco')).toMatch(/code/)
	})

	test('not inside the sections at the note’s end', () => {
		const doc = 'Text\n\n<!-- oxidian-comments\n{"type":"thread"}\n-->\n'
		expect(refusalOn(doc, 'oxidian-comments')).not.toBeNull()
	})

	/*
		Obsidian links to a heading by its text with special characters stripped (`stripHeading`, documented in
		obsidian.d.ts: `stripHeading('foo!"#$%&()*+,.:;<=>?@^\`{|}~\/\[\]\\\r\nbar') === 'foo bar'`), and its
		metadata keeps a heading's inline HTML. This stands in for it with exactly the documented characters.
	*/
	const stripHeading = (heading: string) =>
		heading
			.replace(/[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\\r\n]/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()

	test('a tag in a heading changes the text its links match, so headings are refused', () => {
		expect(stripHeading('foo!"#$%&()*+,.:;<=>?@^`{|}~/[]\\\r\nbar')).toBe('foo bar')
		const tagged = `Quarterly ${o()}plan${c()}`
		expect(stripHeading(tagged)).not.toBe(stripHeading('Quarterly plan'))
		expect(refusalOn('## Quarterly plan\nbody', 'plan')).toBe(headingRefusal)
		expect(refusalOn('Quarterly plan\n===\nbody', 'plan')).toBe(headingRefusal)
		expect(refusalOn('> ## In a quote\nbody', 'quote')).toBe(headingRefusal)
	})
})

describe('the tags written', () => {
	test('one pair per line, after list marks, trailing spaces outside', () => {
		const doc = '- one item  \n- two items'
		const s = state(doc)
		const from = doc.indexOf('item')
		const to = doc.indexOf('two') + 3
		const next = s.update({ changes: anchorInsertions(s.doc, from, to, A) }).state.doc.toString()
		expect(next).toBe(`- one ${o()}item${c()}  \n- ${o()}two${c()} items`)
	})

	test('removing a thread removes every one of its tags and nothing else', () => {
		const doc = `${o(B)}x${c(B)} ${o()}a${c()}\n${o()}b${c()}`
		const s = state(doc)
		const next = s.update({ changes: anchorRemovals(s.field(anchorField), A) }).state.doc.toString()
		expect(next).toBe(`${o(B)}x${c(B)} a\nb`)
	})
})
