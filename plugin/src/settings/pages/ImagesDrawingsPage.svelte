<script lang="ts">
	import type { PictureStyle } from '../../features/image-properties/parse'
	import Dropdown from '../../ui/Dropdown.svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import Slider from '../../ui/Slider.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import type { DrawingsSettings, ImagePropertiesSettings } from '../settings'
	import type { SettingsStore } from '../settings-store.svelte'
	import { branchChoices, centerChoices, colourChoices, layoutChoices, nodeChoices, spacingChoices } from '../../features/drawings/mind-choices'
	import { colorNames, opacityLevels } from '../../shared/colors'
	import HideStatusBarSetting from './HideStatusBarSetting.svelte'

	/** The Images & drawings page: image properties, drawings and the look of new mind maps. */
	interface Props {
		settings: SettingsStore
	}

	let { settings }: Props = $props()

	const image = $derived(settings.data.imageProperties)

	const styleOptions: { value: PictureStyle; label: string }[] = [
		{ value: 'rounded', label: 'Rounded' },
		{ value: 'circle', label: 'Circle' },
		{ value: 'square', label: 'Square' }
	]

	function set<K extends keyof ImagePropertiesSettings>(key: K, value: ImagePropertiesSettings[K]) {
		settings.data.imageProperties[key] = value
		settings.changed()
	}

	const drawings = $derived(settings.data.drawings)

	/** A one-colour mind map's line colours: the theme colours, by name ('default' is the text colour). */
	const lineColourChoices = colorNames.map((value) => ({ value, label: value === 'default' ? 'Text colour' : value[0].toUpperCase() + value.slice(1) }))
	/** Its opacities, as the mind map button offers them. */
	const lineOpacityChoices = opacityLevels.map((level) => ({ value: String(level), label: `${level}%` }))

	function setDrawings<K extends keyof DrawingsSettings>(key: K, value: DrawingsSettings[K]) {
		settings.data.drawings[key] = value
		settings.changed()
	}

	/** Renames a saved brush (a blank name keeps the old one). */
	function renameBrush(id: string, name: string) {
		if (!name.trim()) return
		setDrawings('brushes', drawings.brushes.map((b) => (b.id === id ? { ...b, name: name.trim() } : b)))
	}

	/** Deletes a saved brush (strokes drawn with it keep their look). */
	function deleteBrush(id: string) {
		setDrawings('brushes', drawings.brushes.filter((b) => b.id !== id))
	}
</script>

<SettingItem name="Image properties" heading>
	<Toggle label="Enable image properties" checked={image.enabled} onchange={(v) => set('enabled', v)} />
</SettingItem>

