import { expect, test } from 'bun:test'
import type { VariablesService } from '../../variables/service'
import { ownViewExtensions } from './own-extensions'

test('the feature registers its own view extensions, variables in text boxes and the Region tool among them', () => {
	const ids = ownViewExtensions({} as VariablesService).map((extension) => extension.id)
	expect(ids).toEqual(['pdf-selection-items', 'pdf-quotes', 'forms', 'text-values', 'pdf-region'])
})
