import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { chartBlock } from '../charts/block-source'
import { defaultChart } from '../charts/definition'
import { workHeld } from '../../shared/held-work'
import { copyText, elementsAsMarkdown, keptByPaste, pastedComments, pastedFrom, textSelectedIn, type MarkdownLinks } from './clipboard'
import { toClipboard } from './edit'
import { pdfPartFromPaste } from './pdf-element'
import type { BoxElement, CommentElement, DrawingElement, PathElement, StrokeElement } from './model'

/** Links as a vault with wikilinks writes them; frames embeddable (the drawing is a note). */
const links: MarkdownLinks = { embed: (path) => `![[${path}]]`, frame: (name) => `![[Draw#${name}]]` }

const box = (id: string, fields: Partial<BoxElement>, x = 0, y = 0): BoxElement => ({ id, type: 'rectangle', x, y, w: 100, h: 50, ...fields }) as BoxElement

describe('copied elements as Markdown', () => {
	test('an image pastes as an embed of its file', () => {
		const image = box('i', { type: 'image', src: 'People/Avatars/Arthur Refslund.png' })
		expect(elementsAsMarkdown([image], links)).toBe('![[People/Avatars/Arthur Refslund.png]]')
	})

	test('an embed pastes as the same embed in a note (a video too), or as its web address', () => {
		expect(elementsAsMarkdown([box('n', { type: 'embed', src: 'Plans#^a1b2' })], links)).toBe('![[Plans#^a1b2]]')
		expect(elementsAsMarkdown([box('w', { type: 'embed', src: 'https://youtu.be/dQw4w9WgXcQ' })], links)).toBe('![](https://youtu.be/dQw4w9WgXcQ)')
		expect(elementsAsMarkdown([box('c', { type: 'embed', src: 'Plans', caption: 'Our plan' })], links)).toBe('![[Plans|Our plan]]')
		// A site a note can't embed is written as its link.
		expect(elementsAsMarkdown([box('v', { type: 'embed', src: 'https://vimeo.com/1', caption: 'Talk' })], links)).toBe('[Talk](https://vimeo.com/1)')
		expect(elementsAsMarkdown([box('p', { type: 'embed', src: 'https://pinterest.com/pin/1' })], links)).toBe('https://pinterest.com/pin/1')
	})

	test('texts, labels, tables and line labels keep their Markdown; emoji icons are the emoji', () => {
		const table = '| A | B |\n| --- | --- |\n| 1 | 2 |'
		const line: PathElement = { id: 'l', type: 'arrow', x: 0, y: 300, w: 100, h: 0, points: [[0, 0], [100, 0]], text: 'leads to' }
		const els: DrawingElement[] = [
			box('t', { type: 'text', text: 'See [[Some note]]' }, 0, 0),
			box('s', { text: '**Label**' }, 0, 100),
			box('tb', { type: 'text', text: table }, 0, 200),
			line,
			box('e', { type: 'icon', icon: '🚀' }, 0, 400),
			box('ic', { type: 'icon', icon: 'lucide-star' }, 0, 500)
		]
		expect(elementsAsMarkdown(els, links)).toBe(['See [[Some note]]', '**Label**', table, 'leads to', '🚀'].join('\n\n'))
	})

	test('shapes and ink without text have no Markdown', () => {
		const ink: StrokeElement = { id: 'k', type: 'stroke', x: 0, y: 0, w: 10, h: 10, points: [[0, 0, 1]], size: 2 }
		expect(elementsAsMarkdown([box('r', {}), box('blank', { text: '  ' }), ink], links)).toBe('')
		// A styled table's marks and rules stay behind: in a note, the note's rules would decide its looks.
		const styled = '| A |\n| - |\n| <o-1>1</o-1> |\n\n<!-- oxidian-format\no-1: fill red\n-->'
		expect(elementsAsMarkdown([box('st', { type: 'text', text: styled })], links)).toBe('| A |\n| - |\n| 1 |')
	})

	test('a quote is its callout with its source line, so it pastes back into a drawing as the quote', () => {
		const link = '[[Physics.pdf#page=3&selection=12,0,14,30&id=q7|Halliday, *Physics*, p. 3]]'
		const quote: DrawingElement = { id: 'q', type: 'quote', x: 0, y: 0, w: 320, h: 80, text: 'Energy is conserved\n\nin every \\[closed\\] system.', link }
		const copied = elementsAsMarkdown([quote], links)
		expect(copied).toBe(`> [!quote]\n> Energy is conserved\n>\n> in every \\[closed\\] system.\n> — ${link}`)
		expect(pdfPartFromPaste(copied)).toMatchObject({ type: 'quote', text: quote.text, link })
		// A vault writing Markdown links keeps its link as written.
		const markdown = '[Halliday, p. 3](Physics.pdf#page=3&id=q7)'
		expect(elementsAsMarkdown([{ ...quote, text: 'Energy.', link: markdown }], links)).toBe(`> [!quote]\n> Energy.\n> — ${markdown}`)
	})

	test('a PDF region or page is its embed, which pastes back as the same part', () => {
		const region: DrawingElement = { id: 'p', type: 'pdf', x: 0, y: 0, w: 451, h: 213, link: '[[Paper.pdf#page=3&rect=72,300,410,460]]' }
		expect(elementsAsMarkdown([region], links)).toBe('![[Paper.pdf#page=3&rect=72,300,410,460]]')
		expect(pdfPartFromPaste(elementsAsMarkdown([region], links))).toMatchObject({ type: 'pdf', link: region.link })
		expect(elementsAsMarkdown([{ ...region, link: '[Fig](Paper.pdf#page=2)' }], links)).toBe('![Fig](Paper.pdf#page=2)')
	})

	test('a chart is a chart block', () => {
		const chart = defaultChart()
		expect(elementsAsMarkdown([box('c', { type: 'chart', chart })], links)).toBe(chartBlock(chart))
	})

	test('reading order: top to bottom, and left to right along a row', () => {
		const els = [box('c', { type: 'text', text: 'C' }, 0, 200), box('b', { type: 'text', text: 'B' }, 300, 5), box('a', { type: 'text', text: 'A' }, 0, 0)]
		expect(elementsAsMarkdown(els, links)).toBe('A\n\nB\n\nC')
	})

	test('a named frame embeds, and what is in it is not written again', () => {
		const frame = box('f', { type: 'frame', name: 'Plan', w: 500, h: 500 })
		const inside = box('in', { type: 'text', text: 'Inside' }, 10, 10)
		const outside = box('out', { type: 'text', text: 'Outside' }, 0, 900)
		expect(elementsAsMarkdown([frame, inside, outside], links)).toBe('![[Draw#Plan]]\n\nOutside')
	})

	test('where frames cannot be embedded, their contents are written instead', () => {
		const frame = box('f', { type: 'frame', name: 'Plan', w: 500, h: 500 })
		const inside = box('in', { type: 'text', text: 'Inside' }, 10, 10)
		expect(elementsAsMarkdown([frame, inside], { embed: links.embed })).toBe('Inside')
	})

	test('a frame that can’t be embedded (an empty link) has its contents written', () => {
		const frame = box('f', { type: 'frame', name: 'A|B', w: 500, h: 500 })
		const inside = box('in', { type: 'text', text: 'Inside' }, 10, 10)
		expect(elementsAsMarkdown([frame, inside], { embed: links.embed, frame: () => '' })).toBe('Inside')
	})

	test('a frame inside an embedded frame is not embedded again', () => {
		const outer = box('o', { type: 'frame', name: 'Outer', w: 800, h: 800 })
		const inner = box('i', { type: 'frame', name: 'Inner', w: 200, h: 200 }, 100, 100)
		expect(elementsAsMarkdown([inner, outer], links)).toBe('![[Draw#Outer]]')
	})

	test('shapes copied with text: only the text is Markdown, and the shapes still paste back', () => {
		const els = [box('r', {}), box('s', { text: 'Label' }, 0, 100)]
		const text = copyText(els, links)
		expect(text).toBe('Label')
		expect(pastedFrom(text)?.map((el) => el.id)).toEqual(['r', 's'])
	})

	test("an idea's table loses its marks and rules in the list", () => {
		const els = [box('r', { text: 'Root <o-1>1</o-1>\n\n<!-- oxidian-format\no-1: fill red\n-->', mind: {} })]
		expect(elementsAsMarkdown(els, links)).toBe('- Root 1')
	})

	test('collapsed ideas are part of the list', () => {
		const els = [box('r', { text: 'Root', mind: {} }), box('a', { text: 'A', mind: { parent: 'r', order: 0, collapsed: true } }), box('a1', { text: 'Hidden', mind: { parent: 'a', order: 0 } })]
		expect(elementsAsMarkdown(els, links)).toBe('- Root\n\t- A\n\t\t- Hidden')
	})

	test('a mind map is a nested list, ideas under their parents in order', () => {
		const els = [
			box('r', { text: 'Trip', mind: {} }),
			box('b', { text: 'Packing', mind: { parent: 'r', order: 1 } }),
			box('a', { text: 'Route', mind: { parent: 'r', order: 0 } }),
			box('a1', { text: 'Day\none', mind: { parent: 'a', order: 0 } })
		]
		expect(elementsAsMarkdown(els, links)).toBe('- Trip\n\t- Route\n\t\t- Day one\n\t- Packing')
	})
})

