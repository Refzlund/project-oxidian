/*
	The palette's look, put into each window's document by the feature (`mathlive-runtime.ts`'s
	`ensureStyle`), not `styles.css`.

	→ KEY: the button reuses the formatting button's look and place (`.oxidian-format-bar`,
	  `.oxidian-format-toggle` in `styles.css`: the column at the bottom right, lifted above the status bar
	  or a phone's navigation bar by `--oxidian-format-bar-lift`), and stands rows above it. How many rows
	  is read from the editor's own children with `:has()`, so the formatting files need nothing:
	  0 when the formatting button is hidden (the palette takes its place), 1 above it, 2 while the table
	  bar or the image bar takes the row above it.
	→ KEY: in a drawing the button tops the drawing's own column (`drawingPaletteRowRules`), and in a
	  sheet's view it stands one row above the style button (`.oxidian-sheet-style-bar`, at 48 px). The
	  numbers are the ones `styles.css` places those bars with.
	→ NOTE: while the phone's maths keyboard shows, the body has `oxidian-maths-keyboard-shown`
	  (`phone-keyboard.ts`), and the button hides.
*/

/** The class of the palette button's bar on an editor. */
export const paletteBarClass = 'oxidian-maths-palette-bar'

/** The class of the palette's popover. */
export const palettePopoverClass = 'oxidian-maths-palette'

/** The body's class while MathLive's maths keyboard shows (set by `phone-keyboard.ts`). */
export const keyboardShownClass = 'oxidian-maths-keyboard-shown'

/** The formatting button's bar, and the bars that take the row above it (`styles.css`). */
const formattingButton = '.oxidian-format-bar:not(.oxidian-table-bar):not(.oxidian-image-bar):not(.oxidian-maths-palette-bar):not(.is-hidden)'
const rowAbove = ':is(.oxidian-table-bar, .oxidian-image-bar):not(.is-hidden)'

/** The palette button while the phone's maths keyboard shows, when it hides. */
export const hiddenUnderKeyboard = `body.${keyboardShownClass} .${paletteBarClass}`

/** The class of a palette button standing on a drawing (`palette-button.ts`). */
export const drawingBarClass = 'oxidian-maths-palette-on-drawing'

/**
 * A note's palette button while a drawing in the note has its own shown (the drawing has the focus), when it
 * hides: a pick from the note's would go to the note's cursor, not to the text. (By the drawing button's own
 * class: happy-dom, the tests' page, reads a combinator inside `:has()` wrong.)
 */
export const hiddenForDrawing = `.cm-editor:has(.${drawingBarClass}:not(.is-hidden)) > .${paletteBarClass}`

/**
 * How many rows above the formatting button's place the palette button stands, by what its editor shows
 * (none matching: 0, the button takes the formatting button's place). A later rule wins.
 */
export const paletteRowRules: readonly { when: string; rows: number }[] = [
	{ when: `.cm-editor:has(> ${formattingButton}) > .${paletteBarClass}`, rows: 1 },
	{ when: `.cm-editor:has(> ${formattingButton}):has(> ${rowAbove}) > .${paletteBarClass}`, rows: 2 }
]

/**
 * In a drawing, the button stands on the drawing's element, on top of its bottom-right column (`styles.css`:
 * the style button, then the text bar while a text is edited or selected, the table bar and the table's
 * style bar while a table is): this many rows above the style button (none matching: right above it). A
 * later rule wins. With no style button either (nothing selected, the select tool: `drawingStyleRowRule`),
 * it takes the style button's place, at the drawing's bottom.
 */
export const drawingPaletteRowRules: readonly { when: string; rows: number }[] = [
	{ when: `.oxidian-drawing-editor:has(> .oxidian-drawing-text-bar) > .${paletteBarClass}`, rows: 1 },
	{ when: `.oxidian-drawing-editor:has(> .oxidian-drawing-table-bar) > .${paletteBarClass}`, rows: 2 },
	// (Any table style bar shown in the drawing: `styles.css` places every one in that row. Not written as
	// `:has(> host .bar:not(…))`, which happy-dom, the tests' page, reads wrong.)
	{ when: `.oxidian-drawing-editor:has(.oxidian-table-style-bar:not(.is-hidden)) > .${paletteBarClass}`, rows: 3 }
]

/**
 * The style button's row in a drawing, which the palette button stands above while the style button shows
 * (`Drawing.svelte` draws it only with something to style: a selection, or a drawing tool).
 */
export const drawingStyleRowRule = `.oxidian-drawing-editor:has(> .oxidian-drawing-style-bar) > .${paletteBarClass}`

