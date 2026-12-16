import { expect, test } from 'bun:test'
import type { App, TFile } from 'obsidian'
import { pdfLink } from '../view/link-format'
import { parseTarget } from '../core/link'
import { embedChoice, embedTarget, imageFileName, isCopyEmbedKey, savedImageText } from './copy-text'

/** A vault as `pdfLink` reads it: wikilinks, or Markdown links when `markdown`. */
function vault(markdown = false): App {
	return {
		vault: { getConfig: (key: string) => (key === 'useMarkdownLinks' ? markdown : undefined) },
		metadataCache: { fileToLinktext: (file: TFile) => file.name },
		fileManager: { generateMarkdownLink: (file: TFile, _from: string, subpath = '', alias = '') => `[${alias || file.basename}](${encodeURI(file.name)}${subpath})` }
	} as unknown as App
}

const paper = { name: 'Paper.pdf', basename: 'Paper', path: 'Read/Paper.pdf', extension: 'pdf' } as TFile

test('a region’s embed is the design’s link: page then rect, in the vault’s own link format', () => {
	const region = { page: 3, rect: [72, 300, 410, 460] as [number, number, number, number] }
	expect(pdfLink(vault(), paper, region, undefined, true)).toBe('![[Paper.pdf#page=3&rect=72,300,410,460]]')
	expect(pdfLink(vault(true), paper, region, undefined, true)).toBe('![Paper](Paper.pdf#page=3&rect=72,300,410,460)')
	// A picture's exact box keeps its hundredths.
	expect(pdfLink(vault(), paper, { page: 2, rect: [72, 300.12, 410.5, 460] }, undefined, true)).toBe('![[Paper.pdf#page=2&rect=72,300.12,410.5,460]]')
})

test('Copy embed takes the region just drawn, else the selection, else the page in view', () => {
	const region = { page: 3, rect: [72, 300, 410, 460] as [number, number, number, number] }
	const selected = { page: 5, rect: [70, 690, 400, 715] as [number, number, number, number] }
	expect(embedChoice(region, selected, 7)).toEqual({ target: { page: 3, rect: [72, 300, 410, 460] }, what: 'Region embed copied' })
	expect(embedChoice(null, selected, 7)).toEqual({ target: { page: 5, rect: [70, 690, 400, 715] }, what: 'Embed of the selection copied' })
	expect(embedChoice(null, null, 7)).toEqual({ target: { page: 7 }, what: 'Embed of page 7 copied' })
	expect(embedChoice(null, null, null)).toBeNull()
})

test('Copy embed is Ctrl+Shift+C (Cmd on a Mac), and not in a field', () => {
	const key = (over: Partial<KeyboardEvent> = {}) => ({ key: 'C', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, target: null, ...over }) as KeyboardEvent
	expect(isCopyEmbedKey(key(), false)).toBe(true)
	expect(isCopyEmbedKey(key({ key: 'c' }), false)).toBe(true)
	expect(isCopyEmbedKey(key({ ctrlKey: false, metaKey: true }), true)).toBe(true)
	// Ctrl on a Mac, Cmd elsewhere, no Shift, Alt too, another letter: not it.
	expect(isCopyEmbedKey(key(), true)).toBe(false)
	expect(isCopyEmbedKey(key({ ctrlKey: false, metaKey: true }), false)).toBe(false)
	expect(isCopyEmbedKey(key({ shiftKey: false }), false)).toBe(false)
	expect(isCopyEmbedKey(key({ altKey: true }), false)).toBe(false)
	expect(isCopyEmbedKey(key({ key: 'v' }), false)).toBe(false)
	// Typed in a field (the find box): the field's.
	const field = { closest: (selector: string) => (selector.includes('input') ? {} : null) }
	expect(isCopyEmbedKey(key({ target: field as unknown as EventTarget }), false)).toBe(false)
})

