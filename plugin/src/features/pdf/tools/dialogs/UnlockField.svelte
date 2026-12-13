<!--
	The password field of a protected input, shown in place of the tool's fields until it opens.
-->
<script lang="ts">
	import type { InputPdf } from '../session.svelte'

	interface Props {
		input: InputPdf
	}

	let { input }: Props = $props()

	let password = $state('')
	let trying = $state(false)

	/** Tries the typed password; the input says whether it was wrong. */
	async function submit(event: SubmitEvent) {
		event.preventDefault()
		if (!password || trying) return
		trying = true
		try {
			const opened = await input.unlock(password)
			// The owner password was typed: the field now asks for the other one.
			if (!opened && !input.wrong) password = ''
		} finally {
			trying = false
		}
	}
</script>

<form class="oxidian-pdf-tool-unlock" onsubmit={submit}>
	<p>{input.prompt}</p>
	<!-- svelte-ignore a11y_autofocus -->
	<input type="password" autocomplete="off" aria-label="Password" bind:value={password} autofocus />
	<button type="submit" class="mod-cta" disabled={!password || trying}>Open</button>
</form>
