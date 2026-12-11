<!--
	Help under a formula field while typing: the notes matching a `[[link` being typed, what a `{{…` being
	typed can hold (with values), the named ranges, named cells and functions starting with the name being
	typed (functions with their signature and what they do), the SUM, AVERAGE and COUNT offered under a
	bare `=`, or the argument the caret is in.
	Draws only.
-->
<script lang="ts">
	import type { AssistEntry, EditorAssist } from './editor-assist.svelte'
	import type { BraceSuggestion } from '../variables/brace-suggest'
	import { uniqueId } from './attachments'

	let {
		assist,
		choose,
		chooseLink,
		chooseBrace,
		chooseEntry
	}: {
		assist: EditorAssist
		choose: (name: string) => void
		chooseLink: (linktext: string) => void
		chooseBrace: (entry: BraceSuggestion) => void
		/** A named range, named cell or offered formula picked with the pointer. */
		chooseEntry: (entry: AssistEntry) => void
	} = $props()

	const labelId = uniqueId('functions')
	const suggestions = $derived(assist.suggestions)
	const hint = $derived(assist.hint)
	const chosen = $derived(assist.chosen)
	const links = $derived(assist.links)
	const chosenLink = $derived(assist.chosenLink)
	const notesId = uniqueId('notes')
	const braces = $derived(assist.braces)
	const chosenBrace = $derived(assist.chosenBrace)
	const bracesId = uniqueId('braces')
	const entries = $derived(assist.entries)
	const chosenEntry = $derived(assist.chosenEntry)
</script>

{#if links.length}
	<span id={notesId} class="oxidian-sheet-sr-only" aria-hidden="true">Notes</span>
	<div class="oxidian-sheet-assist" role="listbox" aria-labelledby={notesId}>
		{#each links as link, i (link.path)}
			<!-- svelte-ignore a11y_click_events_have_key_events (Up, Down and Tab choose from the field) -->
			<div
				class={['oxidian-sheet-suggestion', { 'is-selected': link === chosenLink }]}
				role="option"
				aria-selected={link === chosenLink}
				tabindex="-1"
				onpointerenter={() => assist.highlight(i)}
				onpointerdown={(e) => e.preventDefault()}
				onclick={() => chooseLink(link.linktext)}
			>
				<div class="oxidian-sheet-suggestion-name">{link.basename}</div>
				<!-- (Where it is, when the folder or file type says more than the name.) -->
				{#if link.path !== `${link.basename}.md`}
					<div class="oxidian-sheet-suggestion-description">{link.path}</div>
				{/if}
			</div>
		{/each}
	</div>
{:else if braces.length}
	<span id={bracesId} class="oxidian-sheet-sr-only" aria-hidden="true">Variables and properties</span>
	<div class="oxidian-sheet-assist" role="listbox" aria-labelledby={bracesId}>
		{#each braces as entry, i (entry.kind + entry.insert)}
			<!-- svelte-ignore a11y_click_events_have_key_events (Up, Down and Tab choose from the field) -->
			<div
				class={['oxidian-sheet-suggestion', 'is-brace', { 'is-selected': entry === chosenBrace }]}
				role="option"
				aria-selected={entry === chosenBrace}
				tabindex="-1"
				onpointerenter={() => assist.highlight(i)}
				onpointerdown={(e) => e.preventDefault()}
				onclick={() => chooseBrace(entry)}
			>
				<span class="oxidian-sheet-brace-label">{entry.label}</span>
				<span class="oxidian-sheet-brace-detail">{entry.detail}</span>
			</div>
		{/each}
	</div>
{:else if entries.length || suggestions.length}
	<span id={labelId} class="oxidian-sheet-sr-only" aria-hidden="true">Functions</span>
	<div class="oxidian-sheet-assist" role="listbox" aria-labelledby={labelId}>
		{#each entries as entry, i (entry.key)}
			<!-- svelte-ignore a11y_click_events_have_key_events (Up, Down and Tab choose from the field) -->
			<div
				class={['oxidian-sheet-suggestion', 'is-brace', { 'is-selected': entry === chosenEntry }]}
				role="option"
				aria-selected={entry === chosenEntry}
				tabindex="-1"
				data-assist-entry={entry.kind}
				onpointerenter={() => assist.highlight(i)}
				onpointerdown={(e) => e.preventDefault()}
				onclick={() => chooseEntry(entry)}
			>
				<span class="oxidian-sheet-brace-label">{entry.label}</span>
				<span class="oxidian-sheet-brace-detail">{entry.detail}</span>
			</div>
		{/each}
		{#each suggestions as fn, i (fn.name)}
			<!-- svelte-ignore a11y_click_events_have_key_events (Up, Down and Tab choose from the field) -->
			<div
				class={['oxidian-sheet-suggestion', { 'is-selected': fn === chosen }]}
				role="option"
				aria-selected={fn === chosen}
				tabindex="-1"
				onpointerenter={() => assist.highlight(entries.length + i)}
				onpointerdown={(e) => e.preventDefault()}
				onclick={() => choose(fn.name)}
			>
				<div class="oxidian-sheet-suggestion-name">{fn.signature}</div>
				{#if fn === chosen}
					<div class="oxidian-sheet-suggestion-description">{fn.description}</div>
				{/if}
			</div>
		{/each}
	</div>
{:else if hint}
	<!-- Obsidian's own argument hint (`cm-tooltip-docstring`, from the Bases formula editor), styled by its app.css. -->
	<div class="oxidian-sheet-assist is-hint cm-tooltip cm-tooltip-docstring" role="note">
		<div>
			{hint.name}(<!--
			-->{#each hint.args as arg, i (i)}{#if i > 0}{', '}{/if}<span class={{ active: i === hint.current }}>{arg}</span>{/each})
		</div>
		<div class="oxidian-sheet-hint-description">{hint.description}</div>
	</div>
{/if}
