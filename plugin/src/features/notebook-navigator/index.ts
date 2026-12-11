import { debounce, TFile, type App } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { ReferencedImage } from '../image-properties'
import { isImageExtension } from '../image-properties/picture'
import { formatValue } from '../variables/expression'
import { parseReference } from '../variables/reference'
import { scan } from '../variables/scan'
import type { VariablesService } from '../variables/service'
import { noteForNavigator, type ShownReference } from './content'

/**
 * Notebook Navigator (tested with 3.6.1) has no way for other plugins to give a note its thumbnail or
 * preview text. It works them out in a "markdownPipeline" content provider, which only lives inside its
 * React view. So this finds that provider through React's internal tree, and wraps four of its class's
 * methods (on the prototype, so every instance, including ones made later, uses them):
 *
 * - `processPreview`: reads the note with `{{…}}` replaced by what it shows (images left out).
 * - `processMarkdownFeatureImage`: when Notebook Navigator finds no image of its own, the first `{{…|}}`
 *   image becomes the thumbnail.
 * - `needsProcessing` / `processFile`: notes with references are processed again when values elsewhere
 *   may have changed (another note's picture), or when the cached result was made without this.
 *
 * If Notebook Navigator changes these internals, nothing is patched and it simply works as before.
 */

const viewTypes = ['notebook-navigator', 'notebook-navigator-calendar']
const providerType = 'markdownPipeline'
const patchedMethods = ['processPreview', 'processMarkdownFeatureImage', 'needsProcessing', 'processFile'] as const
const originalKey = Symbol.for('project-oxidian.notebook-navigator.original')
const referenceHint = /\{\{[^{}\n]+\}\}/
const referencePattern = /\{\{([^{}\n]+)\}\}/g

type Method = (this: unknown, ...args: never[]) => unknown
type Prototype = Record<(typeof patchedMethods)[number], Method>

interface Provider {
	getContentType(): string
}

interface Registry {
	providers: Map<string, Provider>
	getProvider(type: string): Provider | undefined
	queueFilesForAllProviders(files: TFile[], settings: unknown, options?: { include?: string[] }): void
}

/** What the wrapped methods are given (only the parts used here). */
interface PipelineContext {
	file: TFile
	content: string
	bodyStartIndex: number
	fileData?: { featureImageKey: string | null } | null
	featureImageReference?: unknown
	featureImageExcluded?: boolean
	drawingProviderId?: string | null
}

type FeatureImageResult = { featureImageKey: string } | null

