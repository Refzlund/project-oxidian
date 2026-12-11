<!--
	Phones' keyboards have no Tab or arrow keys: while a cell is being typed in, a row above the keyboard
	(like Obsidian's own mobile toolbar) has Tab, the arrows, `=` and Done. Draws only.
-->
<script lang="ts">
	import { insertText, type GridInput } from './grid-input'
	import type { Direction } from './selection'
	import { icon, uniqueId } from './attachments'

	let { input }: { input: GridInput } = $props()

	const session = $derived(input.session)
	const labelId = uniqueId('keys')

	/** The textarea being typed in (the keys keep its focus). */
	const field = () => document.activeElement instanceof HTMLTextAreaElement ? document.activeElement : null

	function arrow(direction: Direction) {
		if (session.isPointing()) session.pickStep(direction, false)
		else {
			session.commitEdit(direction)
			input.view.reveal(session.selection.active)
		}
	}

	const keys: { label: string; glyph?: string; run: () => void }[] = [
		{
			label: 'Tab',
			glyph: 'lucide-arrow-right-to-line',
			run: () => {
				session.commitEdit('tab')
				input.view.reveal(session.selection.active)
			}
		},
		{ label: 'Left', glyph: 'lucide-arrow-left', run: () => arrow('left') },
		{ label: 'Up', glyph: 'lucide-arrow-up', run: () => arrow('up') },
		{ label: 'Down', glyph: 'lucide-arrow-down', run: () => arrow('down') },
		{ label: 'Right', glyph: 'lucide-arrow-right', run: () => arrow('right') },
		{ label: '=', run: () => insertText(field(), '=', session) }
	]
</script>

<span id={labelId} class="oxidian-sheet-sr-only" aria-hidden="true">Cell keys</span>
<div class="oxidian-sheet-mobile-keys" role="toolbar" aria-labelledby={labelId}>
	{#each keys as key (key.label)}
		<button type="button" class="clickable-icon" aria-label={key.label} onpointerdown={(e) => e.preventDefault()} onclick={key.run}>
			{#if key.glyph}<span {@attach icon(key.glyph)}></span>{:else}{key.label}{/if}
		</button>
	{/each}
	<button type="button" class="mod-cta oxidian-sheet-done" onpointerdown={(e) => e.preventDefault()} onclick={() => session.commitEdit(null)}>Done</button>
</div>
