import { isPlainObject } from '../../shared/frontmatter'
import { mountPropertyEditor } from '../../shared/property-editors'
import type { PropertyWidget } from '../../shared/property-types'
import VariablesEditor from './VariablesEditor.svelte'

export const variablesWidgetType = 'oxidian-variables'

/**
 * Properties panel view of the `variables` object: one `$name value` row per variable. Read-only,
 * because variables are assigned in the note's text; the property only mirrors it for other notes.
 */
export const variablesWidget: PropertyWidget = {
	type: variablesWidgetType,
	name: () => 'Variables',
	icon: 'lucide-variable',
	// Only offered in the property-type menu for the `variables` property itself.
	reservedKeys: ['variables'],
	validate: (value) => value === null || value === undefined || isPlainObject(value),
	render(containerEl, value, context) {
		mountPropertyEditor(containerEl, VariablesEditor, { value, sourcePath: context.sourcePath })
		return {
			focus() {
				containerEl.querySelector<HTMLElement>('.oxidian-variables-toggle')?.focus()
			}
		}
	}
}
