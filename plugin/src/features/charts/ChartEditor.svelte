<!--
	The chart editor: a panel that sets up one chart, shared by charts in notes, sheets and drawings. It
	draws Obsidian's own setting rows (so it follows the theme) and reports every change at once through
	`onChange`; the place holding the chart shows it live and saves it when it's done.

	Props:
	- `definition` — the chart being edited.
	- `onChange(next)` — called with a new definition after every change (the old one is never mutated).
	- `columns` — a name per column of the resolved data (`A: Month`; `columnNames()` in `editor-model.ts`),
	  for the labels and series pickers. Empty while the data can't be read.
	- `numericColumns` — the columns holding numbers (`numericColumns()`), used when the automatic series
	  are written out so they can be changed. Absent: every column but the labels.
	- `sources` — which kinds of data the place offers (see `ChartEditorSources`). Absent: a range and rows.
	- `showHeight` — show a height field (charts in notes; a sheet's or a drawing's chart is sized by its box).
	- `colors` — where the colour tabs keep the tab and the person's own palette (`shared/color-tabs.ts`).
	  Given, a series' colour is a button opening the same tabbed picker as a spreadsheet's colours
	  (`series-color-picker.ts`); absent (a drawing's chart, for now), the chart's own colours as swatches.

	→ KEY: this file only draws; every change is a pure function of `editor-model.ts`.
	→ NOTE: no fixed widths: rows stack (label above control) in a narrow pane or on a phone, through a
	  container query on the panel itself, so it fits wherever it is mounted.
-->
<script lang="ts" module>
	/** Which kinds of data the place holding the chart offers. */
	export interface ChartEditorSources {
		/** A sheet range. `placeholder`: what the empty field suggests (`A1:C12` in a sheet, `{{Budget:A1:C12}}` in a note). */
		range?: boolean | { placeholder?: string }
		/** The block ids of the note's tables; given (even empty), a table can be picked. */
		tables?: readonly string[]
		/** Rows typed into the chart. Default: offered. */
		rows?: boolean
	}
</script>

<script lang="ts">
	import { setIcon } from 'obsidian'
	import { alphaOf, opacityLevels, parseColor, strokeCss, withAlpha } from '../../shared/colors'
	import type { ColorHost } from '../../shared/color-tabs'
	import { pickerMenu } from '../../shared/visual-picker'
	import { seriesColorSections } from './series-color-picker'
	import Dropdown from '../../ui/Dropdown.svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import type { ChartDataSource, ChartDefinition, ChartType } from './definition'
	import {
		addSeries,
		addTypedColumn,
		addTypedRow,
		canStack,
		chooseSeries,
		dataKind,
		hasAxes,
		removeSeries,
		removeTypedColumn,
		removeTypedRow,
		seriesColors,
		setTypedCell,
		switchDataKind,
		typeChoices,
		typedCellText,
		typedRows,
		updateSeries,
		withAxisTitle,
		withField,
		withSeriesColor,
		withSeriesOpacity,
		type DataKind
	} from './editor-model'
	import { columnName } from '../sheets/address'
	import { holdsWork } from '../../shared/held-work'

	interface Props {
		definition: ChartDefinition
		onChange: (next: ChartDefinition) => void
		columns: readonly string[]
		numericColumns?: readonly number[]
		sources?: ChartEditorSources
		showHeight?: boolean
		colors?: ColorHost
	}

	let { definition, onChange, columns, numericColumns, sources = { range: true, rows: true }, showHeight = false, colors }: Props = $props()

	const uid = $props.id()
	const kind = $derived(dataKind(definition.data))
	const rangePlaceholder = $derived(typeof sources.range === 'object' ? (sources.range.placeholder ?? '{{Budget:A1:C12}}') : '{{Budget:A1:C12}}')
	const kinds = $derived.by(() => {
		const offered: { value: DataKind; label: string }[] = []
		if (sources.range || kind === 'range') offered.push({ value: 'range', label: 'A sheet range' })
		if (sources.tables || kind === 'table') offered.push({ value: 'table', label: 'A table in this note' })
		if (sources.rows !== false || kind === 'rows') offered.push({ value: 'rows', label: 'Values typed here' })
		return offered
	})
	const tableId = $derived('table' in definition.data ? String(definition.data.table) : '')
	const tableOptions = $derived.by(() => {
		const ids = [...(sources.tables ?? [])]
		if (tableId && !ids.includes(tableId)) ids.unshift(tableId)
		return [{ value: '', label: 'Pick a table…' }, ...ids.map((id) => ({ value: id, label: `^${id}` }))]
	})
	const rows = $derived(typedRows(definition))
	const width = $derived(rows ? rows.reduce((most, r) => Math.max(most, r.length), 0) : 0)
	const columnCount = $derived(Math.max(columns.length, width))
	const columnOptions = $derived(Array.from({ length: columnCount }, (_, i) => ({ value: String(i), label: columns[i] ?? `Column ${columnName(i)}` })))
	const pie = $derived(!hasAxes(definition.type))

	/** Typed rows set aside while another kind of data is tried, so switching back keeps them. */
	let setAside: ChartDataSource | undefined = $state.raw()
	$effect(() => holdsWork('typed rows of a chart, set aside', () => setAside !== undefined))

	/** Reports a change. */
	const change = (next: ChartDefinition) => onChange(next)

	function setKind(next: DataKind) {
		if (kind === 'rows') setAside = definition.data
		change(switchDataKind(definition, next, sources.tables ?? [], setAside))
	}

	/** An Obsidian icon drawn into a button. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	/** Opens a series' colour picker under its button (each pick a change, the picker drawn again from the chart as it is then). */
	function openSeriesColors(button: HTMLElement, index: number, host: ColorHost) {
		const rect = button.getBoundingClientRect()
		pickerMenu(`Colour of series ${index + 1}`, () => seriesColorSections(() => definition, index, change, host)).showAtPosition({ x: rect.left, y: rect.bottom }, button.ownerDocument)
	}
</script>

{#snippet typeIcon(type: ChartType)}
	<svg class="oxidian-chart-type-icon" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
		{#if type === 'column'}
			<path d="M4 17V10M10 17V4M16 17V8" stroke-width="3" />
		{:else if type === 'bar'}
			<path d="M3 5h8M3 10h14M3 15h5" stroke-width="3" />
		{:else if type === 'line'}
			<path d="M2.5 15l5-6 4 3 6-7.5" stroke-width="1.8" fill="none" />
		{:else if type === 'area'}
			<path class="is-filled" d="M2.5 17.5V13l5-5.5 4 3 6-6.5v13.5z" />
		{:else if type === 'pie'}
			<circle cx="10" cy="10" r="7.5" stroke-width="1.6" fill="none" />
			<path class="is-filled" d="M10 10V2.5A7.5 7.5 0 0 1 17.1 12.4z" />
		{:else if type === 'doughnut'}
			<circle cx="10" cy="10" r="6" stroke-width="3.2" fill="none" stroke-dasharray="26 4" />
		{:else if type === 'scatter'}
			<circle class="is-filled" cx="5" cy="14" r="1.7" />
			<circle class="is-filled" cx="9" cy="9" r="1.7" />
			<circle class="is-filled" cx="13" cy="12" r="1.7" />
			<circle class="is-filled" cx="15.5" cy="5" r="1.7" />
		{:else}
			<path d="M4.5 17V11M10 17V8M15.5 17V12" stroke-width="3" />
			<path d="M2.5 9l7.5-5 7.5 3" stroke-width="1.6" fill="none" />
		{/if}
	</svg>
{/snippet}

<div class="oxidian-chart-editor">
	<SettingItem name="Chart" heading />
	<div class="oxidian-chart-types" role="radiogroup" aria-label="Chart type">
		{#each typeChoices as choice (choice.value)}
			<button
				type="button"
				class={['oxidian-chart-type', { 'is-on': definition.type === choice.value }]}
				role="radio"
				aria-checked={definition.type === choice.value}
				onclick={() => change({ ...definition, type: choice.value })}
			>
				{@render typeIcon(choice.value)}
				<span>{choice.label}</span>
			</button>
		{/each}
	</div>

	<SettingItem name="Data" heading />
	<SettingItem name="Data from">
		<Dropdown label="Data from" value={kind} options={kinds} onchange={setKind} />
	</SettingItem>
	{#if kind === 'range'}
		<SettingItem name="Range" description={rangePlaceholder.startsWith('{{') ? "A sheet's cells: the note, a colon, then the cells." : "This spreadsheet's cells, such as A1:C12 or 'Sheet 2'!A1:C12."}>
			<TextInput label="Range" placeholder={rangePlaceholder} value={'range' in definition.data ? String(definition.data.range) : ''} onchange={(v) => change({ ...definition, data: { range: v } })} />
		</SettingItem>
	{:else if kind === 'table'}
		<SettingItem
			name="Table"
			description={sources.tables?.length ? 'A table of this note with a block id (^id on the line after it).' : 'No table in this note has a block id yet. Right-click a table and choose "Chart from this table".'}
		>
			<Dropdown label="Table" value={tableId} options={tableOptions} onchange={(v) => change({ ...definition, data: { table: v } })} />
		</SettingItem>
	{:else if rows}
		<div class="oxidian-chart-rows-scroll">
			<table class="oxidian-chart-rows" aria-label="Values">
				<thead>
					<tr>
						<th></th>
						{#each { length: width } as _, c (c)}
							<th scope="col">
								<span>{columnName(c)}</span>
								<button type="button" class="clickable-icon" aria-label={`Remove column ${columnName(c)}`} onclick={() => change(removeTypedColumn(definition, c))} {@attach icon('lucide-x')}></button>
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each rows as row, r (r)}
						<tr>
							<th scope="row">
								<span>{r + 1}</span>
								<button type="button" class="clickable-icon" aria-label={`Remove row ${r + 1}`} onclick={() => change(removeTypedRow(definition, r))} {@attach icon('lucide-x')}></button>
							</th>
							{#each { length: width } as _, c (c)}
								<td>
									<input
										type="text"
										spellcheck="false"
										aria-label={`${columnName(c)}${r + 1}`}
										placeholder={r === 0 && (definition.headers ?? true) ? 'Name' : ''}
										value={typedCellText(row[c])}
										oninput={(e) => change(setTypedCell(definition, r, c, e.currentTarget.value))}
									/>
								</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<div class="oxidian-chart-editor-buttons">
			<button type="button" onclick={() => change(addTypedRow(definition))}>Add row</button>
			<button type="button" onclick={() => change(addTypedColumn(definition))}>Add column</button>
		</div>
		<div class="oxidian-chart-editor-hint">Cells can hold numbers, text, or values such as <code>$rent * 12</code> or <code>{'{{$rent}}'}</code>, as seen just above the chart.</div>
	{/if}
	<SettingItem name="First row is headers" description="Its cells name the series and the labels.">
		<Toggle label="First row is headers" checked={definition.headers ?? true} onchange={(v) => change(withField(definition, 'headers', v, true))} />
	</SettingItem>
	{#if columnOptions.length}
		<SettingItem name={definition.type === 'scatter' ? 'X values' : pie ? 'Slice names' : 'Labels'} description={definition.type === 'scatter' ? 'The column giving each point its place along the bottom.' : 'The column giving the names along the bottom.'}>
			<Dropdown label="Labels column" value={String(definition.x ?? 0)} options={columnOptions} onchange={(v) => change(withField(definition, 'x', Number(v), 0))} />
		</SettingItem>
	{/if}

	<SettingItem name={pie ? 'Values' : 'Series'} heading />
	{#if definition.series?.length}
		<ol class="oxidian-chart-series-list">
			{#each definition.series as s, i (i)}
				<li class="oxidian-chart-series">
					<div class="oxidian-chart-series-row">
						<Dropdown label={`Column of series ${i + 1}`} value={String(s.column)} options={columnOptions} onchange={(v) => change(updateSeries(definition, i, { column: Number(v) }))} />
						<TextInput label={`Name of series ${i + 1}`} placeholder="Name (the column's header)" value={s.name ?? ''} onchange={(v) => change(updateSeries(definition, i, { name: v }))} />
						{#if definition.type === 'combo'}
							<Dropdown
								label={`Draw series ${i + 1} as`}
								value={s.as ?? (i === 0 ? 'column' : 'line')}
								options={[
									{ value: 'column', label: 'Columns' },
									{ value: 'line', label: 'Line' }
								]}
								onchange={(v) => change(updateSeries(definition, i, { as: v }))}
							/>
						{/if}
						<button type="button" class="clickable-icon" aria-label={`Remove series ${i + 1}`} onclick={() => change(removeSeries(definition, i))} {@attach icon('lucide-trash-2')}></button>
					</div>
					<!-- (A pie colours its slices by category, so a series' colour means nothing there.) -->
					{#if !pie && colors}
						{@const host = colors}
						<button type="button" class="oxidian-chart-color-button" aria-haspopup="menu" aria-label={`Colour of series ${i + 1}`} onclick={(e) => openSeriesColors(e.currentTarget, i, host)}>
							{#if s.color}<span class="oxidian-color-swatch" style:color={strokeCss(s.color)}></span>{:else}Automatic{/if}
						</button>
					{:else if !pie}
						{@const base = s.color ? parseColor(s.color).base : undefined}
						<div class="oxidian-chart-swatches" role="radiogroup" aria-label={`Colour of series ${i + 1}`}>
							<button type="button" class={['oxidian-chart-swatch', 'is-auto', { 'is-on': !s.color }]} role="radio" aria-checked={!s.color} aria-label="Automatic" onclick={() => change(withSeriesColor(definition, i, undefined))}>Auto</button>
							{#each seriesColors as color (color)}
								<button type="button" class={['oxidian-chart-swatch', { 'is-on': base === color }]} role="radio" aria-checked={base === color} aria-label={color} onclick={() => change(withSeriesColor(definition, i, color))}>
									<span class="oxidian-color-swatch" style:color={strokeCss(color)}></span>
								</button>
							{/each}
						</div>
						<!-- (An automatic colour has no colour of its own to fade.) -->
						{#if base}
							<div class="oxidian-chart-swatches" role="radiogroup" aria-label={`Opacity of series ${i + 1}`}>
								{#each opacityLevels as alpha (alpha)}
									{@const on = alphaOf(s.color ?? '') === alpha}
									<button type="button" class={['oxidian-chart-swatch', { 'is-on': on }]} role="radio" aria-checked={on} aria-label={`${alpha}% opacity`} style:gap="4px" onclick={() => change(withSeriesOpacity(definition, i, alpha))}>
										<span class="oxidian-color-swatch" style:color={strokeCss(withAlpha(base, alpha))}></span>{alpha}%
									</button>
								{/each}
							</div>
						{/if}
					{/if}
				</li>
			{/each}
		</ol>
		<div class="oxidian-chart-editor-buttons">
			<button type="button" onclick={() => change(addSeries(definition, columnCount, numericColumns))}>Add series</button>
		</div>
	{:else}
		<SettingItem name="Automatic" description={pie ? 'The first column holding numbers gives the slices.' : 'Every column holding numbers is drawn.'}>
			<button type="button" onclick={() => change(chooseSeries(definition, columnCount, numericColumns))} disabled={columnCount === 0}>Choose series…</button>
		</SettingItem>
	{/if}
	{#if canStack(definition.type)}
		<SettingItem name="Stacked" description="Series on top of each other instead of side by side.">
			<Toggle label="Stacked" checked={!!definition.stacked} onchange={(v) => change(withField(definition, 'stacked', v || undefined))} />
		</SettingItem>
	{/if}

	<SettingItem name="Look" heading />
	<SettingItem name="Legend">
		<Dropdown
			label="Legend"
			value={definition.legend ?? 'bottom'}
			options={[
				{ value: 'bottom', label: 'Below' },
				{ value: 'top', label: 'Above' },
				{ value: 'right', label: 'Right' },
				{ value: 'none', label: 'None' }
			]}
			onchange={(v) => change(withField(definition, 'legend', v, 'bottom'))}
		/>
	</SettingItem>
	{#if !pie}
		<SettingItem name="Title along the bottom">
			<TextInput label="Title along the bottom" value={definition.axes?.x ?? ''} onchange={(v) => change(withAxisTitle(definition, 'x', v))} />
		</SettingItem>
		<SettingItem name="Title up the side">
			<TextInput label="Title up the side" value={definition.axes?.y ?? ''} onchange={(v) => change(withAxisTitle(definition, 'y', v))} />
		</SettingItem>
	{/if}
	<SettingItem name="Data labels" description="Each value written beside its bar, point or slice.">
		<Toggle label="Data labels" checked={!!definition.labels} onchange={(v) => change(withField(definition, 'labels', v || undefined))} />
	</SettingItem>
	{#if showHeight}
		<SettingItem name="Height" description="In pixels, at full width; narrower, the chart keeps its shape.">
			<input
				type="number"
				min="80"
				max="2000"
				step="10"
				aria-label="Height"
				placeholder="300"
				value={typeof definition.height === 'number' ? definition.height : ''}
				onchange={(e) => {
					const value = e.currentTarget.valueAsNumber
					change(withField(definition, 'height', Number.isFinite(value) ? Math.min(2000, Math.max(80, Math.round(value))) : undefined, 300))
				}}
			/>
		</SettingItem>
	{/if}

	<SettingItem name="Words" heading />
	<SettingItem name="Title">
		<TextInput label="Title" placeholder="Chart" value={definition.title ?? ''} onchange={(v) => change(withField(definition, 'title', v))} />
	</SettingItem>
	<div class="setting-item oxidian-chart-editor-description">
		<div class="setting-item-info">
			<label class="setting-item-name" for={`${uid}-description`}>Description</label>
			<div class="setting-item-description">A sentence on what the chart shows, for screen readers and search.</div>
		</div>
		<div class="setting-item-control">
			<textarea id={`${uid}-description`} rows="2" value={definition.description ?? ''} oninput={(e) => change(withField(definition, 'description', e.currentTarget.value))}></textarea>
		</div>
	</div>
</div>
