<!--
	*Watermark*: text or a picture, its size, opacity and angle, one place or tiled, over or under the
	content, and which pages, with a preview. Writes a new file with the companion note copied.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import Slider from '../../../../ui/Slider.svelte'
	import TextInput from '../../../../ui/TextInput.svelte'
	import { watermarkAction } from '../actions'
	import { overlayPlacement, positionOptions, WatermarkForm } from '../forms.svelte'
	import { pickPicture, pickSystemFiles } from '../pick'
	import { ToolRun, type InputPdf, type PreviewHolder } from '../session.svelte'
	import PageCanvas from './PageCanvas.svelte'
	import PagesChoice from './PagesChoice.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		preview: PreviewHolder
		finish: (done: true | null) => void
	}

	let { app, input, preview, finish }: Props = $props()

	const form = new WatermarkForm(() => input.pages)
	const run = new ToolRun()
	let scale = $state(0)

	const layouts = [...positionOptions, { value: 'tiled' as const, label: 'Tiled over the page' }]
	const place = $derived(form.layout === 'tiled' ? null : overlayPlacement(form.layout, 36 * scale))
	const imageUrl = $derived(form.image ? URL.createObjectURL(new Blob([form.image.bytes.slice()])) : null)
	$effect(() => {
		const url = imageUrl
		return () => {
			if (url) URL.revokeObjectURL(url)
		}
	})

	/** Takes a picture from the vault. */
	async function fromVault() {
		const file = await pickPicture(app, 'Pick the watermark’s picture (PNG or JPEG)')
		if (file) form.image = { name: file.name, bytes: new Uint8Array(await app.vault.readBinary(file)) }
	}

	/** Takes a picture from the computer or phone. */
	async function fromDevice() {
		const [file] = await pickSystemFiles('image/png,image/jpeg', false)
		if (file) form.image = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
	}

	async function save() {
		const read = form.read
		if (read.error !== undefined) return
		const { width, ...mark } = read.value
		const done = await run.run(`watermarking ${input.file.name}`, () =>
			watermarkAction(app, input, {
				...(mark.text ? { text: mark.text } : { image: { bytes: mark.image!, width } }),
				fontSize: mark.fontSize,
				opacity: mark.opacity,
				angle: mark.angle,
				color: form.color,
				layout: form.layout,
				layer: form.layer,
				pages: mark.pages
			})
		)
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	{preview}
	notes={form.layer === 'under' ? ['Under the content, the watermark is hidden on pages that paint their own background (most scans).'] : []}
	actions={[
		{ label: 'Save as new PDF', cta: true, disabled: form.read.error !== undefined, onclick: () => void save() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<div class="oxidian-pdf-tool-columns">
		<div class="oxidian-pdf-tool-fields">
			<SettingItem name="Watermark">
				<Dropdown
					label="Watermark"
					value={form.kind}
					options={[
						{ value: 'text', label: 'Text' },
						{ value: 'image', label: 'Picture' }
					]}
					onchange={(value) => (form.kind = value)}
				/>
			</SettingItem>
			{#if form.kind === 'text'}
				<SettingItem name="Text">
					<TextInput label="Text" value={form.text} onchange={(value) => (form.text = value)} />
				</SettingItem>
				<SettingItem name="Size" description="In points.">
					<TextInput label="Size" value={form.fontSize} onchange={(value) => (form.fontSize = value)} />
				</SettingItem>
				<SettingItem name="Colour">
					<input type="color" aria-label="Colour" value={form.color} oninput={(event) => (form.color = event.currentTarget.value)} />
				</SettingItem>
			{:else}
				<SettingItem name="Picture" description={form.image?.name ?? 'A PNG or JPEG.'}>
					<button onclick={() => void fromVault()}>From the vault</button>
					<button onclick={() => void fromDevice()}>From this device</button>
				</SettingItem>
				<SettingItem name="Width" description="On the page, in points.">
					<TextInput label="Width" value={form.imageWidth} onchange={(value) => (form.imageWidth = value)} />
				</SettingItem>
			{/if}
			<SettingItem name="Opacity">
				<Slider label="Opacity" value={form.opacity} min={5} max={100} step={5} format={(n) => `${n}%`} onchange={(value) => (form.opacity = value)} />
			</SettingItem>
			<SettingItem name="Angle" description="Degrees, counter-clockwise.">
				<TextInput label="Angle" value={form.angle} onchange={(value) => (form.angle = value)} />
			</SettingItem>
			<SettingItem name="Where">
				<Dropdown label="Where" value={form.layout} options={layouts} onchange={(value) => (form.layout = value)} />
			</SettingItem>
			<SettingItem name="Layer">
				<Dropdown
					label="Layer"
					value={form.layer}
					options={[
						{ value: 'over', label: 'Over the content' },
						{ value: 'under', label: 'Under the content' }
					]}
					onchange={(value) => (form.layer = value)}
				/>
			</SettingItem>
			<PagesChoice field={form.pages} />
			{#if form.read.error !== undefined}
				<p class="oxidian-pdf-tool-error">{form.read.error}</p>
			{/if}
		</div>
		{#if preview.doc}
			<div class="oxidian-pdf-tool-preview">
				<div class="oxidian-pdf-tool-preview-page">
					<PageCanvas doc={preview.doc} page={1} path={input.file.path} width={220} height={300} onrendered={(_, s) => (scale = s)} />
					{#if scale && form.read.error === undefined}
						{#snippet mark()}
							{#if form.kind === 'text'}
								<span style:font-size="{(form.read.value?.fontSize ?? 48) * scale}px" style:color={form.color}>{form.text}</span>
							{:else if imageUrl}
								<img src={imageUrl} alt="" style:width="{Number(form.imageWidth) * scale}px" />
							{/if}
						{/snippet}
						{#if place}
							<span class="oxidian-pdf-tool-overlay oxidian-pdf-tool-watermark" style:opacity={form.opacity / 100} style:top={place.top} style:bottom={place.bottom} style:left={place.left} style:right={place.right} style:transform="{place.transform} rotate({-Number(form.angle)}deg)">
								{@render mark()}
							</span>
						{:else}
							<div class="oxidian-pdf-tool-tiles" style:opacity={form.opacity / 100}>
								{#each Array(12) as _, i (i)}
									<span style:transform="rotate({-Number(form.angle)}deg)">{@render mark()}</span>
								{/each}
							</div>
						{/if}
					{/if}
				</div>
				<p class="oxidian-pdf-tool-meta">Page 1</p>
			</div>
		{/if}
	</div>
</ToolFrame>
