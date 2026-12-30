import { expect, setSystemTime, test } from 'bun:test'
import { join } from 'node:path'
import { CUT_MS, holdsCut, holdsWhileOpen, holdsWork, whileWorking, workHeld } from './held-work'

/*
	──────────────────────────────
	   Who holds work, and says so
	──────────────────────────────
	Besides the few functions themselves: the places in Oxidian known to hold something a person made until a press, or to do something that
	must not be cut short, say so (`held-work.ts`). The lists below are what the source says, word for word. So a place that stops saying it,
	or says it on another condition, fails here; and so does a new dialog, a new file with a field, or a new file that keeps what was cut or
	copied, until it is known what becomes of that.

	→ GOTCHA: that is all it finds by itself. What is kept in a variable, a Map or a timer without any of these, or a long job, passes unseen:
	  nothing in the source tells it from the many that hold no more than what can be worked out again. Both were found by reading, twice.
*/

const src = join(import.meta.dir, '..')

/** Every source file, but for tests and what is there for them. */
const sources = new Map<string, string>()
for (const path of new Bun.Glob('**/*.{ts,svelte}').scanSync({ cwd: src })) {
	const file = path.replaceAll('\\', '/')
	if (!/\.test\.ts$|(^|\/)test(-|ing\/)|\.mutants\.ts$|^shared\/held-work\.ts$/.test(file))
		sources.set(file, (await Bun.file(join(src, file)).text()).replaceAll('\r\n', '\n'))
}

