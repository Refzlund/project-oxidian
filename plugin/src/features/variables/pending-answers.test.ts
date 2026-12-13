import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { MarkdownView, type App, type MarkdownPostProcessorContext, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { mathJobsFixture } from '../math/jobs-fixture'
import { doc } from '../../testing/obsidian-dom'
import { variablesReadingView } from './reading-view'
import type { RefreshTimers } from './refresh'
import { VariablesService } from './service'
import { registerFrontmatterSync } from './sync'
import { registerNoteChanges } from './index'

/*
	Answers that arrive later, end to end: a note's calculation runs a maths job (`MATHJS.EVALUATE`)
	through the real host and job cache (`math/jobs-fixture.ts`), its worker answered by hand. The job
	settling refreshes the notes waiting for it (`refresh.ts`, wired as `variables/index.ts` wires it),
	Reading view draws them again, and saving to `variables` waits for the answer.
*/

/** Timers for the refresh's 50 ms, fired by hand. */
function handTimers() {
	const waiting = new Map<number, () => void>()
	let next = 1
	const timers: RefreshTimers = {
		setTimer(callback) {
			waiting.set(next, callback)
			return next++
		},
		clearTimer: (handle) => void waiting.delete(handle as number)
	}
	/** Runs the refresh waiting, as if its 50 ms passed. */
	const flush = () => {
		for (const [handle, callback] of [...waiting]) {
			waiting.delete(handle)
			callback()
		}
	}
	return { timers, flush }
}

/** A note of the stand-in vault. */
interface Note {
	text: string
	frontmatter: Record<string, unknown>
}

let engine: ReturnType<typeof mathJobsFixture>
let clock: ReturnType<typeof handTimers>

beforeEach(() => {
	engine = mathJobsFixture()
	clock = handTimers()
})
afterEach(() => engine.dispose())

/**
 * A vault of `notes`, each open in a Markdown pane, with the Variables service, Reading view and the
 * `variables` sync wired to the engine. `log` records what the panes and the workspace were told.
 */
/**
 * @param onWrite - called after each write to a note's frontmatter: another device hearing it (`twoDevices`)
 */
function setup(notes: Record<string, Note>, onWrite?: (path: string) => void) {
	const log: string[] = []
	const files = new Map(Object.keys(notes).map((path) => [path, { path, extension: path.slice(path.lastIndexOf('.') + 1), basename: path.replace(/\.\w+$/, '') } as unknown as TFile]))
	const panes = Object.keys(notes).map((path) => ({
		view: Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
			file: { path },
			editor: { cm: { dispatch: () => void log.push(`redraw ${path}`) } },
			getMode: () => 'source'
		})
	}))
	type Changed = (file: TFile, data: string, cache: { frontmatter: Record<string, unknown> }) => void
	const changed: Changed[] = []
	const writes: string[] = []
	/** Each note read as saved: what saving to `variables` reads. */
	const reads: string[] = []
	/** A note's file as Obsidian holds it: its properties as YAML, then its text. */
	const fileText = (path: string) => {
		const properties = Object.entries(notes[path].frontmatter).map(([name, value]) => `${name}: ${JSON.stringify(value)}`)
		return properties.length ? `---\n${properties.join('\n')}\n---\n${notes[path].text}` : notes[path].text
	}
	/** Obsidian's metadata `changed` for a note: every listener, with its text and properties now. */
	const fireChanged = (path: string) => {
		for (const callback of [...changed]) callback(files.get(path)!, fileText(path), { frontmatter: notes[path].frontmatter })
	}
	const app = {
		vault: {
			getFileByPath: (path: string) => files.get(path) ?? null,
			cachedRead: async (file: TFile) => {
				reads.push(file.path)
				return fileText(file.path)
			}
		},
		metadataCache: {
			getFirstLinkpathDest: () => null,
			getFileCache: (file: TFile) => ({ frontmatter: notes[file.path]?.frontmatter }),
			on: (_name: string, callback: Changed) => void changed.push(callback)
		},
		fileManager: {
			// As Obsidian does: the write changes the file, so its metadata `changed` follows (after the write
			// returns). Capped, so a test of saving that never ends fails rather than hangs.
			processFrontMatter: async (file: TFile, change: (frontmatter: Record<string, unknown>) => void) => {
				change(notes[file.path].frontmatter)
				writes.push(file.path)
				if (writes.length >= 20) return
				setTimeout(() => fireChanged(file.path), 0)
				onWrite?.(file.path)
			}
		},
		workspace: {
			getLeavesOfType: () => panes,
			trigger: (name: string) => void log.push(name)
		}
	} as unknown as App
	const service = new VariablesService(app, clock.timers)
	// As `registerVariables` does: an answer that changed refreshes the notes waiting for one.
	engine.jobs.onChange((keys) => service.refresh.pending(keys))

	const on = { enabled: true, readingView: true, livePreview: true, saveToFrontmatter: true }
	const plugin = { app, settings: { data: { variables: on, math: on } }, registerEvent: () => {}, register: () => {} } as unknown as OxidianPlugin
	const postProcess = variablesReadingView(plugin, service)
	// As `registerVariables` does: any note's metadata changing drops evaluations (and may draw RAND afresh).
	registerNoteChanges(plugin, service, () => {})

	/** The note (one line) as Reading view shows it. */
	const render = (path: string) => {
		const el = doc.createElement('div')
		el.innerHTML = `<p>${notes[path].text}</p>`
		const ctx = { sourcePath: path, getSectionInfo: () => ({ text: notes[path].text, lineStart: 0, lineEnd: 0 }) }
		void postProcess(el, ctx as unknown as MarkdownPostProcessorContext)
		return el
	}

	/** Sets up saving to `variables`; `saved(path)` stands for Obsidian saving the note (the 3 s quiet period passes at once here). */
	const startSync = () => {
		const saveNow = registerFrontmatterSync(plugin, service)
		const saved = async (path: string) => {
			fireChanged(path)
			await settled()
		}
		/** **Save variables again** on one note: saved now, with no change first. */
		const savedAgain = async (path: string) => {
			await saveNow(files.get(path)!)
			await settled()
		}
		return Object.assign(saved, { again: savedAgain })
	}
	return { app, plugin, service, render, read: (path: string) => render(path).innerHTML, log, writes, reads, startSync, fireChanged }
}

