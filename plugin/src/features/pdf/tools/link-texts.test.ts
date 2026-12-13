import { describe, expect, test } from 'bun:test'
import { applyEdits, invertEdits, type LinkRemap } from '../core/rewrite'
import { commentRanges, jsonObjects, mentionsFile, rewriteBlockLinks, rewriteBookmarks, rewriteCanvasLinks, rewriteNoteLinks, type BookmarkItem } from './link-texts'

/** Page 2 deleted, page 3 moved to the front: old 1 → 2, 2 → gone, 3 → 1. */
const remap: LinkRemap = { pages: [2, null, 1] }
const isPaper = (linkpath: string) => linkpath.toLowerCase() === 'paper.pdf' || linkpath.toLowerCase() === 'papers/paper.pdf'

describe('notes', () => {
	test('links and embeds follow their pages; a link to a deleted page is left and listed', () => {
		const text = 'See [[Paper.pdf#page=3|the result]] and ![[Paper.pdf#page=1]] but not [[Paper.pdf#page=2]].'
		const result = rewriteNoteLinks(text, isPaper, remap)
		expect(result.text).toBe('See [[Paper.pdf#page=1|the result]] and ![[Paper.pdf#page=2]] but not [[Paper.pdf#page=2]].')
		expect(result.problems).toEqual([expect.objectContaining({ text: '[[Paper.pdf#page=2]]', status: 'deleted' })])
	})

	test('the comments system’s sections are left to its own holder', () => {
		const text = 'Body [[Paper.pdf#page=3]]\n<!-- oxidian-comments -->\n- [[Paper.pdf#page=3&id=h1|p. 3]] a comment\n<!-- /oxidian-comments -->\nAfter [[Paper.pdf#page=1]]'
		const result = rewriteNoteLinks(text, isPaper, remap)
		expect(result.text).toBe('Body [[Paper.pdf#page=1]]\n<!-- oxidian-comments -->\n- [[Paper.pdf#page=3&id=h1|p. 3]] a comment\n<!-- /oxidian-comments -->\nAfter [[Paper.pdf#page=2]]')
		expect(commentRanges(text)).toHaveLength(1)
	})

	test('undo puts every link back, even after the note was edited around them', () => {
		const text = 'A [[Paper.pdf#page=3]] B [[Paper.pdf#page=1]]'
		const result = rewriteNoteLinks(text, isPaper, remap)
		const edited = `New line\n${result.text}`
		expect(applyEdits(edited, invertEdits(result.edits)).text).toBe(`New line\n${text}`)
	})

	test('links to another PDF of the same name in another folder are left alone (the resolver decides)', () => {
		const result = rewriteNoteLinks('[[Other/Paper.pdf#page=3]] [[Paper.pdf#page=3]]', (linkpath) => linkpath === 'Paper.pdf', remap)
		expect(result.text).toBe('[[Other/Paper.pdf#page=3]] [[Paper.pdf#page=1]]')
	})
})

describe('fenced blocks', () => {
	const drawing = [
		'---',
		'oxidian-drawing: true',
		'---',
		'Text with [[Paper.pdf#page=3]] in prose stays for the notes pass.',
		'```oxidian-drawing',
		'{"version":1}',
		'{"id":"p1","type":"pdf","x":0,"y":0,"w":100,"h":100,"link":"[[Paper.pdf#page=3&rect=72,300,410,460]]"}',
		'{"id":"q1","type":"quote","x":0,"y":0,"w":100,"h":100,"link":"[[Paper.pdf#page=2&id=q7|p. 2]]","text":"Energy is conserved"}',
		'```',
		'```oxidian-sheet',
		'{"sheet":"S","cell":"A1","input":"[[Paper.pdf#page=1]]"}',
		'```'
	].join('\n')

	test('a drawing’s pdf and quote elements follow; the rect stays as it was (user space never moves)', () => {
		const result = rewriteBlockLinks(drawing, 'oxidian-drawing', isPaper, remap)
		expect(result.text).toContain('"link":"[[Paper.pdf#page=1&rect=72,300,410,460]]"')
		expect(result.text).toContain('"link":"[[Paper.pdf#page=2&id=q7|p. 2]]"')
		expect(result.problems).toEqual([expect.objectContaining({ text: '[[Paper.pdf#page=2&id=q7|p. 2]]', status: 'deleted' })])
		// Prose and other blocks are other passes' work.
		expect(result.text).toContain('Text with [[Paper.pdf#page=3]] in prose')
		expect(result.text).toContain('"input":"[[Paper.pdf#page=1]]"')
	})

	test('a sheet cell follows; edits are offsets in the whole note, so undo works on the note', () => {
		const result = rewriteBlockLinks(drawing, 'oxidian-sheet', isPaper, remap)
		expect(result.text).toContain('"input":"[[Paper.pdf#page=2]]"')
		expect(applyEdits(result.text, invertEdits(result.edits)).text).toBe(drawing)
	})

	test('only files that mention the PDF are parsed, whether its name is written plainly or encoded', () => {
		expect(mentionsFile('[My Paper](My%20Paper.pdf#page=2)', 'My Paper.pdf')).toBe(true)
		expect(mentionsFile('"link":"[[my paper.PDF]]"', 'My Paper.pdf')).toBe(true)
		expect(mentionsFile('nothing here', 'My Paper.pdf')).toBe(false)
	})
})