export function registerNotebookNavigator(plugin: OxidianPlugin, service: VariablesService, referencedImage: ReferencedImage) {
	const { app } = plugin
	/** Notes known to contain `{{…}}` references. */
	const withReferences = new Set<string>()
	/** Notes to process again even though Notebook Navigator thinks they're up to date. */
	const forced = new Set<string>()
	/** Every Notebook Navigator provider class patched (a reloaded or updated Notebook Navigator brings a new one). */
	const patchedPrototypes = new Set<Prototype>()
	/** For each note with references: the other notes and image files its references read. */
	const dependencies = new Map<string, Set<string>>()
	/** Notes with a reference to a note that doesn't exist (yet); redone when notes are created or renamed. */
	const unresolved = new Set<string>()
	let lastAnalysis: { key: string; result: ReturnType<typeof noteForNavigator<ImageReference>> | null } | null = null

	const enabled = () => plugin.settings.data.integrations.notebookNavigator

	/** The note as Notebook Navigator should read it, or null when it has no `{{…}}` references. */
	const analyse = (context: PipelineContext) => {
		const path = context.file.path
		// Values from elsewhere (generation) and the image settings change results without the note changing.
		const key = `${service.generation}\n${JSON.stringify(plugin.settings.data.imageProperties)}\n${path}\n${context.content}`
		if (lastAnalysis?.key === key) return lastAnalysis.result
		let result: ReturnType<typeof noteForNavigator<ImageReference>> | null = null
		const reads = new Set<string>()
		let hasUnresolved = false
		if (referenceHint.test(context.content)) {
			const noteScan = scan(context.content)
			// Every note named in a reference, including inside assignments (`**$y = {{Other$x}} * 2**`).
			for (const m of context.content.matchAll(referencePattern)) {
				const note = parseReference(m[1])?.note
				if (!note) continue
				const target = app.metadataCache.getFirstLinkpathDest(note, path)
				if (target) reads.add(target.path)
				else hasUnresolved = true
			}
			const evaluation = service.evaluate(noteScan, path)
			const shown = noteScan.references.map((ref): ShownReference<ImageReference> => {
				const value = evaluation.resolve(ref.target, ref.start)
				// An error that another note can fix (a property it doesn't have yet) is covered by `reads`;
				// one in this note is redone by Notebook Navigator when this note changes.
				if ('error' in value) return { start: ref.start, end: ref.end, shows: null }
				const image = referencedImage(value.value, {
					notePath: value.from ?? path,
					property: value.property,
					options: ref.target.options
				})
				const reference = image && navigatorImage(image)
				if (image?.kind === 'file') reads.add(image.file.path)
				if (reference) return { start: ref.start, end: ref.end, shows: { image: reference } }
				// An image Notebook Navigator can't use as a thumbnail is still left out of the preview.
				if (image) return { start: ref.start, end: ref.end, shows: { text: '' } }
				return { start: ref.start, end: ref.end, shows: { text: formatValue(value.value) } }
			})
			if (shown.length) result = noteForNavigator(context.content, context.bodyStartIndex ?? 0, shown)
		}
		if (result) {
			withReferences.add(path)
			dependencies.set(path, reads)
		} else {
			withReferences.delete(path)
			dependencies.delete(path)
		}
		if (hasUnresolved) unresolved.add(path)
		else unresolved.delete(path)
		lastAnalysis = { key, result }
		return result
	}

	const wrappers: { [K in (typeof patchedMethods)[number]]: (original: Method) => Method } = {
		processPreview: (original) =>
			async function (this: unknown, context: PipelineContext, ...rest: unknown[]) {
				const note = enabled() && typeof context?.content === 'string' ? analyse(context) : null
				return (original as Function).call(this, note ? { ...context, content: note.content } : context, ...rest)
			} as Method,
		processMarkdownFeatureImage: (original) =>
			async function (this: unknown, context: PipelineContext, ...rest: unknown[]) {
				const call = (c: PipelineContext) => (original as Function).call(this, c, ...rest) as Promise<FeatureImageResult>
				const result = await call(context)
				if (!enabled() || !context?.content || context.featureImageExcluded || context.drawingProviderId) return result
				// Notebook Navigator's own image (properties, embeds) comes first.
				const none = result ? result.featureImageKey === '' : context.fileData?.featureImageKey === ''
				if (!none) return result
				const image = analyse(context)?.image
				return image ? call({ ...context, featureImageReference: image }) : result
			} as Method,
		needsProcessing: (original) =>
			function (this: unknown, fileData: unknown, file: TFile, ...rest: unknown[]) {
				return (original as Function).call(this, fileData, file, ...rest) || forced.has(file?.path)
			} as Method,
		processFile: (original) =>
			function (this: unknown, job: { path?: string } | undefined, fileData: Record<string, unknown> | null, ...rest: unknown[]) {
				const path = job?.path
				if (path && forced.delete(path) && fileData) {
					// Looks modified to Notebook Navigator, so preview and thumbnail are worked out again.
					fileData = { ...fileData, markdownPipelineMtime: -1 }
				}
				return (original as Function).call(this, job, fileData, ...rest)
			} as Method
	}

	/** Patches the provider class of `registry`; false if Notebook Navigator's internals look different. */
	const patch = (registry: Registry) => {
		const provider = registry.getProvider(providerType)
		const proto = provider && (Object.getPrototypeOf(provider) as Prototype)
		if (proto && patchedPrototypes.has(proto)) return true
		if (!proto || !patchedMethods.every((name) => typeof proto[name] === 'function')) {
			console.warn('[Oxidian] Notebook Navigator changed; its thumbnails and previews are left as they are.')
			return false
		}
		for (const name of patchedMethods) {
			const current = proto[name] as Method & { [originalKey]?: Method }
			const original = current[originalKey] ?? current
			const wrapped = wrappers[name](original) as Method & { [originalKey]?: Method }
			wrapped[originalKey] = original
			proto[name] = wrapped
		}
		patchedPrototypes.add(proto)
		return true
	}

	const unpatch = () => {
		for (const proto of patchedPrototypes) {
			for (const name of patchedMethods) {
				const original = (proto[name] as { [originalKey]?: Method })[originalKey]
				if (original) proto[name] = original
			}
		}
		patchedPrototypes.clear()
	}

	/** Has Notebook Navigator process `paths` again. */
	const reprocess = (paths: Iterable<string>) => {
		const files = [...paths]
			.map((p) => app.vault.getFileByPath(p))
			.filter((f): f is TFile => !!f && f.extension === 'md')
		if (!files.length || !patchedPrototypes.size) return
		for (const file of files) forced.add(file.path)
		const settings = navigatorPlugin(app)?.settings
		for (const registry of findRegistries(app)) {
			// A registry Notebook Navigator stopped (e.g. a closed calendar) stays stopped.
			if ((registry.getProvider(providerType) as { stopped?: boolean } | undefined)?.stopped) continue
			try {
				registry.queueFilesForAllProviders(files, settings, { include: [providerType] })
			} catch (error) {
				console.warn('[Oxidian] Could not ask Notebook Navigator to update', error)
			}
		}
	}

	/** Notes to redo after a short pause, collected from changes elsewhere. */
	const pending = new Set<string>()
	const flushPending = debounce(
		() => {
			const paths = [...pending]
			pending.clear()
			reprocess(paths)
		},
		2000,
		true
	)
	const redo = (paths: Iterable<string>) => {
		if (!patchedPrototypes.size || !enabled()) return
		for (const path of paths) pending.add(path)
		if (pending.size) flushPending()
	}
	/** Notes whose references read `path` (another note, or an image file). */
	const readersOf = (path: string) => [...dependencies].filter(([, reads]) => reads.has(path)).map(([note]) => note)

	/** Finds every note with references (cached results were made without this), then has them processed. */
	let scanned = false
	const scanVault = async () => {
		if (scanned) return
		scanned = true
		const files = app.vault.getMarkdownFiles()
		for (let i = 0; i < files.length; i += 50) {
			const batch = await Promise.all(
				files.slice(i, i + 50).map(async (file) => {
					try {
						return referenceHint.test(await app.vault.cachedRead(file)) ? file.path : null
					} catch {
						return null
					}
				})
			)
			for (const path of batch) if (path) withReferences.add(path)
			await new Promise((resolve) => window.setTimeout(resolve, 0))
		}
		reprocess(withReferences)
	}

	let attempts = 0
	let timer: number | null = null
	let unloaded = false
	const connect = () => {
		if (unloaded || !enabled()) return
		const registries = findRegistries(app)
		// Every registry, so a reloaded or updated Notebook Navigator (a new provider class) is patched too.
		const newlyPatched = registries.filter((registry) => {
			const proto = Object.getPrototypeOf(registry.getProvider(providerType) ?? {}) as Prototype
			const known = patchedPrototypes.has(proto)
			return patch(registry) && !known
		})
		if (newlyPatched.length) {
			attempts = 0
			if (scanned) reprocess(withReferences)
			else void scanVault()
			return
		}
		if (registries.length) return
		// Notebook Navigator's view (and the provider in it) may not be there yet.
		if (timer === null && attempts++ < 40) {
			timer = window.setTimeout(() => {
				timer = null
				connect()
			}, 3000)
		}
	}

	app.workspace.onLayoutReady(connect)
	const connectSoon = debounce(connect, 1000, true)
	plugin.registerEvent(app.workspace.on('layout-change', connectSoon))

	// A note's references can show another note's values or picture: when that note changes, the notes
	// reading it are redone (the changed note itself is redone by Notebook Navigator).
	// That includes references that show nothing yet because the named note lacks the property.
	plugin.registerEvent(app.metadataCache.on('changed', (file) => redo(readersOf(file.path))))
	plugin.registerEvent(
		app.vault.on('rename', (file, oldPath) => redo([...readersOf(oldPath), ...readersOf(file.path), ...unresolved]))
	)
	plugin.registerEvent(app.vault.on('delete', (file) => redo(readersOf(file.path))))
	// A note or image a reference names may only now exist (e.g. arriving through sync).
	plugin.registerEvent(
		app.vault.on('create', (file) => {
			if (!app.workspace.layoutReady || !(file instanceof TFile)) return
			if (file.extension === 'md') redo(unresolved)
			else if (isImageExtension(file.extension)) redo(withReferences)
		})
	)

	// Settings change what references show; turned off, the wrappers stay but pass everything through, so
	// the notes are redone with Notebook Navigator's own results. They're removed when the plugin unloads.
	let wasEnabled = enabled()
	plugin.settings.onChange(() => {
		const now = enabled()
		if (now && !wasEnabled) connect()
		if (patchedPrototypes.size && now !== wasEnabled) reprocess(withReferences)
		else redo(withReferences)
		wasEnabled = now
	})

	plugin.register(() => {
		// Nothing may patch again or queue work after this.
		unloaded = true
		connectSoon.cancel()
		flushPending.cancel()
		if (timer !== null) window.clearTimeout(timer)
		unpatch()
	})
}