/** Lets a settled job's answer, and the saving that follows a refresh (and the change its write causes), finish. */
const settled = async () => {
	for (let i = 0; i < 5; i++) await Bun.sleep(0)
}

const working = '<span class="oxidian-answer oxidian-answer--pending" aria-label="Working on the answer…"> working…</span>'

describe('a calculation whose answer arrives later', () => {
	test('shows nothing at first, "working…" after 150 ms, then its answer', async () => {
		const { read, service } = setup({ 'Here.md': { text: 'Total: MATHJS.EVALUATE("2+2") =', frontmatter: {} } })
		expect(read('Here.md')).toBe('<p>Total: MATHJS.EVALUATE("2+2") =</p>')
		expect(service.pendingPaths).toEqual(new Set(['Here.md']))

		engine.advance(150)
		clock.flush()
		expect(read('Here.md')).toBe(`<p>Total: MATHJS.EVALUATE("2+2") =${working}</p>`)

		await engine.answer('4')
		clock.flush()
		expect(read('Here.md')).toBe('<p>Total: MATHJS.EVALUATE("2+2") =<span class="oxidian-answer"> 4</span></p>')
		expect(engine.sent()).toEqual(['mathjs.evaluate("2+2")'])
		expect(service.pendingPaths).toEqual(new Set())
	})

	test('a quick answer never shows "working…"', async () => {
		const { read } = setup({ 'Here.md': { text: 'MATHJS.EVALUATE("1+1") =', frontmatter: {} } })
		read('Here.md')
		await engine.answer('2')
		engine.advance(500)
		clock.flush()
		expect(read('Here.md')).toBe('<p>MATHJS.EVALUATE("1+1") =<span class="oxidian-answer"> 2</span></p>')
	})

	test('a `=` formula waiting shows " = working…" where its answer goes, and is not marked as an error', async () => {
		const { read } = setup({ 'Here.md': { text: 'Sum: =MATHJS.EVALUATE("2+2")', frontmatter: {} } })
		expect(read('Here.md')).toBe('<p>Sum: =MATHJS.EVALUATE("2+2")</p>')
		engine.advance(150)
		clock.flush()
		expect(read('Here.md')).toBe(
			'<p>Sum: =MATHJS.EVALUATE("2+2")<span class="oxidian-answer oxidian-answer--pending" aria-label="Working on the answer…"> = working…</span></p>'
		)
		await engine.answer('4')
		clock.flush()
		expect(read('Here.md')).toBe('<p>Sum: =MATHJS.EVALUATE("2+2")<span class="oxidian-answer"> = 4</span></p>')
	})

	test('past the time limit it gave up, until Try again: "working…" at once, with double the time', async () => {
		const { read, render } = setup({ 'Here.md': { text: 'MATHJS.EVALUATE("slow") =', frontmatter: {} } })
		read('Here.md')
		engine.start()
		engine.advance(10_000)
		await settled()
		clock.flush()
		const shown = render('Here.md')
		expect(shown.innerHTML).toBe(
			'<p>MATHJS.EVALUATE("slow") =<span class="oxidian-answer oxidian-answer--pending" aria-label="Gave up after 10 s."> gave up <button class="oxidian-try-again" type="button">Try again</button></span></p>'
		)
		// Drawn again with nothing changed, it stays given up: no new job.
		read('Here.md')
		expect(engine.sent()).toHaveLength(1)

		shown.querySelector('button')!.click()
		engine.start()
		expect(engine.sent()).toHaveLength(2)
		clock.flush()
		expect(read('Here.md')).toContain(working)

		// Twice the time: still working past the first limit.
		engine.advance(15_000)
		await settled()
		clock.flush()
		expect(read('Here.md')).toContain(working)
		await engine.answer('done')
		clock.flush()
		expect(read('Here.md')).toBe('<p>MATHJS.EVALUATE("slow") =<span class="oxidian-answer"> done</span></p>')
	})

	test('an equation that needs an answer still being worked out waits for it, with one job, not "No solution"', () => {
		const { service } = setup({ 'Here.md': { text: '', frontmatter: {} } })
		const evaluation = service.evaluate(service.scan('**$x * MATHJS.EVALUATE("2") = 10**', 'Here.md'), 'Here.md')
		expect(evaluation.assignments).toMatchObject([{ name: 'x', result: { job: { state: 'working' } } }])
		engine.start()
		expect(engine.sent()).toEqual(['mathjs.evaluate("2")'])
	})
})