describe('Obsidian Canvas', () => {
	const canvas = JSON.stringify(
		{
			nodes: [
				{ id: 'a', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=3', x: 0, y: 0, width: 400, height: 400 },
				{ id: 'b', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=2&rect=1,2,3,4', x: 0, y: 0, width: 400, height: 400 },
				{ id: 'c', type: 'file', file: 'Papers/Paper.pdf', x: 0, y: 0, width: 400, height: 400 },
				{ id: 'd', type: 'text', text: 'Quote [[Paper.pdf#page=1|p. 1]]', x: 0, y: 0, width: 400, height: 400 },
				{ id: 'e', type: 'file', file: 'Other.pdf', subpath: '#page=3', x: 0, y: 0, width: 1, height: 1 }
			],
			edges: []
		},
		null,
		'\t'
	)

	test('file nodes’ subpaths and text nodes’ links follow; the rest of the file is untouched', () => {
		const result = rewriteCanvasLinks(canvas, 'Papers/Paper.pdf', isPaper, remap, remap)
		const nodes = JSON.parse(result.text).nodes
		expect(nodes.map((n: { subpath?: string; text?: string }) => n.subpath ?? n.text)).toEqual(['#page=1', '#page=2&rect=1,2,3,4', undefined, 'Quote [[Paper.pdf#page=2|p. 1]]', '#page=3'])
		expect(result.problems).toEqual([expect.objectContaining({ text: 'Papers/Paper.pdf#page=2&rect=1,2,3,4', status: 'deleted' })])
		// Edited in place: every other line is byte for byte as it was.
		expect(result.text.split('\n').length).toBe(canvas.split('\n').length)
		expect(applyEdits(result.text, invertEdits(result.edits)).text).toBe(canvas)
	})

	test('when pages moved to another file (split), the node points at that file', () => {
		const split: LinkRemap = { pages: [1, 1, 2], files: [null, 'Papers/Paper (part 2).pdf', 'Papers/Paper (part 2).pdf'] }
		const nodes = JSON.parse(rewriteCanvasLinks(canvas, 'Papers/Paper.pdf', isPaper, split, split).text).nodes
		expect(nodes[0]).toMatchObject({ file: 'Papers/Paper (part 2).pdf', subpath: '#page=2' })
		expect(nodes[1]).toMatchObject({ file: 'Papers/Paper (part 2).pdf', subpath: '#page=1&rect=1,2,3,4' })
	})

	test('a file that isn’t JSON is left alone', () => {
		expect(jsonObjects('{"nodes": [')).toBeNull()
		expect(rewriteCanvasLinks('not json', 'Papers/Paper.pdf', isPaper, remap, remap).edits).toEqual([])
	})

	test('the JSON reader finds every object’s string members with their places', () => {
		const text = '{"a":"x","b":[{"c":"y\\"z"}],"n":-1.5e3,"t":true}'
		const objects = jsonObjects(text)!
		expect(objects).toHaveLength(2)
		expect(objects[1].get('c')).toEqual({ value: 'y"z', from: 19, to: 25 })
		expect(text.slice(19, 25)).toBe('"y\\"z"')
	})
})

describe('core Bookmarks', () => {
	test('entries to the PDF’s pages follow, groups included; a deleted page’s entry is listed and left', () => {
		const items: BookmarkItem[] = [
			{ type: 'file', path: 'Papers/Paper.pdf', subpath: '#page=3', title: 'Result' },
			{ type: 'group', title: 'Reading', items: [{ type: 'file', path: 'Papers/Paper.pdf', subpath: '#page=2' }] },
			{ type: 'file', path: 'Papers/Paper.pdf' },
			{ type: 'file', path: 'Other.pdf', subpath: '#page=3' }
		]
		const { changes, problems } = rewriteBookmarks(items, 'Papers/Paper.pdf', remap)
		expect(items[0].subpath).toBe('#page=1')
		expect(items[1].items![0].subpath).toBe('#page=2')
		expect(items[3].subpath).toBe('#page=3')
		expect(changes).toEqual([{ item: items[0], path: 'Papers/Paper.pdf', subpath: '#page=3' }])
		expect(problems).toEqual([{ text: 'Papers/Paper.pdf#page=2', status: 'deleted' }])
	})
})
