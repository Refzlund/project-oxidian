/*
	──────────────────────────────
	        Chart definition
	──────────────────────────────
	How a chart is written down, the same in a spreadsheet's block, an `oxidian-chart` block in a
	note, and a `chart` element on a drawing. Plain JSON; unknown fields are kept.

	→ KEY: `data` says where the numbers come from; the place that holds the chart resolves it into
	  a `ChartTable` and hands that to the component. The component never reads notes itself.
*/

/** The kinds of chart. */
export const chartTypes = ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter', 'combo'] as const;
export type ChartType = (typeof chartTypes)[number];

/** One series' own settings. */
export interface SeriesDefinition {
	/** Which column of the data holds the values, 0-based within the data. */
	column: number;
	/** Shown in the legend and tooltips. Absent: the column's header. */
	name?: string;
	/** A theme colour name (`accent`, `red`, …) or `#rrggbb`. Absent: the next colour in the palette. */
	color?: string;
	/** For `combo` charts: draw this series as columns or as a line. Default: the first series as columns, the rest as lines. */
	as?: 'column' | 'line';
	[key: string]: unknown;
}

/** Where a chart's numbers come from. */
export type ChartDataSource =
	/** A range of a spreadsheet: `A1:C12` in a sheet's own chart, `{{Budget:A1:C12}}` elsewhere. */
	| { range: string }
	/** A Markdown table in the same note, by its block id (`costs` for `^costs`). */
	| { table: string }
	/** Rows written into the chart itself. Each cell may be a number, text or an expression such as `{{$rent}}`. */
	| { rows: (string | number | null)[][] };

/** A whole chart. */
export interface ChartDefinition {
	type: ChartType;
	/** The chart's title, drawn above it and used as its accessible name. */
	title?: string;
	/** A sentence about what the chart shows, for screen readers and search. */
	description?: string;
	data: ChartDataSource;
	/** Whether the data's first row holds column names. Default true. */
	headers?: boolean;
	/** Which column gives the labels along the bottom (or the slices of a pie). Default 0. */
	x?: number;
	/** The series to draw. Default: every column except `x`. */
	series?: SeriesDefinition[];
	/** Stack the series on top of each other (column, bar and area charts). */
	stacked?: boolean;
	/** Where the legend goes. Default `bottom`; `none` hides it. */
	legend?: 'top' | 'bottom' | 'right' | 'none';
	/** Axis titles. */
	axes?: { x?: string; y?: string };
	/** Show each value next to its point or bar. */
	labels?: boolean;
	[key: string]: unknown;
}

/** One cell of resolved chart data. */
export type ChartCell = number | string | boolean | null;

/**
 * The data handed to the chart component, already resolved from its source: a rectangle of
 * values, the header row first when `headers` is on. Error values arrive as `null`.
 */
export interface ChartTable {
	rows: ChartCell[][];
	/** Optional per-column number formatting, from the spreadsheet; the component falls back to plain numbers. */
	format?: (value: number, column: number) => string;
}

/** The default chart for a block or element nobody has set up yet. */
export const defaultChart = (): ChartDefinition => ({
	type: 'column',
	title: 'Chart',
	data: { rows: [['Label', 'Value'], ['A', 3], ['B', 5], ['C', 2]] }
});

/** Whether some parsed JSON is a usable chart definition. */
export function isChartDefinition(value: unknown): value is ChartDefinition {
	if (typeof value !== 'object' || value === null) return false;
	const def = value as Partial<ChartDefinition>;
	if (!chartTypes.includes(def.type as ChartType)) return false;
	const data = def.data as Record<string, unknown> | undefined;
	if (!data || typeof data !== 'object') return false;
	return typeof data.range === 'string' || typeof data.table === 'string' || Array.isArray(data.rows);
}