describe('refreshing when an answer arrives', () => {
	test('only the panes of notes waiting for an answer are redrawn; other views still hear', async () => {
		const { read, log } = setup({
			'Waiting.md': { text: 'MATHJS.EVALUATE("2+2") =', frontmatter: {} },
			'Plain.md': { text: '1 + 1 =', frontmatter: {} }
		})
		read('Waiting.md')
		read('Plain.md')
		await engine.answer('4')
		expect(log).toEqual([])
		clock.flush()
		expect(log).toEqual(['oxidian:values-arrived', 'redraw Waiting.md'])
	})

	test('a `{{=…}}` worked out only when drawn counts as waiting too, and a later evaluation can’t drop it', () => {
		const { read, service } = setup({ 'Here.md': { text: 'Answer: {{=MATHJS.EVALUATE("3")}}', frontmatter: {} } })
		read('Here.md')
		expect(service.pendingPaths).toEqual(new Set(['Here.md']))
		// The note worked out again without drawing the `{{=…}}`: it is still waiting for it.
		service.evaluate(service.scan('Answer: {{=MATHJS.EVALUATE("3")}} ', 'Here.md'), 'Here.md')
		expect(service.pendingPaths).toEqual(new Set(['Here.md']))
	})

	test('what a later evaluation waits for is added to what the note waits for, never replacing it', () => {
		const text = '{{=MATHJS.EVALUATE("b")}} and MATHJS.EVALUATE("a") ='
		const { read, service } = setup({ 'Here.md': { text, frontmatter: {} } })
		read('Here.md')
		// Worked out again (waiting for "a"), without drawing the `{{=…}}` that waits for "b".
		service.evaluate(service.scan(`${text} `, 'Here.md'), 'Here.md')
		expect(service.takeWaiting(new Set(['mathjs.evaluate["b"]']))).toEqual(new Set(['Here.md']))
	})

	test('only the waiting notes’ evaluations are dropped; another note keeps its own', async () => {
		const { read, service } = setup({
			'Waiting.md': { text: 'MATHJS.EVALUATE("2+2") =', frontmatter: {} },
			'Plain.md': { text: '1 + 1 =', frontmatter: {} }
		})
		read('Waiting.md')
		const plainScan = service.scan('1 + 1 =', 'Plain.md')
		const before = service.evaluate(plainScan, 'Plain.md')
		await engine.answer('4')
		clock.flush()
		expect(service.evaluate(plainScan, 'Plain.md')).toBe(before)
	})

	test('a note whose answer gave up is not redrawn when other answers arrive, only when it is tried again', async () => {
		const { read, render, log } = setup({
			'Gave up.md': { text: 'MATHJS.EVALUATE("slow") =', frontmatter: {} },
			'Other.md': { text: 'MATHJS.EVALUATE("other") =', frontmatter: {} }
		})
		read('Gave up.md')
		engine.start()
		engine.advance(10_000)
		await settled()
		clock.flush()
		const shown = render('Gave up.md')
		read('Other.md')
		log.length = 0
		await engine.answer('fine')
		clock.flush()
		expect(log.filter((entry) => entry.startsWith('redraw'))).toEqual(['redraw Other.md'])

		log.length = 0
		shown.querySelector('button')!.click()
		clock.flush()
		expect(log.filter((entry) => entry.startsWith('redraw'))).toEqual(['redraw Gave up.md'])
	})

	test('a `{{=…}}` still being worked out shows "working…" in its place, not an error', () => {
		const { read } = setup({ 'Here.md': { text: 'Answer: {{=MATHJS.EVALUATE("3")}}', frontmatter: {} } })
		expect(read('Here.md')).toBe('<p>Answer: <span class="oxidian-ref oxidian-answer--pending"></span></p>')
		engine.advance(150)
		clock.flush()
		expect(read('Here.md')).toBe(
			'<p>Answer: <span class="oxidian-answer oxidian-answer--pending oxidian-ref" aria-label="Working on the answer…">working…</span></p>'
		)
	})
})