type ImageReference = { kind: 'local'; file: TFile } | { kind: 'external'; url: string }

/** Web addresses Notebook Navigator itself would take as an image: https, ending in an image extension. */
const navigatorImageUrl = /^https:\/\/[^\s]+\.(png|jpe?g|gif|webp|avif|svg|bmp)([?#][^\s]*)?$/i

/** The image in Notebook Navigator's shape, or null for one it shouldn't download. */
function navigatorImage(image: NonNullable<ReturnType<ReferencedImage>>): ImageReference | null {
	if (image.kind === 'file') return { kind: 'local', file: image.file }
	return navigatorImageUrl.test(image.url) ? { kind: 'external', url: image.url } : null
}

function navigatorPlugin(app: App): { settings?: unknown } | undefined {
	return (app as unknown as { plugins?: { plugins?: Record<string, { settings?: unknown }> } }).plugins?.plugins?.[
		'notebook-navigator'
	]
}

const isRegistry = (value: unknown): value is Registry =>
	typeof value === 'object' &&
	value !== null &&
	(value as Registry).providers instanceof Map &&
	typeof (value as Registry).getProvider === 'function' &&
	typeof (value as Registry).queueFilesForAllProviders === 'function'

interface Fiber {
	child: Fiber | null
	sibling: Fiber | null
	return: Fiber | null
	memoizedState: unknown
	memoizedProps: unknown
}

/** Notebook Navigator's content registries, found in the React tree of its open views. */
function findRegistries(app: App): Registry[] {
	const found = new Set<Registry>()
	for (const type of viewTypes) {
		for (const leaf of app.workspace.getLeavesOfType(type)) {
			// The view's React root (`this.root = createRoot(…)`) has the current tree; otherwise climb up from
			// an element, which may lead to an older copy of the tree.
			const root = (leaf.view as unknown as { root?: { _internalRoot?: { current?: Fiber } } }).root?._internalRoot?.current
			let fiber = root ?? fiberOf(leaf.view.containerEl)
			if (!fiber) continue
			while (fiber.return) fiber = fiber.return
			collectRegistries(fiber, found)
		}
	}
	return [...found]
}

function fiberOf(root: HTMLElement): Fiber | null {
	const elements = [root, ...Array.from(root.querySelectorAll('*')).slice(0, 200)]
	for (const el of elements) {
		const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactContainer$'))
		if (key) return (el as unknown as Record<string, Fiber>)[key]
	}
	return null
}

function collectRegistries(root: Fiber, found: Set<Registry>) {
	const stack: Fiber[] = [root]
	let visited = 0
	while (stack.length && visited++ < 50000) {
		const fiber = stack.pop()!
		// Function components keep their hooks as a linked list; a useRef hook holds `{ current }`.
		let hook = fiber.memoizedState as { memoizedState?: unknown; next?: unknown } | null
		for (let i = 0; hook && typeof hook === 'object' && 'next' in hook && i < 200; i++) {
			const current = (hook.memoizedState as { current?: unknown } | null)?.current
			if (isRegistry(current)) found.add(current)
			hook = hook.next as typeof hook
		}
		const props = fiber.memoizedProps as Record<string, unknown> | null
		if (props && typeof props === 'object') {
			for (const value of Object.values(props)) {
				const current = (value as { current?: unknown } | null)?.current
				if (isRegistry(current)) found.add(current)
			}
		}
		if (fiber.sibling) stack.push(fiber.sibling)
		if (fiber.child) stack.push(fiber.child)
	}
}
