import type { CellRange } from './address'
import type { GuessedChart } from './chart-guess'
import ChartChoiceDialog from './ChartChoiceDialog.svelte'
import { askWith } from './component-modal'
import { effectiveFormat } from './display'
import type { CellValue } from './model'
import type { SheetSession } from './session.svelte'
import { chartTable } from './sheet-charts'

/**
 * "Insert chart" with several charts that suit the selection: asks which, each drawn small from the
 * selection's data. With one choice, or no `host.app` to ask through, the first is taken at once.
 *
 * @param values - The range's values, row by row (what the choices were made from).
 * @returns The chart chosen, or null when cancelled.
 */
export async function chooseChart(session: SheetSession, range: CellRange, values: readonly (readonly CellValue[])[], choices: readonly GuessedChart[]): Promise<GuessedChart | null> {
	const app = session.host.app
	if (choices.length < 2 || !app) return choices[0] ?? null
	const { sheetId } = session
	const table = chartTable(values, (row, column) => effectiveFormat(session.cellAt(range.start.row + row, range.start.col + column, sheetId), (r, c) => session.cellAt(r, c, sheetId)))
	const index = await askWith(app, 'Insert chart', ChartChoiceDialog, { choices, table }, 'oxidian-sheet-chart-choice-modal')
	return index === null ? null : (choices[index] ?? null)
}
