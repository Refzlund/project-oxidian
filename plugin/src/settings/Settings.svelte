<script lang="ts">
	import type { PictureStyle } from '../features/image-properties/parse'
	import Dropdown from '../ui/Dropdown.svelte'
	import SettingItem from '../ui/SettingItem.svelte'
	import Slider from '../ui/Slider.svelte'
	import TextInput from '../ui/TextInput.svelte'
	import TextArea from '../ui/TextArea.svelte'
	import Toggle from '../ui/Toggle.svelte'
	import { SecretComponent, type App } from 'obsidian'
	import type {
		DrawingsSettings,
		HideableFormatting,
		ImagePropertiesSettings,
		LocationsSettings,
		MapTarget,
		MathSettings,
		SpreadsheetsSettings,
		TextStylesSettings,
		VariablesSettings,
		WysiwygSettings
	} from './settings'
	import type { SettingsStore } from './settings-store.svelte'
	import SyncSettings from '../features/sync/SyncSettings.svelte'
	import CalendarSettings from '../features/calendar/editor/CalendarSettings.svelte'
	import UpdatesSettings from '../features/updates/UpdatesSettings.svelte'
	import { branchChoices, centerChoices, colourChoices, layoutChoices, nodeChoices, spacingChoices } from '../features/drawings/mind-choices'
	import { colorNames, opacityLevels } from '../shared/colors'
	import type { Updates } from '../features/updates'
	import type { SyncController } from '../features/sync'

	interface Props {
		app: App
		settings: SettingsStore
		sync?: SyncController
		updates?: Updates
		version?: string
	}

	let { app, settings, sync, updates, version = '' }: Props = $props()

	const yaosEnabled = $derived((app as unknown as { plugins?: { enabledPlugins?: Set<string> } }).plugins?.enabledPlugins?.has('yaos') ?? false)

	const locations = $derived(settings.data.locations)

	function setLocations<K extends keyof LocationsSettings>(key: K, value: LocationsSettings[K]) {
		settings.data.locations[key] = value
		settings.changed()
	}

	const mapTargetOptions: { value: MapTarget; label: string }[] = [
		{ value: 'split', label: 'Pane beside the note' },
		{ value: 'sidebar', label: 'Right sidebar' },
		{ value: 'browser', label: 'Browser or Maps app' }
	]

	/** Obsidian's keychain picker: the key itself stays on this device, only its name is saved. */
	const secretPicker = (el: HTMLElement) => {
		const component = new SecretComponent(app, el)
		component.setValue(settings.data.locations.googleApiKeySecret)
		component.onChange((name) => setLocations('googleApiKeySecret', name ?? ''))
	}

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

	const math = $derived(settings.data.math)

	function setMath<K extends keyof MathSettings>(key: K, value: MathSettings[K]) {
		settings.data.math[key] = value
		settings.changed()
	}

	const variables = $derived(settings.data.variables)

	function setVariables<K extends keyof VariablesSettings>(key: K, value: VariablesSettings[K]) {
		settings.data.variables[key] = value
		settings.changed()
	}

	const integrations = $derived(settings.data.integrations)

	const wysiwyg = $derived(settings.data.wysiwyg)

	function setWysiwyg<K extends keyof WysiwygSettings>(key: K, value: WysiwygSettings[K]) {
		settings.data.wysiwyg[key] = value
		settings.changed()
	}

	const hideOptions: { key: HideableFormatting; name: string; example: string }[] = [
		{ key: 'bold', name: 'Bold', example: '**' },
		{ key: 'italic', name: 'Italic', example: '*' },
		{ key: 'strikethrough', name: 'Strikethrough', example: '~~' },
		{ key: 'highlight', name: 'Highlight', example: '==' },
		{ key: 'textStyles', name: 'Text colour and underline', example: '~={red}' },
		{ key: 'code', name: 'Inline code', example: '`' },
		{ key: 'headings', name: 'Headings', example: '#' },
		{ key: 'quotes', name: 'Quotes', example: '>' },
		{ key: 'callouts', name: 'Callouts', example: '> [!note]' }
	]

	const drawings = $derived(settings.data.drawings)
	const spreadsheets = $derived(settings.data.spreadsheets)

	function setSpreadsheets<K extends keyof SpreadsheetsSettings>(key: K, value: SpreadsheetsSettings[K]) {
		settings.data.spreadsheets[key] = value
		settings.changed()
	}

	/** A one-colour mind map's line colours: the theme colours, by name ('default' is the text colour). */
	const lineColourChoices = colorNames.map((value) => ({ value, label: value === 'default' ? 'Text colour' : value[0].toUpperCase() + value.slice(1) }))
	/** Its opacities, as the mind map button offers them. */
	const lineOpacityChoices = opacityLevels.map((level) => ({ value: String(level), label: `${level}%` }))

	function setDrawings<K extends keyof DrawingsSettings>(key: K, value: DrawingsSettings[K]) {
		settings.data.drawings[key] = value
		settings.changed()
	}

	const textStyles = $derived(settings.data.textStyles)

	function setTextStyles<K extends keyof TextStylesSettings>(key: K, value: TextStylesSettings[K]) {
		settings.data.textStyles[key] = value
		settings.changed()
	}
