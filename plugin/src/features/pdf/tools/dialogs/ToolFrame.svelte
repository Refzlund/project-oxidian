<!--
	The frame every tool dialog shares: the input files, a password field while one is locked, the
	tool's own fields (once every input is open), notes, the run's progress or error, and the buttons.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'
	import { formatSize } from '../options'
	import { limitsNote, type FrameAction, type InputPdf, type PreviewHolder, type ToolRun } from '../session.svelte'
	import UnlockField from './UnlockField.svelte'

	interface Props {
		inputs: InputPdf[]
		run: ToolRun
		/** Sentences the person should read before acting (what will happen, why something isn't offered). */
		notes?: string[]
		actions: FrameAction[]
		/** The first input's preview, opened here once that input is unlocked. */
		preview?: PreviewHolder
		children?: Snippet
	}

	let { inputs, run, notes = [], actions, preview, children }: Props = $props()

	const locked = $derived(inputs.find((input) => input.locked))
	/** The tool's own notes, then what any input's protection means for the result. */
	const allNotes = $derived([...notes, ...inputs.map(limitsNote).filter((note): note is string => note !== null)])

	$effect(() => {
		const first = inputs[0]
		if (!preview || !first || first.locked) return
		// Not through `run`: opening the preview mustn't block (or be blocked by) the dialog's own checks.
		preview.open(first).catch((error: unknown) => {
			console.error(`[Oxidian] PDF tools: ${first.file.name} couldn’t be shown`, error)
			run.error = `${first.file.name} couldn’t be shown: ${error instanceof Error ? error.message : String(error)}`
		})
	})
</script>

<div class="oxidian-pdf-tool">
	{#if inputs.length}
		<ul class="oxidian-pdf-tool-inputs">
			{#each inputs as input (input.file.path)}
				<li>
					<span class="oxidian-pdf-tool-file">{input.file.name}</span>
					<span class="oxidian-pdf-tool-meta">
						{formatSize(input.bytes.length)}{input.pages ? ` · ${input.pages} ${input.pages === 1 ? 'page' : 'pages'}` : ''}{input.encryption.encrypted ? ' · protected' : ''}
					</span>
				</li>
			{/each}
		</ul>
	{/if}

	{#if locked}
		<UnlockField input={locked} />
	{:else}
		{@render children?.()}
	{/if}

	{#each allNotes as note (note)}
		<p class="oxidian-pdf-tool-note">{note}</p>
	{/each}
	{#if run.error}
		<p class="oxidian-pdf-tool-error" role="alert">{run.error}</p>
	{/if}
	{#if run.busy}
		<p class="oxidian-pdf-tool-progress" aria-live="polite">{run.progress || 'Working…'}</p>
	{/if}

	<div class="modal-button-container">
		{#each actions as action (action.label)}
			<button class={{ 'mod-cta': action.cta, 'mod-warning': action.warning }} disabled={run.busy || !!locked || action.disabled} onclick={action.onclick}>{action.label}</button>
		{/each}
	</div>
</div>
