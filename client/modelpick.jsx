import React from 'react'
import { fetchModels, saveAssistant, setDesk, useDesk } from './desk.js'
import { t } from './i18n.js'
import { Dialog, Icon } from './ui.jsx'

export function ModelButton() {
  const model = useDesk(s => s.model)
  const override = useDesk(s => s.settings?.assistant?.model)
  return (
    <button type="button" className="md-open-dock" title={t('Assistant model')} onClick={() => setDesk({ modelPickOpen: true })}>
      <Icon name="spark" size={13} />{override || model || t('Assistant model')}
    </button>
  )
}

export function ModelPicker() {
  const open = useDesk(s => s.modelPickOpen)
  const override = useDesk(s => s.settings?.assistant)
  const [data, setData] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    if (!open) return
    setData(null)
    fetchModels().then(setData).catch(() => setData({ providers: [], default: null }))
  }, [open])
  if (!open) return null
  const close = () => setDesk({ modelPickOpen: false })
  const pick = async (provider, model) => {
    setBusy(true)
    if (await saveAssistant({ provider, model })) close()
    setBusy(false)
  }
  const isCurrent = (provider, model) => override?.provider === provider && override?.model === model
  return (
    <Dialog title={t('Assistant model')} onClose={close} width={480}>
      <div className="md-form">
        <div className="md-field">
          <div className="md-presets">
            <button type="button" disabled={busy} className={!override?.model ? 'is-on' : ''} onClick={() => pick('', '')}>
              {t('Follow default')}{data?.default?.model ? ` (${data.default.model})` : ''}
            </button>
          </div>
          <small>{t('When unset, the assistant follows the DeepSeek Harness default model.')}</small>
        </div>
        {!data ? <p className="md-muted"><span className="md-shimmer">{t('Loading available models…')}</span></p> : null}
        {(data?.providers ?? []).map(p => (
          <div className="md-field" key={p.provider}>
            <span>{p.name}</span>
            <div className="md-presets">
              {p.models.map(m => (
                <button type="button" key={m.id} disabled={busy} className={isCurrent(p.provider, m.id) ? 'is-on' : ''} onClick={() => pick(p.provider, m.id)}>{m.name}</button>
              ))}
            </div>
          </div>
        ))}
        {data && !data.providers.length ? <p className="md-muted">{t('No model providers are connected yet.')}</p> : null}
      </div>
    </Dialog>
  )
}