</script>

<SettingItem
	name="Rendered editing"
	heading
	description="Edit notes as they look: formatting marks stay hidden while you edit, callouts stay callouts, and formatting shortcuts work like a word processor's."
>
	<Toggle label="Enable rendered editing" checked={wysiwyg.enabled} onchange={(v) => setWysiwyg('enabled', v)} />
</SettingItem>

{#if wysiwyg.enabled}
	<SettingItem
		name="Word-processor shortcuts"
		description="Bold, italic, strikethrough, highlight and code shortcuts (and the Format menu) work like a word processor. On formatted text they remove the formatting from all of it, or from just the selected part. With nothing selected, what you type next is formatted. At the end of formatted text, they stop it for what you type next."
	>
		<Toggle label="Word-processor shortcuts" checked={wysiwyg.toggles} onchange={(v) => setWysiwyg('toggles', v)} />
	</SettingItem>

	<SettingItem
		name="Formatting button"
		description="A button at the bottom right of notes in Live Preview. It opens a bar with every format; the ones on the selected text show as on. Click one to apply or remove it; right-click (or long-press) a colour, heading, list, quote or callout to remove it."
	>
		<Toggle label="Formatting button" checked={wysiwyg.formatBar} onchange={(v) => setWysiwyg('formatBar', v)} />
	</SettingItem>

	{#if wysiwyg.formatBar}
		<SettingItem
			name="Show active formatting when closed"
			description="With the bar closed, the formats on the selected text (or at the cursor) still show beside the button, ready to change or remove."
		>
			<Toggle label="Show active formatting when closed" checked={wysiwyg.formatBarActive} onchange={(v) => setWysiwyg('formatBarActive', v)} />
		</SettingItem>

		<SettingItem
			name="Open menus on hover"
			description="Hovering text colour, highlight or heading opens its choices at once, above the option, and moving away closes them. Clicking the option opens or closes them either way."
		>
			<Toggle label="Open menus on hover" checked={wysiwyg.formatBarHover} onchange={(v) => setWysiwyg('formatBarHover', v)} />
		</SettingItem>
	{/if}

	<SettingItem
		name="Keep rendered while editing"
		description="Obsidian shows formatting marks while the cursor is in the formatted text, and turns a callout into text while you edit it. What's chosen here stays rendered even then, in Live Preview."
	/>

	{#each hideOptions as option (option.key)}
		<SettingItem
			name={option.name}
			description={option.key === 'callouts' ? 'Edit callouts as callouts, with their colour, icon and title, instead of > [!note] text.' : `Hide ${option.example} while editing.`}
		>
			<Toggle
				label={`Hide ${option.name.toLowerCase()} marks`}
				checked={wysiwyg[option.key]}
				onchange={(v) => setWysiwyg(option.key, v)}
			/>
		</SettingItem>
	{/each}
{/if}

<SettingItem name="Text colour and underline" heading>
	<Toggle label="Enable text colour and underline" checked={textStyles.enabled} onchange={(v) => setTextStyles('enabled', v)} />
</SettingItem>

{#if textStyles.enabled}
	<SettingItem
		name="How it's written"
		description={"Colour or underline text from the editor's right-click menu or the command palette. It's saved as ~={red}text=~ (the same as the Fast Text Color plugin). Styles: the colours red, orange, yellow, green, cyan, blue, purple and pink, or #rrggbb, plus underline and double-underline, combined with commas: ~={red,underline}text=~."}
	/>

	<SettingItem name="Show in Live Preview">
		<Toggle label="Show in Live Preview" checked={textStyles.livePreview} onchange={(v) => setTextStyles('livePreview', v)} />
	</SettingItem>

	<SettingItem name="Show in Reading view">
		<Toggle label="Show in Reading view" checked={textStyles.readingView} onchange={(v) => setTextStyles('readingView', v)} />
	</SettingItem>
{/if}

<SettingItem name="Inline maths" heading>
	<Toggle label="Enable inline maths" checked={math.enabled} onchange={(v) => setMath('enabled', v)} />
</SettingItem>

{#if math.enabled}
	<SettingItem
		name="Show answers in Live Preview"
		description="After a calculation ending in =, the answer shows in orange. Press Tab or click it to insert it."
	>
		<Toggle label="Show answers in Live Preview" checked={math.livePreview} onchange={(v) => setMath('livePreview', v)} />
	</SettingItem>

	<SettingItem name="Show answers in Reading view">
		<Toggle label="Show answers in Reading view" checked={math.readingView} onchange={(v) => setMath('readingView', v)} />
	</SettingItem>
{/if}

<SettingItem name="Variables" heading>
	<Toggle label="Enable variables" checked={variables.enabled} onchange={(v) => setVariables('enabled', v)} />
</SettingItem>

{#if variables.enabled}
	<SettingItem
		name="Save to properties"
		description="Write each variable's value at the end of the note to the note's variables property, so other notes can use it."
	>
		<Toggle
			label="Save to properties"
			checked={variables.saveToFrontmatter}
			onchange={(v) => setVariables('saveToFrontmatter', v)}
		/>
	</SettingItem>

	<SettingItem
		name="Escape $ while typing"
		description={"Types \\$ instead of $ after {{ or an opening ** so Obsidian doesn't read two variables on one line as a maths formula. The backslash is hidden when you're not editing."}
	>
		<Toggle label="Escape $ while typing" checked={variables.autoEscape} onchange={(v) => setVariables('autoEscape', v)} />
	</SettingItem>

	<SettingItem name="Show values in Live Preview">
		<Toggle
			label="Show values in Live Preview"
			checked={variables.livePreview}
			onchange={(v) => setVariables('livePreview', v)}
		/>
	</SettingItem>

	<SettingItem name="Show values in Reading view">
		<Toggle
			label="Show values in Reading view"
			checked={variables.readingView}
			onchange={(v) => setVariables('readingView', v)}
		/>
	</SettingItem>
{/if}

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

<SettingItem name="Locations" heading>
	<Toggle label="Enable locations" checked={locations.enabled} onchange={(v) => setLocations('enabled', v)} />
</SettingItem>

{#if locations.enabled}
	<SettingItem
		name="Location property"
		description={'The property that holds a note\'s address. It gets the Location type: search for an address and pick it. {{Location}} shows the address as a link to Google Maps, {{Location|}} shows a map.'}
	>
		<TextInput
			label="Location property"
			placeholder="Location"
			value={locations.locationProperty}
			onchange={(v) => setLocations('locationProperty', v)}
		/>
	</SettingItem>

	<SettingItem
		name="Google Maps API key"
		description="Optional. With a Google Maps Platform key (Places API (New) enabled), address search uses Google. Without one it uses OpenStreetMap. The key stays in this device's keychain and isn't synced. Maps and links never need a key."
	>
		<div {@attach secretPicker}></div>
	</SettingItem>

	<SettingItem
		name="Danish addresses"
		description="For Denmark: search the Danish address register (Danmarks Adresseregister, through Adressevælgeren, the successor of DAWA), with floors and doors. Searches are then taken as Danish unless they end with another country, such as 'Streetname 13, Poland'."
	>
		<Toggle
			label="Danish addresses"
			checked={locations.danishAddresses}
			onchange={(v) => setLocations('danishAddresses', v)}
		/>
	</SettingItem>

	<SettingItem name="Open maps in" description="Where clicking an address, or a map's open button, shows Google Maps.">
		<Dropdown
			label="Open maps in"
			options={mapTargetOptions}
			value={locations.openIn}
			onchange={(v) => setLocations('openIn', v)}
		/>
	</SettingItem>

	<SettingItem name="Map height" description={'Height of a map in a note without a size, such as {{Location|}}. Add a size to set your own: {{Location|400x300}}.'}>
		<Slider
			label="Map height"
			min={150}
			max={800}
			step={10}
			value={locations.mapHeight}
			format={(v) => `${v} px`}
			onchange={(v) => setLocations('mapHeight', v)}
		/>
	</SettingItem>

	<SettingItem name="Map zoom" description={'How close maps in notes start, from 1 (the world) to 21 (a building). One map can set its own: {{Location|z12}}.'}>
		<Slider label="Map zoom" min={1} max={21} step={1} value={locations.zoom} onchange={(v) => setLocations('zoom', v)} />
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
{/if}

<!-- (Outside the drawings switch: spreadsheets hide the status bar too.) -->
<SettingItem
	name="Hide the status bar"
	description="While a drawing or spreadsheet is on screen, Obsidian's status bar (backlinks, word count) stays hidden, even when you click outside it, so it never covers the drawing's tools or the spreadsheet's tabs. Turn off to always show it."
>
	<Toggle label="Hide the status bar" checked={drawings.hideStatusBar} onchange={(v) => setDrawings('hideStatusBar', v)} />
</SettingItem>

<SettingItem name="Spreadsheets" heading>
	<Toggle label="Enable spreadsheets" checked={spreadsheets.enabled} onchange={(v) => setSpreadsheets('enabled', v)} />
</SettingItem>

{#if spreadsheets.enabled}
	<SettingItem
		name="How it works"
		description={"Spreadsheets are notes: New spreadsheet (ribbon, command palette or a folder's menu) makes a note that opens as a spreadsheet, with its own properties. Formulas work as in Google Sheets. A cell like $total =SUM(A1:A6) names its value for other notes ({{Budget$total}}), and {{Budget:A6}} or {{Budget:A1:C4}} shows cells anywhere. ![[Budget]] shows the sheet in another note, ![[Budget#A1:C8]] part of it, and double-clicking edits it right there. =SUM(…) and the other functions also work in any note, and Insert chart draws charts in sheets, notes and drawings."}
	/>

	<SettingItem name="Folder for new spreadsheets" description="Leave empty to use Obsidian's folder for new notes.">
		<TextInput label="Folder for new spreadsheets" placeholder="Spreadsheets" value={spreadsheets.folder} onchange={(v) => setSpreadsheets('folder', v)} />
	</SettingItem>

	<SettingItem name="Rows shown in embeds" description="An embedded spreadsheet taller than this scrolls.">
		<Slider label="Rows shown in embeds" min={3} max={60} step={1} value={spreadsheets.embedRows} onchange={(v) => setSpreadsheets('embedRows', v)} />
	</SettingItem>

	<SettingItem
		name="Custom fill lists"
		description="Lists the fill handle continues, one per line, entries separated by commas: with Low in a cell, dragging its corner gives Medium, High, Low… Month and day names continue anyway, in Obsidian's language and in English."
	>
		<TextArea label="Custom fill lists" placeholder={'Low, Medium, High\nNorth, East, South, West'} value={spreadsheets.fillLists} onchange={(v) => setSpreadsheets('fillLists', v)} />
	</SettingItem>

	<SettingItem
		name="Suggest Flash Fill while typing"
		description="Typing a second example next to a column of data shows the rest of the column faintly; Enter or Tab fills it in. Ctrl/Cmd+E (Flash Fill) works either way."
	>
		<Toggle label="Suggest Flash Fill while typing" checked={spreadsheets.flashFillPreview} onchange={(v) => setSpreadsheets('flashFillPreview', v)} />
	</SettingItem>
{/if}

<CalendarSettings {app} {settings} />

<SettingItem
	name="Middle-click auto-scroll"
	heading
	description="The middle mouse button scrolls like in a web browser, instead of selecting text or adding cursors in the editor. Click it without moving to turn scrolling on, then move the mouse away from the mark to scroll; click again (or press Escape) to stop. Or hold it and move the mouse, and scrolling stops when you let go. Middle-clicking a link, tab or file still opens or closes it."
>
	<Toggle
		label="Enable middle-click auto-scroll"
		checked={settings.data.autoScroll.enabled}
		onchange={(v) => {
			settings.data.autoScroll.enabled = v
			settings.changed()
		}}
	/>
</SettingItem>

<SettingItem name="Other plugins" heading />

<SettingItem
	name="Notebook Navigator"
	description={'Notes get the first {{…|}} image as their thumbnail, and preview text shows {{…}} values instead of the raw references. This hooks into Notebook Navigator\'s internals, so a Notebook Navigator update may stop it working.'}
>
	<Toggle
		label="Notebook Navigator"
		checked={integrations.notebookNavigator}
		onchange={(v) => {
			settings.data.integrations.notebookNavigator = v
			settings.changed()
		}}
	/>
</SettingItem>

<SettingItem
	name="MathLive"
	description={"MathLive pairs every $ in a note with the next one, even across paragraphs, so a lone $ (like a variable) can turn a stretch of the note into one formula editor. This keeps MathLive's editors only where Obsidian itself shows a formula. It hooks into MathLive's internals, so a MathLive update may stop it working."}
>
	<Toggle
		label="MathLive"
		checked={integrations.mathlive}
		onchange={(v) => {
			settings.data.integrations.mathlive = v
			settings.changed()
		}}
	/>
</SettingItem>

{#if sync}
	<SyncSettings {sync} {settings} {yaosEnabled} />
{#if updates}
	<UpdatesSettings {updates} {settings} {sync} {version} {app} />
{/if}
{/if}
