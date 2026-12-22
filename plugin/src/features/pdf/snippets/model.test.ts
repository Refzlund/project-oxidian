import { describe, expect, test } from 'bun:test'
import { newDrawingNote, writeDrawingNote } from '../../drawings/format'
import type { DrawingElement } from '../../drawings/model'
import { defaultSignature, folderPath, inFolder, kindOf, signatureChoices, snippetOf, snippetPath, sortSnippets, type Snippet } from './model'

/** A drawing element of a type, the rest filler (a stroke has points, or reading it drops it). */
const el = (type: string, extra: Record<string, unknown> = {}) =>
	({ id: `${type}-${Math.random()}`, type, x: 0, y: 0, w: 10, h: 10, ...(type === 'stroke' ? { points: [[0, 0, 0.5], [10, 10, 0.5]], size: 2 } : {}), ...extra }) as DrawingElement

/** A drawing note's text holding these elements. */
const note = (elements: DrawingElement[]) => writeDrawingNote(newDrawingNote(), { version: 1, elements })

/** A snippet with just a path and a name. */
const named = (path: string): Snippet => ({ path, name: path.replace(/^.*\//, '').replace(/\.md$/, ''), kind: 'drawn', elements: [el('rectangle')] })

describe('kindOf', () => {
	test('a picture anywhere makes it an image snippet', () => {
		expect(kindOf([el('stroke'), el('image', { src: 'a.png' })])).toBe('image')
	})

	test('texts alone make it a text snippet; texts with anything else, drawn', () => {
		expect(kindOf([el('text', { text: 'a' }), el('text', { text: 'b' })])).toBe('text')
		expect(kindOf([el('text', { text: 'a' }), el('stroke')])).toBe('drawn')
		expect(kindOf([el('stroke')])).toBe('drawn')
	})
})

describe('folders', () => {
	test('the setting is read without slashes at its ends', () => {
		expect(folderPath(' /Oxidian/Snippets/ ')).toBe('Oxidian/Snippets')
	})

	test('notes in the folder or deeper are in it; a folder only sharing its start is not', () => {
		expect(inFolder('Oxidian/Snippets/Sig.md', 'Oxidian/Snippets')).toBe(true)
		expect(inFolder('Oxidian/Snippets/Old/Sig.md', 'Oxidian/Snippets/')).toBe(true)
		expect(inFolder('Oxidian/Snippets old/Sig.md', 'Oxidian/Snippets')).toBe(false)
		expect(inFolder('Oxidian/Snippets/Sig.png', 'Oxidian/Snippets')).toBe(false)
		expect(inFolder('Anywhere/Sig.md', '')).toBe(true)
	})
})

describe('snippetOf', () => {
	test('a drawing note with elements is a snippet named after its file', () => {
		const snippet = snippetOf('Snips/Signature.md', note([el('stroke')]))
		expect(snippet).toMatchObject({ path: 'Snips/Signature.md', name: 'Signature', kind: 'drawn' })
		expect(snippet?.elements).toHaveLength(1)
	})

	test('a note that is not a drawing note is not a snippet, even holding a drawing block', () => {
		const text = note([el('stroke')]).replace('oxidian-drawing: true', 'oxidian-drawing: false')
		expect(snippetOf('Snips/A.md', text)).toBeNull()
		expect(snippetOf('Snips/B.md', note([el('stroke')]).replace(/^---[\s\S]*?---\n/, ''))).toBeNull()
	})

	test('an empty drawing is not a snippet: there is nothing to place', () => {
		expect(snippetOf('Snips/Empty.md', newDrawingNote())).toBeNull()
	})

	test('the flag is read from Obsidian’s properties when given', () => {
		const text = note([el('stroke')])
		expect(snippetOf('Snips/A.md', text, { 'oxidian-drawing': true })).not.toBeNull()
		expect(snippetOf('Snips/A.md', text, {})).toBeNull()
	})
})

describe('defaultSignature', () => {
	const snippets = [named('S/Stamp.md'), named('S/signature.md'), named('S/Initials.md')]

	test('the one chosen in the settings wins', () => {
		expect(defaultSignature(snippets, 'S/Initials.md')?.path).toBe('S/Initials.md')
	})

	test('otherwise the snippet named Signature, in any case; a chosen one that is gone falls back to it', () => {
		expect(defaultSignature(snippets)?.path).toBe('S/signature.md')
		expect(defaultSignature(snippets, 'S/Gone.md')?.path).toBe('S/signature.md')
	})

	test('none without one', () => {
		expect(defaultSignature([named('S/Stamp.md')])).toBeNull()
	})
})

test('snippets are in name order, ignoring case, numbers as numbers', () => {
	const order = sortSnippets([named('S/b.md'), named('S/A 10.md'), named('S/A 2.md')]).map((s) => s.name)
	expect(order).toEqual(['A 2', 'A 10', 'b'])
})

test('what Sign can sign with: drawn and picture snippets and texts named so, the default first', () => {
	const typed = (path: string): Snippet => ({ ...named(path), kind: 'text' })
	const all = [named('S/Initials.md'), typed('S/Paid.md'), typed('S/Signature 2.md'), named('S/Signature.md')]
	expect(signatureChoices(all).map((s) => s.name)).toEqual(['Signature', 'Initials', 'Signature 2'])
	expect(signatureChoices(all, 'S/Paid.md').map((s) => s.name)).toEqual(['Paid', 'Initials', 'Signature', 'Signature 2'])
	expect(signatureChoices([typed('S/Paid.md')])).toEqual([])
})

describe('snippetPath', () => {
	test('a new snippet goes in the folder, numbered when its name is taken', () => {
		const taken = new Set(['Snips/Signature.md', 'Snips/Signature 2.md'])
		expect(snippetPath('Snips/', 'Signature', (p) => taken.has(p))).toBe('Snips/Signature 3.md')
		expect(snippetPath('Snips', 'Stamp', (p) => taken.has(p))).toBe('Snips/Stamp.md')
	})

	test('characters a file name cannot hold are left out; nothing left is a Snippet', () => {
		expect(snippetPath('', 'Paid: 2/3 #done', () => false)).toBe('Paid 23 done.md')
		expect(snippetPath('S', '/:?', () => false)).toBe('S/Snippet.md')
	})
})
