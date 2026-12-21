import { describe, expect, test } from 'bun:test'
import { PDFDocument, rgb, StandardFonts, type PDFPage } from '@cantoo/pdf-lib'
import { testRenderer } from '../write/pdfjs-in-tests'
import { letterRows, letterScale, showsWriting, type Pixels } from './letters'

/** A page drawn by PDF.js as the view draws it to look for writing. */
async function drawn(draw: (page: PDFPage, doc: PDFDocument) => void | Promise<void>): Promise<Pixels> {
	const doc = await PDFDocument.create()
	const page = doc.addPage([400, 500])
	await draw(page, doc)
	const { renderPage, close } = testRenderer()
	const picture = await renderPage(await doc.save(), 1, 72 * letterScale)
	await close()
	return picture
}

/** A picture filled pixel by pixel. */
function painted(width: number, height: number, grey: (x: number, y: number) => number): Pixels {
	const data = new Uint8ClampedArray(width * height * 4).fill(255)
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.fill(grey(x, y), (y * width + x) * 4, (y * width + x) * 4 + 3)
	return { width, height, data }
}

/** Numbers that look random and are the same every run. */
function noise(seed: number) {
	let state = seed
	return () => (state = (state * 48271) % 2147483647) / 2147483647
}

const writing = (picture: Pixels) => showsWriting(letterRows(picture, letterScale))

describe('a page that shows writing', () => {
	test('one short line of ordinary type is enough, and its row is where the line is', async () => {
		const picture = await drawn(async (page, doc) => page.drawText('Date and signature', { x: 60, y: 300, size: 10, font: await doc.embedFont(StandardFonts.Helvetica) }))
		const rows = letterRows(picture, letterScale)
		expect(showsWriting(rows)).toBe(true)
		const row = rows.reduce((a, b) => (b.letters > a.letters ? b : a))
		expect(row.x0 / letterScale).toBeCloseTo(60, -1)
		expect(row.y1 / letterScale).toBeGreaterThan(195)
		expect(row.y1 / letterScale).toBeLessThan(206)
	})

	test('small print, a title, light grey letters, and white letters on dark paper', async () => {
		const line = (size: number, grey: number, paper = 1) =>
			drawn(async (page, doc) => {
				page.drawRectangle({ x: 0, y: 0, width: 400, height: 500, color: rgb(paper, paper, paper) })
				page.drawText('Read all of this first', { x: 30, y: 250, size, font: await doc.embedFont(StandardFonts.TimesRoman), color: rgb(grey, grey, grey) })
			})
		for (const picture of [await line(7, 0), await line(30, 0), await line(11, 0.6), await line(11, 1, 0.1)]) expect(writing(picture)).toBe(true)
	})
})

describe('a page that shows none', () => {
	test('blank, ruled lines and boxes, a filled block', async () => {
		expect(writing(await drawn(() => {}))).toBe(false)
		const form = await drawn((page) => {
			for (let y = 60; y < 460; y += 24) page.drawLine({ start: { x: 40, y }, end: { x: 360, y }, thickness: 0.7 })
			for (let x = 40; x <= 360; x += 80) page.drawLine({ start: { x, y: 60 }, end: { x, y: 444 }, thickness: 0.7 })
			page.drawRectangle({ x: 100, y: 200, width: 120, height: 90, color: rgb(0.2, 0.3, 0.8) })
		})
		expect(writing(form)).toBe(false)
	})

	test('a photo filling the page, smooth or grained, and one in the middle of a blank page', () => {
		const random = noise(7)
		const grain = (at: number) => at + (random() - 0.5) * 120
		expect(writing(painted(600, 750, (x, y) => 40 + (x + y) / 8))).toBe(false)
		expect(writing(painted(600, 750, (x, y) => grain(40 + (x + y) / 8)))).toBe(false)
		// (A coarse texture, of a letter's size, stands in no rows.)
		const cells = Array.from({ length: 60 * 75 }, () => random() * 255)
		const inside = (x: number, y: number) => x > 150 && x < 450 && y > 200 && y < 500
		expect(writing(painted(600, 750, (x, y) => (inside(x, y) ? grain(120) : 255)))).toBe(false)
		expect(writing(painted(600, 750, (x, y) => (inside(x, y) ? cells[((y / 10) | 0) * 60 + ((x / 10) | 0)] : 255)))).toBe(false)
	})
})