describe('random numbers while waiting', () => {
	test('an answer arriving keeps RAND as it was in the note, so its job is not asked again', async () => {
		const { read } = setup({ 'Here.md': { text: 'MATHJS.EVALUATE(RAND()) =', frontmatter: {} } })
		read('Here.md')
		await engine.answer('done')
		clock.flush()
		expect(read('Here.md')).toBe('<p>MATHJS.EVALUATE(RAND()) =<span class="oxidian-answer"> done</span></p>')
		expect(engine.sent()).toHaveLength(1)
	})

	test('a `{{=…}}` shown with no note text to read (a canvas card) keeps RAND too', async () => {
		const card = { type: 'text', text: '{{=MATHJS.EVALUATE(RAND())}}' }
		const { plugin, service } = setup({ 'Board.canvas': { text: JSON.stringify({ nodes: [card] }), frontmatter: {} } })
		const postProcess = variablesReadingView(plugin, service)
		for (let i = 0; i < 3; i++) {
			const el = doc.createElement('div')
			el.innerHTML = '<p>{{=MATHJS.EVALUATE(RAND())}}</p>'
			await postProcess(el, { sourcePath: 'Board.canvas', getSectionInfo: () => null } as unknown as MarkdownPostProcessorContext)
			expect(el.innerHTML).toContain('oxidian-answer--pending')
		}
		expect(engine.jobs.size).toBe(1)
	})

	test('a change elsewhere draws new ones', async () => {
		const { read, service } = setup({ 'Here.md': { text: 'MATHJS.EVALUATE(RAND()) =', frontmatter: {} } })
		read('Here.md')
		await engine.answer('done')
		service.invalidate()
		read('Here.md')
		engine.start()
		expect(engine.sent()).toHaveLength(2)
	})
})

/**
 * Two devices with one note (`notes` is their shared copy): each hears the other's writes as a change of
 * the note, as sync delivers them. Each has its own service, so its own RAND.
 */
function twoDevices(notes: Record<string, Note>) {
	const devices: ReturnType<typeof setup>[] = []
	const hear = (to: number) => (path: string) => void setTimeout(() => devices[to].fireChanged(path), 0)
	devices.push(setup(notes, hear(1)), setup(notes, hear(0)))
	return { a: devices[0], b: devices[1] }
}

/** Lets a chain of writes and the changes they cause run out (each step is a few turns). */
const settledLong = async () => {
	for (let i = 0; i < 10; i++) await settled()
}

