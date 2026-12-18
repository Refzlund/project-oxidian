<!--
	An entry's title as the views show it: its Style rules' icons and text first (@oxidian/calendar views/style-rules.ts), then
	the title. Icons are emojis (a flag) or Obsidian icon ids, drawn as the drawing tool's icons are.
-->
<script lang="ts">
	import { drawIcon } from '../../drawings/icon-picker'
	import type { EntryStyle } from '@oxidian/calendar'

	interface Props {
		/** The title text as the view words it ("(No title)", "Handwriting", …). */
		text: string
		style?: EntryStyle | null
	}

	let { text, style = null }: Props = $props()
</script>

{#if style}{#each style.icons as icon, i (i)}<span class="oxc-entry-icon" aria-hidden="true"><span class="oxc-entry-glyph" {@attach (el) => drawIcon(el, icon)}></span></span>{/each}{style.prefix}{/if}{text}

<style>
	/*
		The box is as tall as the title's line (`1lh` with the line height it inherits) and centres the
		glyph in it: a flag is an emoji, which as text would sit on the baseline like a letter, so it is
		set in its own 1em-high box (`line-height: 1`) and that box centred. An Obsidian icon is the same size.
	*/
	.oxc-entry-icon {
		display: inline-flex;
		align-items: center;
		height: 1lh;
		vertical-align: top;
		/* The first version's 0.25em, plus the 2px Arthur asked for (2026-12-16). */
		margin-right: calc(0.25em + 2px);
		--icon-size: 1em;
	}
	.oxc-entry-glyph {
		display: flex;
		align-items: center;
		line-height: 1;
	}
	.oxc-entry-icon :global(svg) {
		width: 1em;
		height: 1em;
	}
</style>
