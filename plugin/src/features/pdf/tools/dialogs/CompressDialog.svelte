<!--
	*Compress*: a preset, then the size before and after. Never overwrites: a smaller copy is saved next
	to the original, and nothing is saved when it couldn't be made smaller.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import { compressAction, type CompressOutcome } from '../actions'
	import { CompressForm } from '../forms.svelte'
	import { formatSize } from '../options'
	import { ToolRun, type InputPdf } from '../session.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		finish: (done: true | null) => void
	}

	let { app, input, finish }: Props = $props()

	const form = new CompressForm()
	const run = new ToolRun()
	let outcome = $state<CompressOutcome | null>(null)

	const presets = [
		{ value: 'screen', label: 'Screen (72 dpi pictures, smallest)' },
		{ value: 'ebook', label: 'E-book (150 dpi pictures)' },
		{ value: 'print', label: 'Print (300 dpi pictures, best quality)' }
	] as const

	async function compress() {
		outcome = null
		await run.run(`compressing ${input.file.name}`, async () => {
			run.progress = 'Shrinking pictures…'
			outcome = await compressAction(app, input, form.preset)
		})
	}

	const result = $derived.by(() => {
		if (!outcome) return null
		const saved = Math.round((1 - outcome.after / outcome.before) * 100)
		return outcome.file ? `${formatSize(outcome.before)} → ${formatSize(outcome.after)} (${saved}% smaller), saved as ${outcome.file.name}.` : `${formatSize(outcome.before)} couldn’t be made smaller with this preset, so nothing was saved.`
	})
</script>

<ToolFrame
	inputs={[input]}
	{run}
	notes={result ? [result] : ['Pictures shown sharper than the preset needs are shrunk and saved as JPEG; the file is packed. The original is never changed.']}
	actions={outcome?.file
		? [{ label: 'Done', cta: true, onclick: () => finish(true) }]
		: [
				{ label: 'Compress', cta: true, onclick: () => void compress() },
				{ label: 'Cancel', onclick: () => finish(null) }
			]}
>
	<SettingItem name="Preset">
		<Dropdown label="Preset" value={form.preset} options={presets} onchange={(value) => ((form.preset = value), (outcome = null))} />
	</SettingItem>
</ToolFrame>