{#if image.enabled}
	<SettingItem
		name="Picture property"
		description="The property that holds a note's picture: a path, a [[link]] to an image, or a URL."
	>
		<TextInput
			label="Picture property"
			placeholder="Picture"
			value={image.pictureProperty}
			onchange={(v) => set('pictureProperty', v)}
		/>
	</SettingItem>

	<SettingItem
		name="Style property"
		description="Where the picture's shape is saved, only when it isn't the default. Choose the shape in the Image property itself; this property is hidden in the Properties panel. Other Image properties use '<Name> Style'."
	>
		<TextInput
			label="Style property"
			placeholder="Picture Style"
			value={image.styleProperty}
			onchange={(v) => set('styleProperty', v)}
		/>
	</SettingItem>

	<SettingItem
		name="Default style"
		description="Used when a note doesn't set its own shape. Choosing it in an Image property removes the style property."
	>
		<Dropdown
			label="Default style"
			options={styleOptions}
			value={image.defaultStyle}
			onchange={(v) => set('defaultStyle', v)}
		/>
	</SettingItem>

	<SettingItem name="Size" description="Picture size compared to the text.">
		<Slider
			label="Size"
			min={1}
			max={3}
			step={0.1}
			value={image.size}
			format={(v) => `${v.toFixed(1)}×`}
			onchange={(v) => set('size', v)}
		/>
	</SettingItem>

	<SettingItem name="Show in Live Preview">
		<Toggle label="Show in Live Preview" checked={image.livePreview} onchange={(v) => set('livePreview', v)} />
	</SettingItem>

	<SettingItem name="Show in Reading view">
		<Toggle label="Show in Reading view" checked={image.readingView} onchange={(v) => set('readingView', v)} />
	</SettingItem>
{/if}

<SettingItem name="Drawings" heading>
	<Toggle label="Enable drawings" checked={drawings.enabled} onchange={(v) => setDrawings('enabled', v)} />
</SettingItem>

{#if drawings.enabled}
	<SettingItem
		name="How it works"
		description={'Diagrams and drawings are notes: New drawing (ribbon, command palette or a folder\'s menu) makes a note that opens as a drawing, with its own properties. Text in a drawing works like text in a note, including links and variables (**$x = 3**, {{Note$x}}, $x * 2 =). ![[Drawing]] shows it in another note, ![[Drawing#Frame name]] shows one frame, and double-clicking either edits it right there. Insert drawing puts a drawing inside any note.'}
	/>

	<SettingItem name="Folder for new drawings" description="Leave empty to use Obsidian's folder for new notes.">
		<TextInput label="Folder for new drawings" placeholder="Drawings" value={drawings.folder} onchange={(v) => setDrawings('folder', v)} />
	</SettingItem>

	<SettingItem name="Grid" description="Show a grid of dots and snap shapes to it. Hold Alt while dragging to place freely.">
		<Toggle label="Grid" checked={drawings.grid} onchange={(v) => setDrawings('grid', v)} />
	</SettingItem>

	<SettingItem name="Select only what's wholly inside" description="A selection box (dragging on empty space) selects only what's wholly inside it. Off: anything it touches. Frames always need to be wholly inside.">
		<Toggle label="Select only what's wholly inside" checked={drawings.marqueeContains} onchange={(v) => setDrawings('marqueeContains', v)} />
	</SettingItem>

	{#if drawings.grid}
		<SettingItem name="Grid size">
			<Slider label="Grid size" min={5} max={50} step={5} value={drawings.gridSize} onchange={(v) => setDrawings('gridSize', v)} />
		</SettingItem>
	{/if}

	<SettingItem
		name="Palm rejection"
		description="Once you draw with a pen, touches only move and zoom the view, so a hand resting on the screen doesn't draw. Turn off to draw with your finger after using a pen."
	>
		<Toggle label="Palm rejection" checked={drawings.palmRejection} onchange={(v) => setDrawings('palmRejection', v)} />
	</SettingItem>

	<SettingItem
		name="Hold to make a shape"
		description="Draw with the pen and hold still at the end: the stroke becomes the shape it looks like, such as a straight line, a triangle, a square, a polygon or a circle."
	>
		<Toggle label="Hold to make a shape" checked={drawings.shapeSnap} onchange={(v) => setDrawings('shapeSnap', v)} />
	</SettingItem>

	<SettingItem name="Mind maps" description="How new mind maps look. Maps you have already made keep their own look; change one from its mind map button." heading />

	<SettingItem name="Layout">
		<Dropdown label="Mind map layout" options={layoutChoices} value={drawings.mindLayout} onchange={(v) => setDrawings('mindLayout', v)} />
	</SettingItem>
	<SettingItem name="Branches">
		<Dropdown label="Mind map branches" options={branchChoices} value={drawings.mindBranch} onchange={(v) => setDrawings('mindBranch', v)} />
	</SettingItem>
	<SettingItem name="Ideas">
		<Dropdown label="Mind map ideas" options={nodeChoices} value={drawings.mindIdeas} onchange={(v) => setDrawings('mindIdeas', v)} />
	</SettingItem>
	<SettingItem name="Centre">
		<Dropdown label="Mind map centre" options={centerChoices} value={drawings.mindCentre} onchange={(v) => setDrawings('mindCentre', v)} />
	</SettingItem>
	<SettingItem name="Spacing">
		<Dropdown label="Mind map spacing" options={spacingChoices} value={drawings.mindSpacing} onchange={(v) => setDrawings('mindSpacing', v)} />
	</SettingItem>
	<SettingItem name="Colours">
		<Dropdown label="Mind map colours" options={colourChoices} value={drawings.mindColours} onchange={(v) => setDrawings('mindColours', v)} />
	</SettingItem>
	{#if drawings.mindColours === 'single'}
		<SettingItem name="Line colour" description="The colour of a one-colour map. A lower opacity blends into any theme.">
			<Dropdown label="Mind map line colour" options={lineColourChoices} value={drawings.mindLineColour} onchange={(v) => setDrawings('mindLineColour', v)} />
			<Dropdown label="Mind map line opacity" options={lineOpacityChoices} value={String(drawings.mindLineOpacity)} onchange={(v) => setDrawings('mindLineOpacity', Number(v))} />
		</SettingItem>
	{/if}

	<SettingItem
		name="Brushes"
		description="Your own brushes. Set the pen up (its look, what its width follows, its size and colour), then choose “Save this pen…” in its Pen style menu; pick them there again in any drawing."
		heading
	/>
	{#each drawings.brushes as brush (brush.id)}
		<SettingItem name={brush.name}>
			<TextInput label={`Name of the brush ${brush.name}`} value={brush.name} onchange={(v) => renameBrush(brush.id, v)} />
			<button type="button" class="mod-warning" onclick={() => deleteBrush(brush.id)}>Delete</button>
		</SettingItem>
	{:else}
		<SettingItem name="No brushes yet" description="Saved brushes show here, to rename or delete." />
	{/each}
{/if}

<HideStatusBarSetting {settings} />