describe('pasting a copy back', () => {
	test('the copied text gives back the elements it was made from', () => {
		const image = box('i', { type: 'image', src: 'a.png' })
		const text = copyText([image], links)
		expect(text).toBe('![[a.png]]')
		expect(pastedFrom(text)?.[0]).toEqual(image)
	})

	test('shapes that were cut are held until they are pasted, by whatever comes with the text; what is copied is still in its drawing', () => {
		const held = () => workHeld().includes('shapes that were cut')
		const shapes = [box('r', { text: 'Label' })]
		expect(copyText(shapes, links)).toBe('Label')
		expect(held()).toBe(false)
		for (const own of [undefined, toClipboard(shapes)]) {
			const text = copyText(shapes, links, undefined, true)
			pastedFrom('Something else')
			expect(held()).toBe(true)
			pastedFrom(text, own)
			expect(held()).toBe(false)
		}
		copyText(shapes, links, undefined, true)
		copyText(shapes, links)
		expect(held()).toBe(false)
	})

	test('elements with no Markdown are copied in the drawing’s own form, which still pastes', () => {
		const shape = box('r', {})
		const text = copyText([shape], links)
		expect(text).toBe(toClipboard([shape]))
		expect(pastedFrom(text)?.[0].id).toBe('r')
	})

	test('other text is not elements, even text a copy once had before another copy', () => {
		const first = copyText([box('t', { type: 'text', text: 'One' })], links)
		copyText([box('u', { type: 'text', text: 'Two' })], links)
		expect(pastedFrom(first)).toBeNull()
		expect(pastedFrom('hello')).toBeNull()
		expect(pastedFrom('')).toBeNull()
	})
	test('a copy comes back with Windows line endings and still gives back its elements', () => {
		const els = [box('a', { type: 'text', text: 'A' }, 0, 0), box('b', { type: 'text', text: 'B' }, 0, 100)]
		const text = copyText(els, links)
		expect(text).toBe('A\n\nB')
		expect(pastedFrom(text.replace(/\n/g, '\r\n') + '\r\n')?.map((el) => el.id)).toEqual(['a', 'b'])
	})

	test('the elements under the drawing’s own type win, so a copy survives a restart', () => {
		const shapes = [box('r', {}), box('s', { text: 'Label' }, 0, 100)]
		// (Another copy since, as after a restart: the text alone would be just the label.)
		copyText([box('x', { type: 'text', text: 'X' })], links)
		expect(pastedFrom('Label')).toBeNull()
		expect(pastedFrom('Label', toClipboard(shapes))?.map((el) => el.id)).toEqual(['r', 's'])
		// Something that isn't the drawing's form under that type is passed over.
		expect(pastedFrom('hello', 'nonsense')).toBeNull()
	})
})