describe('two devices saving one note', () => {
	test('a saved RAND settles: each device draws its own, and neither saves over the other’s write', async () => {
		// Before: B's write arrived on A as a change to its saved variables alone, A kept its own RAND and
		// saved it over B's, which arrived on B the same way: back and forth for ever.
		const notes: Record<string, Note> = { 'Here.md': { text: '**$r = RAND()**', frontmatter: {} } }
		const { a, b } = twoDevices(notes)
		const savedOnA = a.startSync()
		b.startSync()
		await savedOnA('Here.md')
		await settledLong()
		// A saved it; B, seeing the note for the first time, drew its own and saved that once.
		expect(a.writes).toEqual(['Here.md'])
		expect(b.writes).toEqual(['Here.md'])
	})

	test('an edit on one device draws RAND afresh on the other once, then settles', async () => {
		const notes: Record<string, Note> = { 'Here.md': { text: '**$r = RAND()**', frontmatter: {} } }
		const { a, b } = twoDevices(notes)
		const savedOnA = a.startSync()
		const savedOnB = b.startSync()
		await savedOnA('Here.md')
		await settledLong()
		const [writesOnA, writesOnB] = [a.writes.length, b.writes.length]

		// B edits the note; the edit reaches A (B's save of its variables follows it there).
		notes['Here.md'].text = '**$r = RAND()** and more'
		await savedOnB('Here.md')
		a.fireChanged('Here.md')
		await settledLong()
		expect(b.writes.length - writesOnB).toBe(1)
		expect(a.writes.length - writesOnA).toBe(1)
	})
})

