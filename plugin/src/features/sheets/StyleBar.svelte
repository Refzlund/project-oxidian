<!--
	The style bar: the round button at the bottom right, as in notes and drawings, opening a row of
	cell styles to its left (`.oxidian-format-bar`). Closed, it shows what is on at the active cell.
	Draws only; every button runs an action from `commands.ts` or opens a menu from `style-menus.ts`.
-->
<script lang="ts">
	import { onDestroy } from 'svelte'
	import { changeDecimals, selectionHasMerge, toggleMerge, toggleStyle, setStyleOn, setNumberFormat, setBordersOn } from './commands'
	import { toggleFormatPainter } from './cleanup-commands'
	import { painterOf } from './format-painter.svelte'
	import type { SheetSession } from './session.svelte'
	import { activeFormat, activeLook, activeStyle, alignMenu, bordersMenu, colorMenu, formatMenu } from './style-menus'
	import { icon, uniqueId } from './attachments'
	import { fillCss, strokeCss } from '../../shared/colors'
	import { StyleMenus, type StyleButton } from '../../shared/style-menu'

	let { session }: { session: SheetSession } = $props()

	let open = $state(false)
	const labelId = uniqueId('style')
	const menus = new StyleMenus(() => session.options.menusOnHover)
	onDestroy(() => menus.close())
	const styleButton = (spec: StyleButton) => (el: HTMLElement) => menus.attach(el, spec)

	const style = $derived.by(() => {
		void session.spreadsheet
		return activeStyle(session)
	})
	const format = $derived.by(() => {
		void session.spreadsheet
		return activeFormat(session)
	})
	// (Bold, italic, strikethrough and highlight show on for Markdown round the input or for the cell style.)
	const look = $derived.by(() => {
		void session.spreadsheet
		return activeLook(session)
	})
	const merged = $derived.by(() => {
		void session.spreadsheet
		void session.selection
		return selectionHasMerge(session)
	})
	const toggles = $derived([
		{ key: 'bold', label: 'Bold (Ctrl/Cmd+B)', glyph: 'lucide-bold', on: !!look.bold },
		{ key: 'italic', label: 'Italic (Ctrl/Cmd+I)', glyph: 'lucide-italic', on: !!look.italic },
		{ key: 'underline', label: 'Underline (Ctrl/Cmd+U)', glyph: 'lucide-underline', on: !!look.underline },
		{ key: 'strike', label: 'Strikethrough (Alt+Shift+5)', glyph: 'lucide-strikethrough', on: !!look.strike },
		{ key: 'highlight', label: 'Highlight', glyph: 'lucide-highlighter', on: look.highlight }
	] as const)
	const anyActive = $derived(toggles.some((t) => t.on) || !!style.color || !!style.fill || !!style.align || !!style.valign || !!style.wrap || !!style.border || !!format || merged)
	const noTooltip = $derived(session.options.menusOnHover ? 'true' : null)
	const painter = $derived(painterOf(session))
	const painting = $derived(painter.mode !== 'off')
</script>

<div class={['oxidian-format-bar', 'oxidian-sheet-style-bar', { 'is-open': open, 'has-active': !open && session.options.showActiveStyle && anyActive }]}>
	<span id={labelId} class="oxidian-sheet-sr-only" aria-hidden="true">Cell style</span>
	<div class="oxidian-format-items" role="toolbar" aria-labelledby={labelId}>
		<!-- One click paints the next selection; a double-click keeps painting until Escape (the second click of it turns the first off). -->
		<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': painting }]} aria-label={painter.mode === 'keep' ? 'Painting format until Escape' : 'Paint format (double-click to keep painting)'} aria-pressed={painting} ondblclick={() => toggleFormatPainter(session, true)} {@attach styleButton({ run: () => toggleFormatPainter(session, false) })} {@attach icon('lucide-paintbrush-vertical')}></button>
		<span class="oxidian-format-separator"></span>
		{#each toggles as toggle (toggle.key)}
			<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': toggle.on }]} aria-label={toggle.label} aria-pressed={toggle.on} {@attach styleButton({ run: () => toggleStyle(session, toggle.key) })} {@attach icon(toggle.glyph)}></button>
		{/each}
		<span class="oxidian-format-separator"></span>
		<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': !!style.color }]} style:--no-tooltip={noTooltip} aria-label="Text colour" {@attach styleButton({ menu: () => colorMenu(session, 'color'), clear: () => setStyleOn(session, { color: undefined }) })}>
			<span {@attach icon('lucide-baseline')}></span>
			<span class="oxidian-format-color" style:--oxidian-format-color={strokeCss(style.color)}></span>
		</button>
		<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': !!style.fill }]} style:--no-tooltip={noTooltip} aria-label="Fill" {@attach styleButton({ menu: () => colorMenu(session, 'fill'), clear: () => setStyleOn(session, { fill: undefined }) })}>
			<span {@attach icon('lucide-paint-bucket')}></span>
			<span class="oxidian-format-color" style:--oxidian-format-color={style.fill ? fillCss(style.fill) : 'transparent'}></span>
		</button>
		<span class="oxidian-format-separator"></span>
		{#key style.align}
			<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': !!style.align || !!style.valign }]} style:--no-tooltip={noTooltip} aria-label="Align" {@attach styleButton({ menu: () => alignMenu(session), clear: () => setStyleOn(session, { align: undefined, valign: undefined }) })} {@attach icon(`lucide-align-${style.align ?? 'left'}`)}></button>
		{/key}
		<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': !!style.wrap }]} aria-label="Wrap text" aria-pressed={!!style.wrap} {@attach styleButton({ run: () => toggleStyle(session, 'wrap') })} {@attach icon('lucide-wrap-text')}></button>
		<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': !!style.border }]} style:--no-tooltip={noTooltip} aria-label="Borders" {@attach styleButton({ menu: () => bordersMenu(session), clear: () => setBordersOn(session, 'none') })} {@attach icon('lucide-table-2')}></button>
		<span class="oxidian-format-separator"></span>
		<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': !!format }]} style:--no-tooltip={noTooltip} aria-label="Number format" {@attach styleButton({ menu: () => formatMenu(session), clear: () => setNumberFormat(session, undefined) })} {@attach icon('lucide-hash')}></button>
		<button type="button" class={['oxidian-format-item', 'clickable-icon']} aria-label="Fewer decimals" {@attach styleButton({ run: () => changeDecimals(session, -1) })} {@attach icon('lucide-decimals-arrow-left')}></button>
		<button type="button" class={['oxidian-format-item', 'clickable-icon']} aria-label="More decimals" {@attach styleButton({ run: () => changeDecimals(session, 1) })} {@attach icon('lucide-decimals-arrow-right')}></button>
		<span class="oxidian-format-separator"></span>
		<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': merged }]} aria-label={merged ? 'Unmerge cells' : 'Merge cells'} aria-pressed={merged} {@attach styleButton({ run: () => toggleMerge(session) })} {@attach icon('lucide-table-cells-merge')}></button>
	</div>
	<button type="button" class="oxidian-format-toggle clickable-icon" aria-label="Style" aria-expanded={open} {@attach styleButton({ run: () => (open = !open) })} {@attach icon('lucide-palette')}></button>
</div>
