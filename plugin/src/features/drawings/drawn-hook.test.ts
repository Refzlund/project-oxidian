import { expect, test } from 'bun:test'
import { join } from 'node:path'

/*
	`DrawingHost.drawn` is asked for strokes drawn with the pen only (a PDF snaps a highlighter stroke to a line
	of text there), never for pastes, duplicates or inserts, which go through `created` alone and keep the shape
	they were copied with. Nothing mounts the editor in tests, so this reads its source: it sees that the pen's
	lift is the one place asking `drawn`, not that the stroke it returns is kept.
*/

test("only the pen's lift asks the host to reshape a stroke drawn", async () => {
	const source = await Bun.file(join(import.meta.dir, 'Drawing.svelte')).text()
	const asks = [...source.matchAll(/host\.drawn\b/g)]
	// (`host.drawn ? host.drawn(stroke) : stroke`: one call site, named twice.)
	expect(asks).toHaveLength(2)
	const line = source.slice(source.lastIndexOf('\n', asks[0].index) + 1, source.indexOf('\n', asks[0].index))
	expect(line.trim()).toBe('commit([...elements, hostCreated(host.drawn ? host.drawn(stroke) : stroke)])')
	// The pastes and duplicates go through `created` alone (with the comment pins they carry, when they carry any).
	expect(source).toMatch(/\(copied\?\.elements \?\? copies\(source, 20, 20\)\)\.map\(hostCreated\)/)
	expect(source).toMatch(/const source = selectionWithIdeas\(\)/)
	expect(source).toMatch(/\(copied\?\.elements \?\? copies\(pasted, dx, dy\)\)\.map\(hostCreated\)/)
})