describe('saving to `variables` meanwhile', () => {
	test('a value still being worked out leaves `variables` as it was, and is saved once it arrives', async () => {
		const notes: Record<string, Note> = { 'Here.md': { text: '**$a = MATHJS.EVALUATE("2+2")** and **$b = 5**', frontmatter: { variables: { $a: 3, $b: 1 } } } }
		const { startSync, writes, reads, service } = setup(notes)
		const saved = startSync()

		await saved('Here.md')
		// $b changed, so `variables` is written, but $a keeps its stored value rather than an error's text.
		expect(notes['Here.md'].frontmatter).toEqual({ variables: { $a: 3, $b: 5 } })
		expect(writes).toEqual(['Here.md'])

		await engine.answer('4')
		clock.flush()
		await settled()
		expect(notes['Here.md'].frontmatter).toEqual({ variables: { $a: '4', $b: 5 } })
		expect(writes).toEqual(['Here.md', 'Here.md'])

		// Not waiting any more: a later refresh, even of every note, doesn't even read it.
		const readsBefore = reads.length
		service.refresh.all()
		clock.flush()
		await settled()
		expect(writes).toHaveLength(2)
		expect(reads).toHaveLength(readsBefore)
	})

	test('a variable whose formula met a pending answer is pending, even where COUNT dropped it', async () => {
		const notes: Record<string, Note> = { 'Here.md': { text: '**$n = COUNT(MATHJS.EVALUATE("2+2"), 5)**', frontmatter: { variables: { $n: 7 } } } }
		const { startSync, writes } = setup(notes)
		const saved = startSync()
		await saved('Here.md')
		expect(notes['Here.md'].frontmatter).toEqual({ variables: { $n: 7 } })
		expect(writes).toEqual([])

		await engine.answer(4)
		clock.flush()
		await settled()
		expect(notes['Here.md'].frontmatter).toEqual({ variables: { $n: 2 } })
	})

	test('a note waiting on an answer that gave up is not saved again when other answers arrive', async () => {
		const notes: Record<string, Note> = {
			'Here.md': { text: '**$a = MATHJS.EVALUATE("slow")**', frontmatter: { variables: { $a: 1 } } },
			'Other.md': { text: 'MATHJS.EVALUATE("other") =', frontmatter: {} }
		}
		const { startSync, reads, read } = setup(notes)
		const saved = startSync()
		await saved('Here.md')
		engine.start()
		engine.advance(10_000)
		await settled()
		clock.flush()
		await settled()
		const readsBefore = reads.length
		read('Other.md')
		await engine.answer('fine')
		clock.flush()
		await settled()
		expect(reads).toHaveLength(readsBefore)
	})

	test('a saved RAND is not saved again by the change its own write causes; an edit draws afresh', async () => {
		// (`processFrontMatter` fires `changed` as Obsidian does: drawing RAND afresh then saved it for ever.)
		const notes: Record<string, Note> = { 'Here.md': { text: '**$r = RAND()**', frontmatter: {} } }
		const { startSync, writes } = setup(notes)
		const saved = startSync()
		const stored = () => (notes['Here.md'].frontmatter.variables as Record<string, unknown> | undefined)?.$r
		await saved('Here.md')
		await settled()
		expect(writes).toEqual(['Here.md'])
		const first = stored()
		expect(typeof first).toBe('number')

		notes['Here.md'].text = '**$r = RAND()** and more'
		await saved('Here.md')
		await settled()
		expect(writes).toEqual(['Here.md', 'Here.md'])
		expect(stored()).not.toBe(first)
	})

	test('a change to another property alone (tags) draws RAND afresh, as an edit does', async () => {
		const notes: Record<string, Note> = { 'Here.md': { text: '**$r = RAND()**', frontmatter: {} } }
		const { startSync, writes } = setup(notes)
		const saved = startSync()
		await saved('Here.md')
		await settled()
		expect(writes).toEqual(['Here.md'])
		notes['Here.md'].frontmatter.tags = ['maths']
		await saved('Here.md')
		await settled()
		expect(writes).toEqual(['Here.md', 'Here.md'])
	})

	test('an empty properties block counts as none: the first saved variables written into it are saved variables alone', () => {
		const { service } = setup({ 'Here.md': { text: '', frontmatter: {} } })
		const verdicts: boolean[] = []
		service.onNoteChanged((_file, savedOnly) => verdicts.push(savedOnly))
		const file = { path: 'Here.md', extension: 'md' } as TFile
		service.noteChanged(file, '---\n---\nThe text', {})
		service.noteChanged(file, '---\nvariables: {"$r": 1}\n---\nThe text', { variables: { $r: 1 } })
		expect(verdicts).toEqual([false, true])
	})

	test('**Save variables again** on a note that hasn’t changed this session saves a RAND once too', async () => {
		const notes: Record<string, Note> = { 'Here.md': { text: '**$r = RAND()**', frontmatter: { variables: { $r: 2 } } } }
		const { startSync, writes } = setup(notes)
		const saved = startSync()
		await saved.again('Here.md')
		await settled()
		expect(writes).toEqual(['Here.md'])
	})

	test('a job asked with RAND is answered and saved once: saving it draws no new RAND, so no new job', async () => {
		const notes: Record<string, Note> = { 'Here.md': { text: '**$y = MATHJS.EVALUATE(RAND())**', frontmatter: {} } }
		const { startSync, writes } = setup(notes)
		const saved = startSync()
		await saved('Here.md')
		// Each round answers the job asked last, if it is new, and lets what follows run.
		let answered = 0
		for (let round = 0; round < 6; round++) {
			engine.start()
			if (engine.sent().length > answered) {
				answered++
				await engine.answer(`answer ${round}`)
			}
			clock.flush()
			await settled()
		}
		expect(engine.jobs.size).toBe(1)
		expect(writes).toEqual(['Here.md'])
		expect(notes['Here.md'].frontmatter).toEqual({ variables: { $y: 'answer 0' } })
	})

	test('a spreadsheet’s named cell waiting for an answer is saved once it arrives, though no evaluation of the note waited', async () => {
		// Named cells come from a provider, outside the note's evaluation: only their job keys say what they wait for.
		const notes: Record<string, Note> = { 'Sheet.md': { text: 'A spreadsheet note', frontmatter: { variables: { $total: 1 } } } }
		const { startSync, writes, service } = setup(notes)
		service.addValueProvider(() => {
			const answer = engine.jobs.result('mathjs.evaluate', ['2+2'])
			const total = answer.state === 'done' ? { value: answer.value } : 'job' in answer ? { error: answer.message, job: answer.job } : { error: answer.error }
			return new Map([['total', total]])
		})
		const saved = startSync()
		await saved('Sheet.md')
		expect(writes).toEqual([])
		expect(service.pendingPaths).toEqual(new Set())

		await engine.answer('4')
		clock.flush()
		await settled()
		expect(notes['Sheet.md'].frontmatter).toEqual({ variables: { $total: '4' } })
		expect(writes).toEqual(['Sheet.md'])
	})

	test('a note with nothing pending is not saved again on a refresh', async () => {
		const notes = { 'Here.md': { text: '**$a = 2**', frontmatter: { variables: { $a: 2 } } } }
		const { startSync, writes } = setup(notes)
		const saved = startSync()
		await saved('Here.md')
		engine.jobs.result('mathjs.evaluate', ['elsewhere'])
		await engine.answer('1')
		clock.flush()
		await settled()
		expect(writes).toEqual([])
	})
})
