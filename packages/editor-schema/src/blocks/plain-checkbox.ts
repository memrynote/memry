/**
 * BlockNote's own check list item, plus `plain` and `canceled`:
 * - `plain`: set on a checkbox the user keeps as a checkbox, which the editor
 *   then never turns into a task.
 * - `canceled`: set on a checkbox the user canceled without deleting it from
 *   the checklist; also never converted into a task.
 *
 * Here, in the shared schema, rather than in one surface: y-prosemirror builds
 * a node from the attributes its schema declares and drops the rest, so a
 * surface without these props would drop them on write-back. Older builds are
 * that surface. They keep the node (unknown attributes are ignored, not
 * deleted) and render it as an ordinary checkbox.
 *
 * Neither prop reaches the vault file on its own; the markdown carries them as
 * trailing `{check}` and `{canceled}` markers (`@memry/shared/plain-checkbox`).
 */

import type { defaultBlockSpecs } from '@blocknote/core'

type CheckListItemSpec = typeof defaultBlockSpecs.checkListItem

export function withPlainCheckbox(spec: CheckListItemSpec) {
  return {
    ...spec,
    config: {
      ...spec.config,
      propSchema: {
        ...spec.config.propSchema,
        plain: { default: false, type: 'boolean' as const },
        canceled: { default: false, type: 'boolean' as const }
      }
    }
  }
}
