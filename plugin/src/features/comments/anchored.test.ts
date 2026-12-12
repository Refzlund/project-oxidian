import { expect, test } from 'bun:test'
import { anchoredThreads } from './anchored'

const ids = (text: string) => [...anchoredThreads(text)].sort()

test('note text: every opening oc- tag, each id once', () => {
	const text = 'One <oc-aaaaaaa1>bit</oc-aaaaaaa1> and <oc-bbbbbbb2>another\nline</oc-bbbbbbb2>, again <oc-aaaaaaa1>x</oc-aaaaaaa1>\n'
	expect(ids(text)).toEqual(['aaaaaaa1', 'bbbbbbb2'])
})

test('a closing tag alone, a style mark or a malformed id anchors nothing', () => {
	expect(ids('</oc-aaaaaaa1> <o-1>styled</o-1> <oc-short>x</oc-short> <oc-ABCDEFGH>x</oc-ABCDEFGH>')).toEqual([])
})

test('tags in fenced code and in frontmatter are examples, not anchors', () => {
	const text = ['---', 'note: <oc-fffffff1>', '---', '```md', '<oc-ccccccc1>x</oc-ccccccc1>', '```', '~~~~', '<oc-ccccccc2>', '~~~~', 'real <oc-ddddddd1>x</oc-ddddddd1>'].join('\n')
	expect(ids(text)).toEqual(['ddddddd1'])
})

test('a fence closes only with the same character, at least as long', () => {
	const text = ['````', '```', '<oc-ccccccc1>', '~~~~', '<oc-ccccccc2>', '````', '<oc-ddddddd1>'].join('\n')
	expect(ids(text)).toEqual(['ddddddd1'])
})

test('drawing and PDF blocks: comment elements, not other elements or broken lines', () => {
	const text = [
		'```oxidian-drawing',
		'{"version":1}',
		'{"id":"e1","type":"rect","x":0,"y":0,"w":10,"h":10,"thread":"nope0000"}',
		'{"id":"c1","type":"comment","x":5,"y":5,"w":0,"h":0,"thread":"draw0001","on":{"id":"e1","fx":0.5,"fy":0.5}}',
		'{"id":"c2","type":"comment","thread":"draw0002"',
		'```',
		'',
		'```oxidian-pdf',
		'{"id":"c3","type":"comment","page":2,"thread":"pdf00001"}',
		'```'
	].join('\n')
	expect(ids(text)).toEqual(['draw0001', 'pdf00001'])
})

test('sheet blocks: every comments[].thread on a cell line', () => {
	const text = [
		'```oxidian-sheet',
		'{"type":"oxidian-sheet","version":1}',
		'{"sheet":"s1","cell":"A1","value":"1","comments":[{"thread":"cell0001"},{"thread":"cell0002","x":["left",4]}]}',
		'{"sheet":"s1","cell":"B1","value":"<oc-zzzzzzz1>"}',
		'{"sheet":"s1","cell":"C1","comments":"not a list"}',
		'```'
	].join('\n')
	expect(ids(text)).toEqual(['cell0001', 'cell0002'])
})

test('an unclosed block runs to the end, as the block readers read it', () => {
	const text = ['text <oc-ddddddd1>x</oc-ddddddd1>', '```oxidian-drawing', '{"id":"c1","type":"comment","thread":"draw0001"}', 'more <oc-ddddddd2>'].join('\n')
	expect(ids(text)).toEqual(['ddddddd1', 'draw0001'])
})

test('the union of all three in one note, with Windows line endings', () => {
	const text = ['Para <oc-ddddddd1>x</oc-ddddddd1>', '```oxidian-drawing', '{"type":"comment","thread":"draw0001"}', '```', '```oxidian-sheet', '{"cell":"A1","comments":[{"thread":"cell0001"}]}', '```'].join('\r\n')
	expect(ids(text)).toEqual(['cell0001', 'ddddddd1', 'draw0001'])
})

test("the comments section's own lines never anchor: their < and > are escaped", () => {
	const text = 'Text\n\n<!-- oxidian-comments\n{"id":"m1","type":"message","thread":"k3a9x2m1","by":"p","name":"A","at":"t","text":"see \\u003coc-k3a9x2m1\\u003e"}\n-->\n'
	expect(ids(text)).toEqual([])
})
