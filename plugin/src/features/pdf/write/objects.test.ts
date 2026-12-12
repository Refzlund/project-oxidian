import { expect, test } from 'bun:test'
import { PDFDict, PDFDocument, PDFName } from '@cantoo/pdf-lib'
import type { UserRect } from '../core/types'
import { appendContent, rgbImage } from '../testing/corpus'
import { walkPage } from './content'
import { drawAppearanceIntoPage, pruneResources } from './objects'

test('an appearance drawn into a page whose content leaves a transform set lands inside its box', async () => {
	// Review, 2026-12-12: appended after content ending in `2 0 0 2 0 0 cm` (no q/Q), it drew at twice the size.
	const doc = await PDFDocument.create({ updateMetadata: false })
	const { context } = doc
	const page = doc.addPage([612, 792])
	appendContent(page, '2 0 0 2 0 0 cm')
	const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }))
	const appearance = context.register(context.flateStream('BT /F1 10 Tf 2 5 Td (Inside) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20], Resources: { Font: { F1: font } } }))
	const widget = context.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [100, 100, 200, 120], AP: { N: appearance } }) as PDFDict
	expect(drawAppearanceIntoPage(page, widget, 'W0')).toBe(true)
	const boxes: UserRect[] = []
	walkPage(page, (event) => {
		if (event.kind === 'glyph') boxes.push(event.box)
	})
	expect(boxes).toHaveLength(6)
	for (const [l, b, r, t] of boxes) expect([l >= 100, b >= 100, r <= 200, t <= 120]).toEqual([true, true, true, true])
})

test('a form without resources, drawn by the page and by another form, keeps its names in both', async () => {
	// Review, 2026-12-13: it was read once, for the page, so the other form lost the picture it draws.
	const doc = await PDFDocument.create({ updateMetadata: false })
	const { context } = doc
	const page = doc.addPage([612, 792])
	const image = rgbImage(doc, 2, 2, () => [255, 0, 0])
	const bare = context.register(context.flateStream('q 10 0 0 10 0 0 cm /Im0 Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] }))
	const holder = context.register(context.flateStream('/Fm0 Do', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10], Resources: { XObject: { Fm0: bare, Im0: image } } }))
	page.node.set(PDFName.of('Resources'), context.obj({ XObject: { Fm0: bare, Fm1: holder, Im0: image } }))
	appendContent(page, 'q 1 0 0 1 100 100 cm /Fm0 Do Q q 1 0 0 1 200 100 cm /Fm1 Do Q')
	expect(pruneResources(doc, page)).toEqual([])
	const drawn: string[] = []
	walkPage(page, (event) => {
		if (event.kind === 'image' || event.kind === 'problem') drawn.push(event.kind)
	})
	expect(drawn).toEqual(['image', 'image'])
})