describe('text selected in the background takes copy and cut from the selected elements', () => {
	/** An editor with a PDF's pages behind it (one sentence on them) and a field elsewhere. */
	function page() {
		const doc = new Window().document as unknown as Document
		doc.body.innerHTML = '<div class="editor"><div class="background"><span class="line">Energy is conserved.</span></div><p class="other">Elsewhere</p></div>'
		const select = (node: Node, from: number, to: number) => {
			const range = doc.createRange()
			range.setStart(node, from)
			range.setEnd(node, to)
			const selection = doc.getSelection()!
			selection.removeAllRanges()
			selection.addRange(range)
			return selection
		}
		return { doc, background: doc.querySelector('.background')!, line: doc.querySelector('.line')!.firstChild!, other: doc.querySelector('.other')!.firstChild!, select }
	}

	test('words selected on the pages: the text is copied, not the shapes', () => {
		const { background, line, select } = page()
		expect(textSelectedIn(background, select(line, 0, 6))).toBe(true)
	})

	test('no text selected, text selected elsewhere, or no background: the shapes are', () => {
		const { background, line, other, select } = page()
		expect(textSelectedIn(background, select(line, 3, 3))).toBe(false)
		expect(textSelectedIn(background, select(other, 0, 4))).toBe(false)
		expect(textSelectedIn(undefined, select(line, 0, 6))).toBe(false)
		expect(textSelectedIn(background, null)).toBe(false)
	})
})

