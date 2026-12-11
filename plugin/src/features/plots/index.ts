import type { Editor } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { VariablesService } from '../variables/service'
import { PlotBlock } from './plot-block'
import { defaultPlotSource, plotBlock, plotLanguage } from './plot-source'

/**
 * Function plots in notes (part of the Variables feature, so on only while it is): `oxidian-plot` blocks
 * drawn as plots of note maths, and **Insert plot**.
 * @param service - the Variables feature's service: the note's values for the plot's variables
 */
export function registerPlots(plugin: OxidianPlugin, service: VariablesService) {
	const enabled = () => plugin.settings.data.variables.enabled

	plugin.registerMarkdownCodeBlockProcessor(plotLanguage, (source, el, ctx) => {
		if (!enabled()) {
			el.createEl('pre').createEl('code', { text: source })
			return
		}
		ctx.addChild(new PlotBlock(plugin, service, el, source, ctx))
	})

	plugin.addCommand({
		id: 'insert-plot',
		name: 'Insert plot',
		icon: 'lucide-chart-spline',
		editorCheckCallback: (checking, editor) => {
			if (!enabled()) return false
			if (!checking) insertPlot(editor)
			return true
		}
	})
}

/** Puts a new plot block at the cursor: on the cursor's line when it's empty, else after it, set apart by a blank line. */
function insertPlot(editor: Editor) {
	const cursor = editor.getCursor()
	const line = editor.getLine(cursor.line)
	const before = line.trim() ? '\n\n' : ''
	editor.replaceRange(`${before}${plotBlock(defaultPlotSource)}\n`, line.trim() ? { line: cursor.line, ch: line.length } : { line: cursor.line, ch: 0 })
}