/** Each place that says it, with what it says and when. */
const SAYS = `
features/calendar/editor/CalendarsEditor.svelte: holdsWork('a calendar folder being typed', () => newFolder.trim() !== ''))
features/calendar/editor/ReminderAdder.svelte: holdsWork('a reminder being typed', () => text.trim() !== ''))
features/calendar/editor/event-modal.ts: holdsWhileOpen(this, 'an event being written')
features/calendar/editor/quick-add-modal.ts: holdsWhileOpen(this, 'an event being typed')
features/calendar/editor/scope-modal.ts: holdsWhileOpen(this, 'a question about an event')
features/calendar/ink/writer.ts: holdsWhileOpen(this, 'handwriting')
features/calendar/ink/writer.ts: holdsWhileOpen(modal, 'a question about handwriting')
features/calendar/migrate/index.ts: holdsWhileOpen(this, 'a question about calendar notes')
features/calendar/migrate/index.ts: whileWorking('calendar notes being converted', convert))
features/charts/ChartEditor.svelte: holdsWork('typed rows of a chart, set aside', () => setAside !== undefined))
features/charts/chart-block.ts: holdsWork('a chart in a note', () => this.#state.editing))
features/comments/claim-local.ts: whileWorking('comments being signed', () => deps.write(path, (text) => claimEdits(text, me.name, me.personId)))
features/comments/claim-local.ts: holdsWhileOpen(modal, 'a question about earlier comments')
features/comments/hosts/note-clipboard.ts: holdsCut('comments on words that were cut', () => lastCut)
features/drawings/clipboard.ts: holdsCut('shapes that were cut', () => unpasted)
features/formatting/format-section.ts: holdsCut('the looks of words that were cut', () => (unpasted === lastCopy ? unpasted : null))
features/formatting/section-commands.ts: whileWorking('formatting being moved', move)
features/variables/save-again.ts: whileWorking('variables being saved again', save)
features/comments/components/ReplyBox.svelte: holdsWork('a comment being written', () => text !== start.text && (initial !== '' || text.trim() !== '')))
features/drawings/Drawing.svelte: holdsWork('words being typed in a drawing', () => editing !== null || renaming !== null))
features/drawings/Drawing.svelte: whileWorking('pictures being put in a drawing', () => saveImageFiles(files, at, pasted))
features/drawings/DrawingFields.svelte: holdsWork('a size being typed', () => Object.keys(drafts).length > 0))
features/drawings/embed-host.ts: holdsWhileOpen(modal, 'a web address being typed')
features/drawings/embed-host.ts: holdsWhileOpen(modal, 'a diagram being written')
features/drawings/embed-host.ts: holdsWhileOpen(modal, 'a name being typed')
features/drawings/host-helpers.ts: whileWorking('links being changed', () => updateFrameLinks(app, file, from, to))
features/drawings/icon-picker.ts: holdsWhileOpen(this, 'an icon being picked')
features/drawings/inline.ts: whileWorking('a drawing being moved out of a note', () => moveToNote.call(this.source, this.#session.drawing, this.#base ?? this.#session.drawing))
features/image-bar/crop-modal.ts: holdsWhileOpen(this, 'a picture being cropped')
features/image-properties/ImagePropertyEditor.svelte: whileWorking('a picture being added', () => importImage(app, file, sourcePath))
features/math/index.ts: holdsWhileOpen(modal, 'a report on maths')
features/pdf/forms/overlay.ts: holdsWork('a field of a form', () => this.#typing !== null),
features/pdf/save/copy-dialog.svelte.ts: whileWorking('a copy of a PDF', () => this.#submit())
features/pdf/save/copy-dialog.svelte.ts: whileWorking('a copy of a PDF', () => this.#write(waiting.bytes, waiting.outcome))
features/pdf/save/print.ts: holdsWhileOpen(modal, 'a question about printing')
features/pdf/save/redact-every-match.ts: holdsWhileOpen(modal, 'words to redact')
features/pdf/save/save-copy.ts: holdsWhileOpen(modal, 'a copy of a PDF being chosen')
features/pdf/snippets/create.ts: holdsWhileOpen(this, 'a snippet being written')
features/pdf/store/pair.ts: holdsWhileOpen(this, 'a question about a PDF’s notes')
features/pdf/tools/kept-on-demand.ts: holdsWhileOpen(modal, 'a question about notes kept on demand')
features/pdf/tools/organise-session.svelte.ts: holdsWork('pages being organised', () => this.grid.steps.length > 0)
features/pdf/tools/organise-sidebar.svelte.ts: whileWorking('pages being extracted', () => extractAction(app, input, pages))
features/pdf/tools/pdf-lock.ts: whileWorking('a PDF being changed', change)
features/pdf/tools/pick.ts: holdsWhileOpen(modal, 'a password being typed')
features/pdf/tools/session.svelte.ts: whileWorking('a PDF tool', action)
features/pdf/view/recognition.svelte.ts: holdsWork('the text of a PDF being recognised')
features/pdf/view/sidebar/BookmarksTab.svelte: holdsWork('the name of a bookmark', () => renaming !== null))
features/sheets/ChartPanel.svelte: holdsWork('a chart of a spreadsheet'))
features/sheets/FilterPanel.svelte: holdsWork('a filter being set'))
features/sheets/Sheet.svelte: holdsCut('cells that were cut, to be moved', () => (session.copied?.cut ? session.copied : null)))
features/sheets/Tabs.svelte: holdsWork('the name of a sheet', () => renaming !== null))
features/sheets/component-modal.ts: holdsWhileOpen(modal, 'a dialog being filled in')
features/sheets/format-code-modal.ts: holdsWhileOpen(modal, 'a number format being written')
features/sheets/import-export.ts: whileWorking('a spreadsheet being imported', () => plugin.app.vault.create(path, sheetNoteText(spreadsheet)))
features/sheets/import-export.ts: whileWorking('a spreadsheet being exported', run)
features/sheets/inline-sheet.ts: whileWorking('a spreadsheet being moved out of a note', () => turn(this.#session.spreadsheet, this.#base ?? this.#session.spreadsheet, this.#session.workbook))
features/sheets/rename-links.ts: whileWorking('references being changed', () => updateSheetReferences(app, file, from, to))
features/sheets/series-modal.ts: holdsWhileOpen(modal, 'a series being set up')
features/sheets/sort-modal.ts: holdsWhileOpen(modal, 'a sort being set up')
features/sync/HeldFiles.svelte: whileWorking('files being shared', action)
features/sync/PairPhone.svelte: holdsWork('a code for a phone', () => qrSvg !== ''))
features/sync/RecentlyDeleted.svelte: whileWorking('a file being brought back', () => restoreNow(f))
features/sync/RulesEditor.svelte: holdsWork('sharing rules being changed', () => dirty))
features/sync/SyncSettings.svelte: holdsWork('what was typed to set sync up', () => !device && (!!(server || vault || setupKey || setupLink) || link !== initial.link || personName !== initial.personName || deviceName !== initial.deviceName))
features/sync/SyncSettings.svelte: holdsWork('a new recovery link', () => recoveryLink !== ''))
features/sync/SyncSettings.svelte: whileWorking('something of sync', action)
features/sync/agents/lanes-model.svelte.ts: whileWorking('a lane being merged', action)
features/sync/agents/modal.ts: holdsWhileOpen(this, 'an AI access, or a lane, being looked at')
features/sync/agents/model.svelte.ts: whileWorking('an AI access being changed', action)
features/sync/history.ts: holdsWhileOpen(this, 'a file’s versions')
features/sync/history.ts: holdsWhileOpen(this, 'a note’s versions')
features/sync/index.ts: holdsWork('a link to a vault, not used yet', () => !this.device && !!(this.pendingInvite || this.pendingSetup)))
features/sync/index.ts: holdsWork('something to be told about files held back', () => this.tellHeld.isDue))
features/sync/index.ts: whileWorking('files being brought back', async () => this.engine?.bringBack()))?.notKept ?? 0
features/sync/on-demand.ts: whileWorking('files being downloaded', () => this.downloadEach(path))
features/sync/sharing/SharingView.svelte: holdsWork('sharing being changed', () => model.busy))
features/sync/sharing/register.ts: holdsWork('a choice of what this device keeps')
features/sync/sharing/modal.ts: holdsWhileOpen(this, 'sharing being looked at')
features/variables/answer-menu.ts: holdsWhileOpen(this, 'the steps of an answer')
features/variables/examples-note.ts: holdsWhileOpen(this, 'a place for the examples being chosen')
shared/confirm-choice.ts: holdsWhileOpen(modal, 'a question')
`