describe('comment pins in a copy', () => {
	const label: BoxElement = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 100, h: 50, text: 'Label' }
	const pin: DrawingElement = { id: 'pz81q0ad', type: 'comment', x: 92, y: 7.5, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'r', fx: 0.92, fy: 0.15 } }

	test("pasted into a note or a sheet, a copy brings no comments, even a pin carrying a text", () => {
		expect(elementsAsMarkdown([label, { ...pin, text: 'Not the drawing’s words' }], links)).toBe('Label')
	})

	test("the drawing's own form of a copy, and the copy remembered for pasting back, leave pins out", () => {
		const shape: BoxElement = { ...label, text: undefined }
		const text = copyText([shape, pin], links)
		expect(pastedFrom(text)?.map((el) => el.id)).toEqual(['r'])
		expect(pastedFrom('', text)?.map((el) => el.id)).toEqual(['r'])
	})
})

describe('comments carried by a copy (Docs/Comments (design).md → Cut and copy)', () => {
	const shape: BoxElement = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 100, h: 50 }
	const pin: CommentElement = { id: 'pz81q0ad', type: 'comment', x: 92, y: 7.5, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'r', fx: 0.92, fy: 0.15 } }
	const lines = ['{"id":"k3a9x2m1","type":"thread","by":"a","name":"A","at":"2026-01-01T00:00:00.000Z"}']

	test('the pins on copied shapes and their threads’ lines come back with the paste, by either way it arrives', () => {
		const text = copyText([shape], links, { pins: [pin], lines })
		// Plain text only (the menu's Paste): the copy remembered.
		expect(pastedComments(text)).toEqual({ pins: [pin], lines })
		// The drawing's own type (after a restart, say).
		expect(pastedComments('', toClipboard([shape], { pins: [pin], lines }))).toEqual({ pins: [pin], lines })
		// A copy without pins carries none.
		const plain = copyText([shape], links)
		expect(pastedComments(plain)).toBeNull()
	})

	test('a cut’s first paste keeps threads not anchored where it lands; its second paste copies', () => {
		const cut = { pins: [pin], lines, cut: { token: 'cut-one', from: 'Sketch.md' } }
		const first = keptByPaste(cut, new Set(['already1']))
		expect(first?.('k3a9x2m1')).toBe(true)
		// (A thread already anchored where it's pasted is copied even on the first paste.)
		expect(first?.('already1')).toBe(false)
		expect(keptByPaste(cut, new Set())).toBeUndefined()
		// Another cut is a first paste of its own.
		expect(keptByPaste({ ...cut, cut: { token: 'cut-two', from: 'Sketch.md' } }, new Set())?.('k3a9x2m1')).toBe(true)
	})

	test('a copy keeps nothing: every paste of it copies', () => {
		expect(keptByPaste({ pins: [pin], lines }, new Set())).toBeUndefined()
	})
})
