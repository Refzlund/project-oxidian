import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cornersOf, fairLine, inkPoint, type InkPoint } from '@oxidian/drawing/ink'
import { strokeFrom } from '../../drawings/pen'
import { emptyCompanion, readCompanionNote, writeCompanionNote } from './companion'
import { layoutCompanion, partOfPage, splitAbove } from './companion-parts'
import type { InkAnnotation } from './types'

/*
	──────────────────────────────
	   How big an inked textbook is
	──────────────────────────────
	The measurement the design names (Docs/PDFs (design).md → Where annotations live → Size): 300 pages × 50
	strokes, each written as the drawing editor writes a stroke (its smoothing and simplification at zoom 1),
	against the sync design's segment sizes, the time to read the note and the time to save it.

	→ NOTE: the strokes are generated (a seeded hand: loops along a line, sampled as a pointer reports them,
	  with jitter and pressure), so the run is the same every time. The times are this machine's; `MEASURED`
	  prints them for the record.
*/

/** The sync design's segment sizes (Docs/Sync (design).md → Large notes are split into segments). */
const segment = { target: 256 * 1024, split: 512 * 1024, hardCap: 1024 * 1024 }

/** A deterministic random source. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0
		return state / 2 ** 32
	}
}

/**
 * The pointer samples of one handwritten stroke: loops along a line about `length` points long, a sample
 * every ~1.5 pt (a pen at ~100 pt/s reported at 60–120 Hz), with a little wobble and pressure.
 */
function handwriting(random: () => number, x0: number, y0: number, length: number): number[][] {
	const samples: number[][] = []
	const loops = Math.max(1, Math.round(length / 12))
	const height = 6 + random() * 4
	const steps = Math.round(length / 1.5)
	for (let i = 0; i <= steps; i++) {
		const t = i / steps
		const phase = t * loops * Math.PI * 2
		const x = x0 + t * length + Math.sin(phase) * 3 + (random() - 0.5) * 0.6
		const y = y0 - (1 - Math.cos(phase)) * (height / 2) + (random() - 0.5) * 0.6
		samples.push([x, y, 0.35 + 0.3 * Math.sin(t * Math.PI) + (random() - 0.5) * 0.1])
	}
	return samples
}

/** A stroke as the drawing editor stores it at zoom 1 (`Drawing.svelte` `inkedLive`, then `strokeFrom`). */
function storedStroke(samples: number[][], size: number): ReturnType<typeof strokeFrom> {
	const corners = cornersOf(samples, 6)
	const marked: InkPoint[] = samples.map((p, i) => inkPoint(p[0], p[1], Math.min(1, Math.max(0.05, p[2])), corners[i] ? 1 : 0))
	const points = fairLine(marked, Math.max(2.5, size * 0.25), 6)
	return strokeFrom(points, { size, stroke: 'default', pressure: true, tolerance: 0.05 })
}

/** Every page of a 300-page letter-size textbook inked with 50 strokes: words along its lines. */
function inkedTextbook(pages = 300, perPage = 50): InkAnnotation[] {
	const random = seeded(42)
	const ink: InkAnnotation[] = []
	for (let page = 1; page <= pages; page++) {
		for (let i = 0; i < perPage; i++) {
			const line = Math.floor(i / 5)
			const stroke = storedStroke(handwriting(random, 60 + (i % 5) * 100, 740 - line * 60, 30 + random() * 70), 2)
			ink.push({ ...stroke, id: `${page}-${i}`, page, map: 0 } as InkAnnotation)
		}
	}
	return ink
}

/** The median of a few runs of `work`, in milliseconds. */
async function timed(work: () => unknown, runs = 5): Promise<number> {
	const times: number[] = []
	for (let i = 0; i < runs; i++) {
		const start = performance.now()
		await work()
		times.push(performance.now() - start)
	}
	return times.sort((a, b) => a - b)[Math.floor(runs / 2)]
}

describe('an inked textbook’s companion note (300 pages × 50 strokes)', () => {
	test('MEASURED: its size against sync segments, and its read and save times', async () => {
		const ink = inkedTextbook()
		const points = ink.reduce((sum, stroke) => sum + ((stroke as { points?: unknown[] }).points?.length ?? 0), 0)
		const companion = { ...emptyCompanion(), annotations: ink }
		const text = writeCompanionNote(null, companion, 'Paper.pdf')
		const bytes = new TextEncoder().encode(text).length

		const folder = mkdtempSync(join(tmpdir(), 'oxidian-companion-size-'))
		try {
			const path = join(folder, 'Paper.pdf.annotations.md')
			await Bun.write(path, text)
			const read = await timed(async () => readCompanionNote(await Bun.file(path).text()))
			// A save after one more stroke: as one note, the store writes the whole note again.
			const one = storedStroke(handwriting(seeded(7), 80, 400, 60), 2)
			const next = { ...companion, annotations: [...ink, { ...one, id: 'new', page: 12, map: 0 } as InkAnnotation] }
			const save = await timed(async () => Bun.write(path, writeCompanionNote(text, next, 'Paper.pdf')))
			const parse = await timed(() => readCompanionNote(text))
			const serialise = await timed(() => writeCompanionNote(text, next, 'Paper.pdf'))
			const written = writeCompanionNote(text, next, 'Paper.pdf')
			const disk = await timed(() => Bun.write(path, written))
			console.log(
				`MEASURED companion size: ${ink.length} strokes, ${(points / ink.length).toFixed(1)} points each; ` +
					`${(bytes / 1024 / 1024).toFixed(2)} MB = ${Math.ceil(bytes / segment.target)} sync segments of 256 KB ` +
					`(${(bytes / segment.hardCap).toFixed(1)}× one segment's 1 MB cap); read + parse ${read.toFixed(0)} ms (parse ${parse.toFixed(0)}); ` +
					`save after one stroke ${save.toFixed(0)} ms (writing the text ${serialise.toFixed(0)}, the disk ${disk.toFixed(0)})`
			)
			// The parse found every stroke again.
			expect(readCompanionNote(text).companion.annotations).toHaveLength(ink.length)

			// In parts by 50 pages, as the store writes it past `splitAbove`: a save writes the one part it changed.
			expect(bytes).toBeGreaterThan(splitAbove)
			const parts = [...layoutCompanion(companion, true)].map(([key, note]) => ({ key, text: writeCompanionNote(null, note, 'Paper.pdf') }))
			const largest = Math.max(...parts.map((part) => new TextEncoder().encode(part.text).length))
			const changed = layoutCompanion(next, true).get(partOfPage(12))!
			await Bun.write(path, parts[0].text)
			const partSave = await timed(async () => Bun.write(path, writeCompanionNote(parts[0].text, changed, 'Paper.pdf')))
			const partRead = await timed(async () => {
				for (const part of parts) readCompanionNote(part.text)
			})
			console.log(
				`MEASURED in parts: ${parts.length} notes, the largest ${(largest / 1024 / 1024).toFixed(2)} MB; ` +
					`save after one stroke ${partSave.toFixed(0)} ms; parsing all of them ${partRead.toFixed(0)} ms`
			)
			// A save writes a sixth of the whole at most: a part, never the book.
			expect(largest).toBeLessThan(bytes / 5)
		} finally {
			rmSync(folder, { recursive: true, force: true })
		}
	}, 120_000)
})
