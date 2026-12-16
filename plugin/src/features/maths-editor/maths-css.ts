/*
	──────────────────────────────
	   The maths editor's own look
	──────────────────────────────
	A formula in Live Preview, drawn statically or as a MathLive field (`features/maths-editor`). Inline
	maths sits on the text's baseline at the text's size and makes only its own line taller; display
	maths is centred. Put into each window's document with the fonts, on first use (`ensureStyle`), so
	`styles.css` doesn't carry it and nothing is parsed while no maths is shown.

	→ GOTCHA: a field draws inside its shadow root; only its custom properties and `::part`s reach in.
	  Rules on the `math-field` element itself win over MathLive's `:host` rules (a bordered, white field).
	→ NOTE: the size and baseline match with Obsidian's text is an open question checked in Obsidian
	  (`Docs/Maths editor (design).md`); happy-dom has no layout.
	→ NOTE: the LaTeX entry dropdown (`latex-dropdown.ts`) is drawn with Obsidian's suggester classes,
	  which the theme styles; only its picture column, its place on the screen and the muted boxes of a
	  row's picture are set here.
*/

/** The editor's rules. */
export const mathsEditorCss = `
.oxidian-maths {
	--primary-color: var(--interactive-accent);
	--caret-color: var(--text-normal);
	--selection-background-color: var(--text-selection);
	--selection-color: var(--text-normal);
	--contains-highlight-background-color: transparent;
	--placeholder-color: var(--text-faint);
	--placeholder-opacity: 1;
	cursor: text;
}
/* A drawn formula's label is what a screen reader hears ("half"); Obsidian would show it as a tooltip on hover. */
.oxidian-maths > [role='math'] {
	--no-tooltip: true;
}
.oxidian-maths math-field {
	display: inline-block;
	vertical-align: baseline;
	padding: 0;
	border: none;
	background: transparent;
	color: inherit;
	font-size: inherit;
	min-width: 0.5em;
	outline: none;
}
.oxidian-maths.is-display {
	display: block;
	text-align: center;
}
.oxidian-maths.is-display math-field {
	display: block;
}
.oxidian-maths math-field::part(virtual-keyboard-toggle),
.oxidian-maths math-field::part(menu-toggle) {
	display: none;
}
.oxidian-maths math-field:focus-within {
	background-color: var(--background-modifier-hover);
	border-radius: var(--radius-s);
}
.oxidian-maths.is-selected {
	background-color: var(--text-selection);
}
.oxidian-maths-popover {
	position: fixed;
	z-index: var(--layer-popover);
	max-width: min(40em, 90vw);
	padding: var(--size-4-2) var(--size-4-3);
	background-color: var(--background-primary);
	border: var(--border-width) solid var(--background-modifier-border);
	border-radius: var(--radius-m);
	box-shadow: var(--shadow-s);
	font-size: var(--font-text-size);
}
.oxidian-maths-popover math-field:focus-within {
	background-color: transparent;
}
.suggestion-container.oxidian-latex-suggest {
	position: fixed;
	min-width: 280px;
}
.oxidian-latex-suggest .suggestion-icon {
	min-width: 2.5em;
	justify-content: center;
	margin-inline-end: var(--size-4-2);
	font-size: calc(var(--font-text-size) * 1.2);
}
.oxidian-latex-suggest .suggestion-aux {
	margin-inline-start: var(--size-4-3);
}
.oxidian-maths-box {
	color: var(--text-muted);
}
`
