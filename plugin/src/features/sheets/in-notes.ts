import { Notice, type Editor, type Menu, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { registerEmbedHandler } from '../../shared/embeds'
import type { VariablesService } from '../variables/service'
import type { SheetCells } from './cells-service'
import { confirmChoice } from '../../shared/confirm-choice'
import { Workbook } from './engine/workbook'
import { hasSheetFlag, sheetLanguage } from './format'
import { blockAsMarkdown, BlockSheet, SheetEmbed } from './inline-sheet'
import { answersStillWorking, blockUnderCursor, insertSpreadsheet, tableUnderCursor, turnBlockIntoTable, turnTableIntoSpreadsheet } from './sheet-blocks'
import { turnIntoTableQuestion } from './table-convert'
import { marksOn } from '../formatting/commands'

/**
 * Spreadsheets inside other notes: `![[Budget]]` embeds (Obsidian's embed of a spreadsheet note, replaced),
 * `oxidian-sheet` blocks drawn as the grid and edited in place, "Insert spreadsheet", "Turn into
 * spreadsheet" on a Markdown table and "Turn into Markdown table" on a block, and the blocks' named cells
 * as their note's saved variables.
 * @param createNote - makes a spreadsheet note holding some text, where new spreadsheets go
 */
export function registerSheetsInNotes(plugin: OxidianPlugin, cells: SheetCells, variables: VariablesService, enabled: () => boolean, createNote: (nearPath: string, text: string) => Promise<TFile>) {
	const { app } = plugin

	plugin.registerMarkdownCodeBlockProcessor(sheetLanguage, (source, el, ctx) => {
		if (!enabled()) {
			el.createEl('pre').createEl('code', { text: source })
			return
		}
		ctx.addChild(new BlockSheet(plugin, cells, el, source, ctx, createNote))
	})

	registerEmbedHandler(
		plugin,
		{
			matches: (file) => enabled() && file.extension === 'md' && hasSheetFlag(app.metadataCache.getFileCache(file)?.frontmatter),
			create: (ctx, file, subpath) => new SheetEmbed(plugin, cells, ctx, file, subpath)
		},
		'Spreadsheets'
	)

	// A block's named cells are its note's variables, in reading order: text below the block sees them, and
	// they are saved for other notes (`{{Note$total}}`) with the note's other variables.
	variables.sheetBlockReader = (file, source, resolver) => cells.blockCells(file, source, resolver)
	plugin.register(() => (variables.sheetBlockReader = null))

	/** A block's spreadsheet calculated as it sits in its note. */
	const calculate = (path: string) => (spreadsheet: Parameters<typeof blockAsMarkdown>[0], blockFrom: number, noteText: string) => new Workbook(spreadsheet, cells.resolverAt(path, noteText, blockFrom))
	/** Whether the editor's note is a spreadsheet note (its own sheet, the first block, is never turned into a table). */
	const isSheetNote = (file: TFile | null | undefined) => !!file && hasSheetFlag(app.metadataCache.getFileCache(file)?.frontmatter)
	const blockToTable = async (editor: Editor, file: TFile | null | undefined) => {
		const marks = marksOn()
		const ok = await confirmChoice(app, turnIntoTableQuestion(marks))
		if (ok && turnBlockIntoTable(editor, isSheetNote(file), calculate(file?.path ?? ''), blockAsMarkdown, marks) === 'waiting') new Notice(answersStillWorking)
	}

	plugin.addCommand({
		id: 'insert-spreadsheet',
		name: 'Insert spreadsheet',
		icon: 'lucide-sheet',
		editorCheckCallback: (checking, editor) => {
			if (!enabled()) return false
			if (!checking) insertSpreadsheet(editor)
			return true
		}
	})
	plugin.addCommand({
		id: 'table-into-spreadsheet',
		name: 'Turn this table into a spreadsheet',
		icon: 'lucide-sheet',
		editorCheckCallback: (checking, editor) => {
			if (!enabled() || !tableUnderCursor(editor)) return false
			if (!checking) turnTableIntoSpreadsheet(editor)
			return true
		}
	})
	plugin.addCommand({
		id: 'spreadsheet-into-table',
		name: 'Turn this spreadsheet into a Markdown table',
		icon: 'lucide-table',
		editorCheckCallback: (checking, editor, ctx) => {
			if (!enabled() || !blockUnderCursor(editor, isSheetNote(ctx.file))) return false
			if (!checking) void blockToTable(editor, ctx.file)
			return true
		}
	})

	plugin.registerEvent(
		app.workspace.on('editor-menu', (menu: Menu, editor: Editor, info) => {
			if (!enabled()) return
			if (tableUnderCursor(editor)) {
				menu.addItem((item) => item.setTitle('Turn into spreadsheet').setIcon('lucide-sheet').onClick(() => turnTableIntoSpreadsheet(editor)))
			}
			if (blockUnderCursor(editor, isSheetNote(info.file))) {
				menu.addItem((item) => item.setTitle('Turn into Markdown table').setIcon('lucide-table').onClick(() => void blockToTable(editor, info.file)))
			}
			menu.addItem((item) => item.setTitle('Insert spreadsheet').setIcon('lucide-sheet').onClick(() => insertSpreadsheet(editor)))
		})
	)
}