/** What becomes of what is typed or chosen in each file that has a field. */
const FIELDS = {
	/** Held, and said by that file. */
	said: [
		'features/calendar/editor/CalendarsEditor.svelte',
		'features/calendar/editor/ReminderAdder.svelte',
		'features/charts/ChartEditor.svelte',
		'features/comments/components/ReplyBox.svelte',
		'features/drawings/Drawing.svelte',
		'features/drawings/DrawingFields.svelte',
		'features/pdf/view/sidebar/BookmarksTab.svelte',
		'features/sheets/ChartPanel.svelte',
		'features/sheets/FilterPanel.svelte',
		'features/sheets/Tabs.svelte',
		'features/sync/RulesEditor.svelte',
		'features/sync/SyncSettings.svelte'
	],
	/** In a dialog, which says so for as long as it's open (`holdsWhileOpen`). */
	dialog: [
		'features/calendar/editor/ChangeAdder.svelte',
		'features/calendar/editor/EventEditor.svelte',
		'features/calendar/editor/PauseAdder.svelte',
		'features/calendar/editor/QuickAdd.svelte',
		'features/calendar/editor/RepeatBuilder.svelte',
		'features/drawings/embed-host.ts',
		'features/drawings/icon-picker.ts',
		'features/pdf/save/CopyDialog.svelte',
		'features/pdf/save/RedactDialog.svelte',
		'features/pdf/snippets/SignatureDialog.svelte',
		'features/pdf/snippets/create.ts',
		'features/pdf/tools/dialogs/ImagesDialog.svelte',
		'features/pdf/tools/dialogs/MergeDialog.svelte',
		'features/pdf/tools/dialogs/NumbersDialog.svelte',
		'features/pdf/tools/dialogs/PagesChoice.svelte',
		'features/pdf/tools/dialogs/PasswordDialog.svelte',
		'features/pdf/tools/dialogs/SearchableDialog.svelte',
		'features/pdf/tools/dialogs/SplitDialog.svelte',
		'features/pdf/tools/dialogs/WatermarkDialog.svelte',
		'features/pdf/tools/pick.ts',
		'features/sheets/DuplicatesDialog.svelte',
		'features/sheets/FindReplaceDialog.svelte',
		'features/sheets/SplitDialog.svelte',
		'features/sheets/format-code-modal.ts',
		'features/sheets/series-modal.ts',
		'features/sync/agents/EditAgent.svelte',
		'features/sync/agents/LanesWindow.svelte',
		'features/variables/examples-note.ts'
	],
	/** Saved as it is typed or chosen, or as the field is left (until then it has the focus: `in-use.ts`). */
	saved: [
		'features/calendar/views/ConditionsEditor.svelte',
		'features/calendar/views/StylePanel.svelte',
		'features/drawings/PlotPanel.svelte',
		'features/image-properties/ImagePropertyEditor.svelte',
		'features/locations/LocationPropertyEditor.svelte',
		'features/pdf/view/SelectionPopup.svelte',
		'features/updates/UpdatesSettings.svelte',
		'settings/pages/ImagesDrawingsPage.svelte',
		'settings/pages/LocationsPage.svelte',
		'settings/pages/MathsConversionsSetting.svelte',
		'settings/pages/PdfsPage.svelte',
		'settings/pages/SpreadsheetsPage.svelte',
		'shared/color-host.ts',
		'shared/number-field.ts',
		'shared/properties.ts',
		'ui/Slider.svelte',
		'ui/TextArea.svelte',
		'ui/TextInput.svelte',
		'ui/Toggle.svelte'
	],
	/** A search, a page, cell or folder to go to, a file being picked. */
	search: [
		'features/calendar/views/Toolbar.svelte',
		'features/comments/Panel.svelte',
		'features/comments/components/EmojiPicker.svelte',
		'features/drawings/DrawingCommands.svelte',
		'features/drawings/DrawingFind.svelte',
		'features/maths-editor/palette/Palette.svelte',
		'features/pdf/view/PdfControls.svelte',
		'features/sheets/FormulaBar.svelte',
		'features/sheets/import-export.ts',
		'features/sync/DeviceFolders.svelte',
		'features/sync/sharing/SharingView.svelte'
	],
	/** A password that opens a PDF, asked for again; and a plot's sliders, which are never saved. */
	again: [
		'features/pdf/tools/dialogs/InPlaceFields.svelte',
		'features/pdf/tools/dialogs/UnlockField.svelte',
		'features/pdf/view/pdf-view.ts',
		'features/plots/PlotSliders.svelte'
	]
}

