/*
	The palette's look, put into each window's document by the feature (`mathlive-runtime.ts`'s
	`ensureStyle`), not `styles.css`.

	→ KEY: the button reuses the formatting button's look and place (`.oxidian-format-bar`,
	  `.oxidian-format-toggle` in `styles.css`: the column at the bottom right, lifted above the status bar
	  or a phone's navigation bar by `--oxidian-format-bar-lift`), and stands rows above it. How many rows
	  is read from the editor's own children with `:has()`, so the formatting files need nothing:
	  0 when the formatting button is hidden (the palette takes its place), 1 above it, 2 while the table
	  bar or the image bar takes the row above it.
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

/**
 * How many rows above the formatting button's place the palette button stands, by what its editor shows
 * (none matching: 0, the button takes the formatting button's place). A later rule wins.
 */
export const paletteRowRules: readonly { when: string; rows: number }[] = [
	{ when: `.cm-editor:has(> ${formattingButton}) > .${paletteBarClass}`, rows: 1 },
	{ when: `.cm-editor:has(> ${formattingButton}):has(> ${rowAbove}) > .${paletteBarClass}`, rows: 2 }
]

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
}
.${palettePopoverClass} .oxidian-palette-group-name {
	margin: var(--size-4-2) 0 var(--size-4-1);
	font-size: var(--font-ui-smaller);
	color: var(--text-muted);
}
.${palettePopoverClass} .oxidian-palette-items {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(2.75rem, 1fr));
	gap: var(--size-4-1);
}
.${palettePopoverClass} .oxidian-palette-item {
	height: 2.75rem;
	padding: 0;
	overflow: hidden;
	font-size: var(--font-ui-small);
}
.${palettePopoverClass} .oxidian-palette-empty {
	color: var(--text-muted);
}
`
