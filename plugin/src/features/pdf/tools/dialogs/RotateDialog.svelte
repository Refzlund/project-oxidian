<!--
	*Rotate pages*: which pages and by how much. *Apply* turns them in this PDF (old version to the trash);
	*Save as new PDF* is always offered.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import { rotateAction, type PagesTarget } from '../actions'
	import { pagesOf, RotateForm } from '../forms.svelte'
	import { InPlaceState } from '../in-place-state.svelte'
	import { ToolRun, type InputPdf } from '../session.svelte'
	import InPlaceFields from './InPlaceFields.svelte'
	import PagesChoice from './PagesChoice.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		finish: (done: true | null) => void
	}

	let { app, input, finish }: Props = $props()

	const form = new RotateForm(() => input.pages)
	// svelte-ignore state_referenced_locally
	const inPlace = new InPlaceState(input)
	const run = new ToolRun()

	$effect(() => {
		if (!input.locked && !inPlace.check) void run.run(`checking ${input.file.name}`, () => inPlace.load())
	})

	async function rotate(target: PagesTarget) {
		const read = form.pages.read
		if (read.error !== undefined) return
		const by = Number(form.by) as 90 | 180 | 270
		const done = await run.run(`rotating pages of ${input.file.name}`, () => rotateAction(app, input, pagesOf(read.value, input.pages), by, target))
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	notes={inPlace.notes}
	actions={[
		...(inPlace.check?.kind === 'allowed' ? [{ label: 'Apply', cta: true, disabled: !inPlace.canApply || form.pages.read.error !== undefined, onclick: () => void rotate('apply') }] : []),
		{ label: 'Save as new PDF', cta: inPlace.check?.kind !== 'allowed', disabled: form.pages.read.error !== undefined, onclick: () => void rotate('new') },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<PagesChoice field={form.pages} />
	<SettingItem name="Turn">
		<Dropdown
			label="Turn"
			value={form.by}
			options={[
				{ value: '90', label: 'A quarter clockwise' },
				{ value: '180', label: 'Upside down' },
				{ value: '270', label: 'A quarter anticlockwise' }
			]}
			onchange={(value) => (form.by = value)}
		/>
	</SettingItem>
	<InPlaceFields {inPlace} />
</ToolFrame>
