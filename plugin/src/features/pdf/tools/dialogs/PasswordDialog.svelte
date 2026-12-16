<!--
	*Password*: add an open password (and optionally an owner password with limits) with AES-256, or remove
	the known one. Writes a new file with the companion note copied; the original keeps what it had.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import Toggle from '../../../../ui/Toggle.svelte'
	import { addPasswordAction, removePasswordAction } from '../actions'
	import { PasswordForm } from '../forms.svelte'
	import { ToolRun, type InputPdf } from '../session.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		finish: (done: true | null) => void
	}

	let { app, input, finish }: Props = $props()

	const form = new PasswordForm()
	const run = new ToolRun()
	// A protected PDF most likely comes here to lose its password; an open one, to get one.
	// svelte-ignore state_referenced_locally
	form.mode = input.encryption.encrypted ? 'remove' : 'add'

	const notes = $derived.by(() => {
		if (form.mode === 'remove') return ['The copy opens without a password and has no limits. The original keeps its password.']
		const out = ['The copy is encrypted with AES-256 and opens only with the password, in any reader.']
		if (!form.owner) out.push('Without an owner password, whoever opens it may print, copy and change it.')
		if (input.encryption.encrypted) out.push('Its current password is replaced by the new one in the copy.')
		return out
	})

	async function save() {
		if (form.mode === 'remove') {
			if (await run.run(`removing the password of ${input.file.name}`, () => removePasswordAction(app, input))) finish(true)
			return
		}
		const read = form.read
		if (read.error !== undefined) return
		const permissions = { printing: form.printing ? ('highResolution' as const) : (false as const), copying: form.copying, modifying: form.modifying, annotating: form.annotating }
		const done = await run.run(`adding a password to ${input.file.name}`, () => addPasswordAction(app, input, { ...read.value, ...(read.value.ownerPassword ? { permissions } : {}) }))
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	{notes}
	actions={[
		{ label: form.mode === 'add' ? 'Save protected copy' : 'Save without password', cta: true, disabled: form.mode === 'add' && form.read.error !== undefined, onclick: () => void save() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<SettingItem name="Password">
		<Dropdown
			label="Password"
			value={form.mode}
			options={input.encryption.encrypted
				? [
						{ value: 'remove', label: 'Remove it' },
						{ value: 'add', label: 'Change it' }
					]
				: [{ value: 'add', label: 'Add one' }]}
			onchange={(value) => (form.mode = value)}
		/>
	</SettingItem>
	{#if form.mode === 'add'}
		<SettingItem name="Open password" description="Needed to open the copy.">
			<input type="password" autocomplete="new-password" aria-label="Open password" bind:value={form.password} />
		</SettingItem>
		<SettingItem name="Repeat it">
			<input type="password" autocomplete="new-password" aria-label="Repeat the open password" bind:value={form.repeat} />
		</SettingItem>
		<SettingItem name="Owner password" description="Optional: lifts the limits below. Keep it different from the open password.">
			<input type="password" autocomplete="new-password" aria-label="Owner password" bind:value={form.owner} />
		</SettingItem>
		{#if form.owner}
			<SettingItem name="Repeat it">
				<input type="password" autocomplete="new-password" aria-label="Repeat the owner password" bind:value={form.ownerRepeat} />
			</SettingItem>
			<SettingItem name="Allow printing"><Toggle label="Allow printing" checked={form.printing} onchange={(value) => (form.printing = value)} /></SettingItem>
			<SettingItem name="Allow copying text"><Toggle label="Allow copying text" checked={form.copying} onchange={(value) => (form.copying = value)} /></SettingItem>
			<SettingItem name="Allow changes"><Toggle label="Allow changes" checked={form.modifying} onchange={(value) => (form.modifying = value)} /></SettingItem>
			<SettingItem name="Allow comments"><Toggle label="Allow comments" checked={form.annotating} onchange={(value) => (form.annotating = value)} /></SettingItem>
		{/if}
		{#if form.read.error !== undefined && form.password}
			<p class="oxidian-pdf-tool-error">{form.read.error}</p>
		{/if}
	{/if}
</ToolFrame>
