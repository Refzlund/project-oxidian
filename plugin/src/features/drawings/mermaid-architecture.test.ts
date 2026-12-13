import { describe, expect, test } from 'bun:test'
import { architectureToElements } from './mermaid-architecture'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { type BoxElement, isBox, isPath, type PathElement } from './model'

/** A stand-in for the editor's text measuring: half the font size a character, 1.25 a line. */
const measure: MeasureLabel = (text, size) => {
	const lines = text.split('\n')
	return { w: Math.max(...lines.map((line) => line.length)) * size * 0.5, h: lines.length * size * 1.25 }
}

/** A repeatable random source (mulberry32), so ids are the same every run. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const convert = (source: string, at = { x: 0, y: 0 }) => architectureToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: BoxElement, b: BoxElement) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: BoxElement, inner: BoxElement) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

/** The shape whose label is `text`. */
function shape(result: MermaidResult, text: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text === text)
	if (found.length !== 1) throw new Error(`expected one shape labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The line joining shapes `a` and `b`, either way round. */
function lineBetween(result: MermaidResult, a: BoxElement, b: BoxElement): PathElement {
	const found = linesOf(result).filter((line) => (line.start?.id === a.id && line.end?.id === b.id) || (line.start?.id === b.id && line.end?.id === a.id))
	if (found.length !== 1) throw new Error(`expected one line between ${a.text} and ${b.text}, found ${found.length}`)
	return found[0]
}

/** No two shapes overlap. */
function expectNoOverlaps(result: MermaidResult): void {
	const shapes = shapesOf(result)
	for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) expect(overlaps(shapes[i], shapes[j])).toBe(false)
}

/** The first example on Mermaid's architecture page. */
const apiExample = `architecture-beta
    group api(cloud)[API]

    service db(database)[Database] in api
    service disk1(disk)[Storage] in api
    service disk2(disk)[Storage] in api
    service server(server)[Server] in api

    db:L -- R:server
    disk1:T -- B:server
    disk2:T -- B:db`

describe('architecture diagrams', () => {
	test('services become rounded boxes in their group’s frame, edges lines attached to them', () => {
		const result = convert(apiExample)
		expect(framesOf(result).map((el) => el.name)).toEqual(['API'])
		const shapes = shapesOf(result)
		expect(shapes.map((el) => el.text).sort()).toEqual(['Database', 'Server', 'Storage', 'Storage'])
		expect(shapes.every((el) => el.type === 'rectangle' && el.radius === 12)).toBe(true)
		for (const el of shapes) expect(encloses(framesOf(result)[0], el)).toBe(true)

		const lines = linesOf(result)
		expect(lines).toHaveLength(3)
		// Edges without `<` / `>` are plain lines.
		expect(lines.every((line) => line.type === 'line')).toBe(true)
		lineBetween(result, shape(result, 'Database'), shape(result, 'Server'))
		expectNoOverlaps(result)
	})

	test('the sides steer the layout: db:L -- R:server puts the server left of the database, T -- B puts the storage below', () => {
		const result = convert(apiExample)
		const db = shape(result, 'Database')
		const server = shape(result, 'Server')
		expect(server.x + server.w).toBeLessThan(db.x)
		// Side by side in one row.
		expect(server.y).toBe(db.y)
		const storageBelow = shapesOf(result).filter((el) => el.text === 'Storage')
		for (const disk of storageBelow) expect(disk.y).toBeGreaterThan(server.y + server.h)
	})

	test('frames come first, then shapes, then lines', () => {
		const result = convert(apiExample)
		const kinds = result.elements.map((el) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1))
		expect(kinds).toEqual([...kinds].sort())
	})

	test('arrowheads follow < and >; a labelled edge keeps its label', () => {
		const result = convert(`architecture-beta
    service subnet(server)[Subnet]
    service gateway(internet)[Gateway]
    service log(disk)[Log]
    subnet:R --> L:gateway
    gateway:B <-[writes]-> T:log`)
		const subnet = shape(result, 'Subnet')
		const gateway = shape(result, 'Gateway')
		const log = shape(result, 'Log')
		const into = lineBetween(result, subnet, gateway)
		expect(into.type).toBe('arrow')
		expect(into.start?.id === subnet.id ? into.endHead : into.startHead).toBe('arrow')
		expect(into.start?.id === subnet.id ? into.startHead : into.endHead).toBeUndefined()
		const both = lineBetween(result, gateway, log)
		expect(both.text).toBe('writes')
		expect([both.startHead, both.endHead]).toEqual(['arrow', 'arrow'])
	})

	test('most sides L or R makes the diagram flow left to right', () => {
		const result = convert(`architecture-beta
    service a(server)[A]
    service b(server)[B]
    service c(server)[C]
    a:R --> L:b
    b:R --> L:c`)
		const [a, b, c] = ['A', 'B', 'C'].map((text) => shape(result, text))
		expect(a.x + a.w).toBeLessThan(b.x)
		expect(b.x + b.w).toBeLessThan(c.x)
		expect(a.y).toBe(b.y)
	})

	test('junctions are small circles that edges attach to (the docs’ junction example)', () => {
		const result = convert(`architecture-beta
    service left_disk(disk)[Disk]
    service top_disk(disk)[Disk]
    service bottom_disk(disk)[Disk]
    service top_gateway(internet)[Gateway]
    service bottom_gateway(internet)[Gateway]
    junction junctionCenter
    junction junctionRight

    left_disk:R -- L:junctionCenter
    top_disk:B -- T:junctionCenter
    bottom_disk:T -- B:junctionCenter
    junctionCenter:R -- L:junctionRight
    top_gateway:B -- T:junctionRight
    bottom_gateway:T -- B:junctionRight`)
		const junctions = shapesOf(result).filter((el) => el.type === 'ellipse')
		expect(junctions).toHaveLength(2)
		for (const junction of junctions) {
			expect([junction.w, junction.h]).toEqual([16, 16])
			expect(junction.text).toBeUndefined()
			const attached = linesOf(result).filter((line) => line.start?.id === junction.id || line.end?.id === junction.id)
			expect(attached).toHaveLength(junction === junctions[0] ? 4 : 3)
		}
		expect(linesOf(result)).toHaveLength(6)
		expectNoOverlaps(result)
	})

	test('nested groups become nested frames, outer first', () => {
		const result = convert(`architecture-beta
    group public_api(cloud)[Public API]
    group private_api(cloud)[Private API] in public_api
    service database1(database)[My Database] in private_api
    service web(internet)[Web] in public_api
    web:B --> T:database1`)
		const [outer, inner] = framesOf(result)
		expect([outer.name, inner.name]).toEqual(['Public API', 'Private API'])
		expect(encloses(outer, inner)).toBe(true)
		expect(encloses(inner, shape(result, 'My Database'))).toBe(true)
		expect(encloses(outer, shape(result, 'Web'))).toBe(true)
		expect(encloses(inner, shape(result, 'Web'))).toBe(false)
	})

	test('icons are left out with a warning; a service without a label shows its id', () => {
		const result = convert(`architecture-beta
    group api(logos:aws-lambda)[API]
    service db(logos:aws-aurora) in api
    service server(logos:aws-ec2)[Server] in api
    db:L -- R:server`)
		expect(shapesOf(result).map((el) => el.text).sort()).toEqual(['Server', 'db'])
		expect(result.warnings).toContain('Icons were left out: each service shows its label (or its id, when it has none).')
	})

	test('{group} ends, align hints and lines it can’t read are reported; an edge to a group is left out', () => {
		const result = convert(`architecture-beta
    group one(cloud)[One]
    group two(cloud)[Two]
    service server[Server] in one
    service subnet[Subnet] in two
    server{group}:B --> T:subnet{group}
    server:R --> L:two
    align row server subnet
    this is not a statement`)
		lineBetween(result, shape(result, 'Server'), shape(result, 'Subnet'))
		expect(linesOf(result)).toHaveLength(1)
		expect(result.warnings).toEqual([
			'Edges to a group’s border ({group}) were attached to the service named beside it, since frames don’t hold arrows.',
			'Alignment hints (align row, align column) were left out: the layout places the shapes itself.',
			'A line that couldn’t be read was skipped: "this is not a statement".',
			'Icons were left out: each service shows its label (or its id, when it has none).',
			'An edge to “two” (a group, which can’t hold an edge) was left out.',
			'The sides edges name (L, R, T, B) steer the layout, but each line meets its shapes where the editor routes it.'
		])
	})

	test('labels are shown as written; quoted labels may hold brackets; titles and comments are skipped', () => {
		const result = convert(`architecture-beta
    title My system
    %% a comment
    service a(server)["List[int] *raw*"]
    service b(server)[Plain one]`)
		expect(shapesOf(result).map((el) => el.text).sort()).toEqual(['List\\[int\\] \\*raw\\*', 'Plain one'])
		expect(result.warnings).toEqual(['Icons were left out: each service shows its label (or its id, when it has none).'])
	})

	test('code with nothing to draw, or that isn’t an architecture diagram, is refused', () => {
		expect(() => convert('architecture-beta\n  group api(cloud)[API]')).toThrow('This architecture diagram has no services to draw.')
		expect(() => convert('architecture-beta')).toThrow(MermaidError)
		expect(() => convert('flowchart TD\n  a --> b')).toThrow(MermaidError)
	})
})
