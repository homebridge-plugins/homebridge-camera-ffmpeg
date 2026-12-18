import type { JSX } from 'preact'

import { useState } from 'preact/hooks'

import { changes } from '../../../config/diff.js'
import { copyText } from '../clipboard.js'
import { Icon } from '../icons.js'
import { editorText } from '../strings.js'
import { configLines } from './configLines.js'

const PREFIX = { added: '+', removed: '\u2212', changed: '~' }

/**
 * The camera's JSON, for those who read config files, with what this visit changed marked. COPY
 * JSON copies the camera as the config will have it, passwords included.
 */
export function ConfigChanges({ before, camera }: { before: unknown, camera: Readonly<Record<string, unknown>> }): JSX.Element {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState<boolean>()
  const count = changes(before ?? {}, camera).length
  return (
    <section class="cf-collapse cf-config-changes">
      <div class="cf-collapse-head">
        <button type="button" class="cf-collapse-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} />
          {editorText.configChanges(count)}
        </button>
        <span class="cf-muted cf-note" role="status">{copied === undefined ? editorText.includesPasswords : copied ? editorText.copied : editorText.copyFailed}</span>
        <button
          type="button"
          class="btn btn-control cf-button"
          onClick={() => void copyText(JSON.stringify(camera, null, 2)).then(setCopied)}
        >
          <Icon name="copy" />
          {editorText.copyJson}
        </button>
      </div>
      {open && (
        <pre class="cf-json">
          {configLines(before, camera).map((line, at) => (
            <div key={at} class={line.mark ? `cf-json-${line.mark}` : undefined}>
              <span class="cf-json-mark" aria-label={line.mark ? editorText.changeMarks[line.mark] : undefined}>{line.mark ? PREFIX[line.mark] : ' '}</span>
              {line.text}
            </div>
          ))}
        </pre>
      )}
    </section>
  )
}
