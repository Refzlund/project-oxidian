import type { VariablesService } from '../../variables/service'
import { formsExtension } from '../forms/register'
import { regionExtension } from '../region/region-tool'
import { textValuesExtension } from '../text-values/extension'
import type { PdfViewExtension } from './extensions'
import { quotesExtension } from './quotes'
import { selectionItemsExtension } from './selection-items'

/**
 * The PDF feature's own view extensions that need nothing but the Variables service, in the order `index.ts`
 * registers them: the pop-up's items, quoted passages, form fields, `{{variables}}` in text boxes, and the
 * *Region* tool with Ctrl/Cmd+Shift+C. One list, so a test can see that each is registered.
 * @param variables - the Variables feature's service (text boxes show `{{variables}}` as drawings do)
 */
export function ownViewExtensions(variables: VariablesService): PdfViewExtension[] {
	return [selectionItemsExtension, quotesExtension, formsExtension, textValuesExtension(variables), regionExtension]
}