/** Whether a file has a field that something is typed or chosen in. */
const hasField = (file: string, text: string) =>
	file.endsWith('.svelte')
		? /<(textarea|input|TextInput|TextArea)\b/.test(text)
		: /createEl\('(input|textarea)'|createElement\('(input|textarea)'|\.(addText|addTextArea|addSearch)\(/.test(text)

test('what is held is told of until it is let go, each by itself', () => {
	const before = workHeld()
	let moved = 0
	const holds = () => moved > 0
	const ends = [holdsWork('pages', holds), holdsWork('other pages', holds), holdsWork('a chart')]
	expect(workHeld()).toEqual([...before, 'a chart'])
	moved = 2
	expect(workHeld()).toEqual([...before, 'pages', 'other pages', 'a chart'])
	ends[0]()
	ends[2]()
	expect(workHeld()).toEqual([...before, 'other pages'])
	ends[1]()
	expect(workHeld()).toEqual(before)
})

test('what is done is told of until it is through, or has failed', async () => {
	const before = workHeld()
	const ends = [Promise.withResolvers<string>(), Promise.withResolvers<string>()]
	const runs = ends.map(({ promise }) => whileWorking('an import', () => promise))
	expect(workHeld()).toEqual([...before, 'an import', 'an import'])
	ends[0].resolve('done')
	expect(await runs[0]).toBe('done')
	expect(workHeld()).toEqual([...before, 'an import'])
	ends[1].reject(new Error('no disk'))
	await expect(runs[1]).rejects.toThrow('no disk')
	expect(workHeld()).toEqual(before)
})

test('what was cut is held until it is pasted, or something else is cut, but not for ever: each for as long, from when it is first asked for', () => {
	const before = workHeld()
	const start = 1_700_000_000_000
	try {
		setSystemTime(start)
		let cut: object | null = null
		const end = holdsCut('words that were cut', () => cut)
		expect(workHeld()).toEqual(before)
		cut = {}
		expect(workHeld()).toEqual([...before, 'words that were cut'])
		setSystemTime(start + CUT_MS - 1)
		expect(workHeld()).toEqual([...before, 'words that were cut'])
		setSystemTime(start + CUT_MS)
		expect(workHeld()).toEqual(before)
		cut = {}
		expect(workHeld()).toEqual([...before, 'words that were cut'])
		cut = null
		expect(workHeld()).toEqual(before)
		end()
	} finally {
		setSystemTime()
	}
})

test('a dialog holds what is in it until it closes, opened again too, and its own closing runs as before', () => {
	const before = workHeld()
	const closed: unknown[] = []
	class Dialog {
		containerEl = { isConnected: true } as HTMLElement
		onClose() {
			closed.push(this)
		}
	}
	const dialog = new Dialog()
	for (const times of [1, 2]) {
		holdsWhileOpen(dialog, 'an event')
		expect(workHeld()).toEqual([...before, 'an event'])
		dialog.onClose()
		expect(workHeld()).toEqual(before)
		expect(closed).toEqual(Array(times).fill(dialog))
	}

	// Its `onClose` was set anew meanwhile: gone from the page, it holds nothing all the same.
	holdsWhileOpen(dialog, 'an event')
	dialog.onClose = () => {}
	dialog.onClose()
	;(dialog.containerEl as { isConnected: boolean }).isConnected = false
	expect(workHeld()).toEqual(before)
})

test('each place that holds work says so, on the condition it is known for', () => {
	const said: string[] = []
	for (const [file, text] of [...sources].sort(([a], [b]) => (a < b ? -1 : 1)))
		for (const line of text.split('\n')) {
			const call = /\b(holdsWork|holdsCut|whileWorking|holdsWhileOpen)\((.*)/.exec(line)
			if (call && !/^\s*(import|\*|\/\/)/.test(line)) said.push(`${file}: ${call[1]}(${call[2].trim()}`)
		}
	expect(said.sort()).toEqual(SAYS.trim().split('\n').sort())
})

test('each dialog of Oxidian says that it holds what is in it', () => {
	const silent: string[] = []
	let dialogs = 0
	for (const [file, text] of sources) {
		const made = text.match(/\bextends Modal\b|\bnew Modal\(/g)?.length ?? 0
		const says = text.match(/\bholdsWhileOpen\((this|modal), /g)?.length ?? 0
		dialogs += made
		if (made !== says) silent.push(`${file}: ${made} dialogs, of which ${says} say so`)
	}
	expect(silent).toEqual([])
	expect(dialogs).toBeGreaterThan(30)
})

test('of each file with a field it is known what becomes of what is typed there', () => {
	const known = Object.values(FIELDS).flat().sort()
	expect(
		[...sources]
			.filter(([file, text]) => hasField(file, text))
			.map(([file]) => file)
			.sort()
	).toEqual(known)
	for (const file of FIELDS.said) expect([file, sources.get(file)!.includes('holdsWork(')]).toEqual([file, true])
})

test('each file that keeps what was cut or copied says so for a cut', () => {
	const keeping = [...sources].filter(([, text]) => /^\t?(let |private )?((last|un)(cut|copy|copied|pasted)|copied)(: [^=]+)? = (null|\$state)/im.test(text)).map(([file]) => file)
	// (The cells: kept by the session, told of by the grid.)
	expect(keeping.sort()).toEqual(['features/comments/hosts/note-clipboard.ts', 'features/drawings/clipboard.ts', 'features/formatting/format-section.ts', 'features/sheets/session.svelte.ts'])
	expect([...sources].filter(([, text]) => /\bholdsCut\('/.test(text))).toHaveLength(keeping.length)
	// (A drawing's editor isn't mounted in tests: that it says when it cuts, by the keys and from its menu, is read from its source.)
	for (const copying of ['copyText(copied, markdownLinks, commentsOf(copied, cutting), cutting)', 'copyText(copied, markdownLinks, comments, cut || cutting)'])
		expect(sources.get('features/drawings/Drawing.svelte')!.split(copying)).toHaveLength(2)
})

test('what an open view has not written yet is asked for on these conditions; whatever else asks to be saved as Obsidian quits, counts until it is', () => {
	const conditions: Record<string, string> = {
		'features/drawings/view.ts': '() => this.#pending\n',
		'features/sheets/view.ts': '() => this.#pending || !!this.#session.editing || this.#waiting !== null || this.#asked.length > 0\n',
		'features/pdf/store/companion-store.svelte.ts': 'saveOnQuit(() => this.flush(), () => this.#pending)\n'
	}
	for (const [file, condition] of Object.entries(conditions)) expect([file, sources.get(file)!.split(condition).length - 1]).toEqual([file, 1])
	const asking = [...sources].filter(([, text]) => /\bsaveOnQuit\(/.test(text)).map(([file]) => file)
	expect(asking.sort()).toEqual(
		[...Object.keys(conditions), 'features/drawings/inline.ts', 'features/sheets/inline-sheet.ts', 'shared/block-note.ts', 'shared/quit-saves.ts'].sort()
	)
})