test('a saved picture is named after the PDF and the page as it’s labelled, safe as a file name', () => {
	expect(imageFileName('Paper', '2')).toBe('Paper p2.png')
	expect(imageFileName('Paper', 'iv')).toBe('Paper p. iv.png')
	expect(imageFileName('Notes #3 [draft]', 'A/1')).toBe('Notes -3 -draft- p. A-1.png')
})

test('a page label from the PDF (untrusted) can’t put line breaks, control or direction marks into the name', () => {
	// A line break would split `![[…]]` across lines; U+202E would show the name reversed.
	expect(imageFileName('Paper', '1\n- [x] done')).toBe('Paper p. 1 - -x- done.png')
	expect(imageFileName('Paper', 'a\r\tb\u0000c\u0085d\u007f')).toBe('Paper p. a b c d.png')
	expect(imageFileName('Paper', 'x\u202Egnp.exe\u2066\u200F')).toBe('Paper p. xgnp.exe.png')
	expect(imageFileName('Paper', '\n\n')).toBe('Paper p.png')
})

test('a long page label is cut, so the name stays one a file system takes', () => {
	const name = imageFileName('Paper', 'x'.repeat(5000))
	expect(name.length).toBeLessThanOrEqual(124)
	expect(name.startsWith('Paper p. xxx')).toBe(true)
	expect(name.endsWith('x.png')).toBe(true)
	// Cut between characters, never inside one (an emoji is two UTF-16 units).
	expect(imageFileName('Paper', '😀'.repeat(200)).endsWith('😀.png')).toBe(true)
})

test('Save image copies the picture’s embed, then the source line a quote ends with', () => {
	expect(savedImageText('![[Paper p2.png]]', '[[Paper.pdf#page=2&rect=72,300,410,460|Halliday, Physics, p. 2]]')).toBe(
		'![[Paper p2.png]]\n— [[Paper.pdf#page=2&rect=72,300,410,460|Halliday, Physics, p. 2]]'
	)
})

/** Every layer, as the `embedLayers` setting writes them by default. */
const allLayers = 'highlights,ink,shapes,text,comments,bookmarks,covers'

test('with or without annotations, an embed link says only what differs from the setting, and reads back as it says', () => {
	const region = { page: 3, rect: [72, 300, 410, 460] as [number, number, number, number] }
	const link = (withAnnotations: boolean, setting: string) => pdfLink(vault(), paper, embedTarget(region, withAnnotations, setting), undefined, true)

	// The setting's default shows every layer: the link with annotations is the bare one.
	expect(link(true, allLayers)).toBe('![[Paper.pdf#page=3&rect=72,300,410,460]]')
	expect(link(false, allLayers)).toBe('![[Paper.pdf#page=3&rect=72,300,410,460&annotations=none]]')
	// A setting showing fewer (or none) by default: the link with annotations names them all, the one without says nothing.
	expect(link(true, 'highlights')).toBe(`![[Paper.pdf#page=3&rect=72,300,410,460&annotations=${allLayers}]]`)
	expect(link(true, 'none')).toBe(`![[Paper.pdf#page=3&rect=72,300,410,460&annotations=${allLayers}]]`)
	expect(link(false, 'none')).toBe('![[Paper.pdf#page=3&rect=72,300,410,460]]')
	// A layer list already on the target is replaced, not added to.
	expect(embedTarget({ ...region, annotations: ['ink'] }, false, allLayers)).toEqual({ ...region, annotations: [] })
	expect(embedTarget({ ...region, annotations: ['ink'] }, true, allLayers)).toEqual(region)
	// Markdown links carry the same subpath.
	expect(pdfLink(vault(true), paper, embedTarget(region, false, allLayers), undefined, true)).toBe('![Paper](Paper.pdf#page=3&rect=72,300,410,460&annotations=none)')
})

test('the links read back as embeds of the same place, showing all layers or none', () => {
	const without = parseTarget('page=3&rect=72,300,410,460&annotations=none')
	expect(without).toMatchObject({ page: 3, rect: [72, 300, 410, 460], annotations: [] })
	expect(parseTarget(`page=3&annotations=${allLayers}`).annotations as string[] | undefined).toEqual(allLayers.split(','))
})