/** The palette's stylesheet. */
export const paletteCss = `
.oxidian-format-bar.${paletteBarClass} {
	--oxidian-palette-rows: 0;
	bottom: calc(var(--size-4-4) + var(--oxidian-format-bar-lift, 0px) + var(--oxidian-palette-rows) * (var(--size-4-10, 40px) + var(--size-4-2)));
}
${paletteRowRules.map(({ when, rows }) => `${when} {\n\t--oxidian-palette-rows: ${rows};\n}`).join('\n')}
.${paletteBarClass}.is-open .oxidian-format-toggle {
	color: var(--interactive-accent);
}
${hiddenUnderKeyboard} {
	display: none;
}
${hiddenForDrawing} {
	display: none;
}

.oxidian-drawing-editor > .oxidian-format-bar.${paletteBarClass} {
	--oxidian-drawing-style-row: 48px;
	--oxidian-palette-style-rows: 0;
	--oxidian-palette-rows: 0;
	--oxidian-palette-style-open: 0px;
	right: var(--oxidian-drawing-inset);
	bottom: calc(var(--oxidian-drawing-bottom) + var(--oxidian-palette-style-rows) * var(--oxidian-drawing-style-row) + var(--oxidian-palette-rows) * 48px + var(--oxidian-palette-style-open));
	z-index: 3;
}
${drawingStyleRowRule} {
	--oxidian-palette-style-rows: 1;
}
${drawingPaletteRowRules.map(({ when, rows }) => `${when} {\n\t--oxidian-palette-rows: ${rows};\n}`).join('\n')}
.oxidian-drawing-editor:has(.oxidian-drawing-style-bar.is-above:is(.is-open, .has-active)) > .${paletteBarClass} {
	--oxidian-palette-style-open: 52px;
}
@container (max-width: 480px) {
	.oxidian-drawing-editor > .oxidian-format-bar.${paletteBarClass} {
		--oxidian-drawing-style-row: 104px;
	}
}
.oxidian-drawing-editor > .${palettePopoverClass} {
	right: var(--oxidian-drawing-inset);
}

.oxidian-sheet > .oxidian-format-bar.${paletteBarClass} {
	right: 12px;
	bottom: 96px;
	z-index: 15;
}
body:not(.is-mobile):not(.oxidian-hides-status-bar) .oxidian-sheet > .oxidian-format-bar.${paletteBarClass} {
	bottom: calc(96px + var(--size-4-6));
}
.oxidian-sheet > .${palettePopoverClass} {
	right: 12px;
}

.${palettePopoverClass} {
	position: absolute;
	right: var(--size-4-4);
	z-index: var(--layer-popover, 30);
	display: flex;
	flex-direction: column;
	gap: var(--size-4-2);
	width: min(22rem, calc(100% - 2 * var(--size-4-4)));
	max-height: min(26rem, 60%);
	padding: var(--size-4-2);
	background-color: var(--background-primary);
	border: 1px solid var(--background-modifier-border);
	border-radius: var(--radius-m);
	box-shadow: var(--shadow-l);
}
.${palettePopoverClass} input[type='search'] {
	width: 100%;
}
.${palettePopoverClass} .oxidian-palette-groups {
	overflow-y: auto;
	/* Room for an item's focus ring, which the scrolling would cut off at the edges. */
	padding: 2px;
}
.${palettePopoverClass} .oxidian-palette-group-name {
	margin: var(--size-4-2) 0 var(--size-4-1);
	font-size: var(--font-ui-smaller);
	color: var(--text-muted);
}
.${palettePopoverClass} .oxidian-palette-items {
	display: flex;
	flex-wrap: wrap;
	gap: var(--size-4-1);
}
.${palettePopoverClass} .oxidian-palette-item {
	min-width: 2.75rem;
	width: auto;
	min-height: 2.75rem;
	height: auto;
	padding: var(--size-2-1) var(--size-4-2);
	color: var(--text-normal);
	font-size: var(--font-ui-small);
}
.${palettePopoverClass} .oxidian-palette-rows {
	display: flex;
	flex-direction: column;
	gap: var(--size-2-1);
}
.${palettePopoverClass} .oxidian-palette-row {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--size-2-1);
	width: 100%;
	height: auto;
	padding: var(--size-4-1) var(--size-4-2);
	text-align: start;
	white-space: normal;
	background-color: transparent;
	box-shadow: none;
	border-radius: var(--radius-s);
	color: var(--text-normal);
	cursor: var(--cursor);
}
.${palettePopoverClass} .oxidian-palette-row:hover {
	background-color: var(--background-modifier-hover);
}
.${palettePopoverClass} .oxidian-palette-row-call {
	font-family: var(--font-monospace);
	font-size: var(--font-ui-small);
	overflow-wrap: anywhere;
}
.${palettePopoverClass} .oxidian-palette-row-name {
	font-weight: var(--font-semibold);
}
.${palettePopoverClass} .oxidian-palette-row-args,
.${palettePopoverClass} .oxidian-palette-row-description {
	color: var(--text-muted);
}
.${palettePopoverClass} .oxidian-palette-row-description {
	font-size: var(--font-ui-smaller);
}
.${palettePopoverClass} [data-palette-item]:focus-visible {
	outline: none;
	box-shadow: 0 0 0 2px var(--background-modifier-border-focus);
}
.${palettePopoverClass} .oxidian-palette-empty {
	color: var(--text-muted);
}
`
