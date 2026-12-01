// Insights.
import React from 'react'
import { dispatchOps, fetchInsights, learnSkills, openItem, setDesk, toast, useDesk } from './desk.js'
import { ConnectDialog } from './connect.jsx'
import { plural, t } from './i18n.js'
import { Icon, Segmented } from './ui.jsx'
const clip = (text, n) => (text.length > n ? `${text.slice(0, n).trimEnd()}…` : text)
import { PLATFORMS, compact, platformChoices, displayItem, fmtDate, posterOf, dayKey } from './util.js'

/** Text with a count: the singular form when n is 1; {s} covers wording like piece{s}. */
function count(n, one, other, vars = {}) {
  return t(plural(n, one, other), { n: Number(n).toLocaleString(), s: n === 1 ? '' : 's', ...vars })
}

function niceMax(value) {
  if (value <= 0) return 1
  const pow = 10 ** Math.floor(Math.log10(value))
  const step = [1, 2, 2.5, 5, 10].find(n => n * pow >= value) ?? 10
  return step * pow
}

/** Single-series line chart: crosshair, tooltip and a table view. */
function TrendChart({ daily: rows, field }) {
  const daily = rows.map(row => ({ ...row, value: row[field] }))
  const [hover, setHover] = React.useState(null)
  const box = React.useRef(null)
  const [size, setSize] = React.useState({ width: 640, height: 220 })
  React.useLayoutEffect(() => {
    const el = box.current
    if (!el) return undefined
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: Math.max(entry.contentRect.height, 140) }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const { width, height } = size
  const pad = { l: 44, r: 12, t: 12, b: 26 }
  const max = niceMax(Math.max(...daily.map(d => d.value)))
  const x = i => pad.l + (i / Math.max(daily.length - 1, 1)) * (width - pad.l - pad.r)
  const y = v => pad.t + (1 - v / max) * (height - pad.t - pad.b)
  const line = daily.map((d, i) => `${i ? 'L' : 'M'} ${x(i).toFixed(1)} ${y(d.value).toFixed(1)}`).join(' ')
  const area = `${line} L ${x(daily.length - 1).toFixed(1)} ${y(0)} L ${x(0).toFixed(1)} ${y(0)} Z`
  const ticks = [0, 0.5, 1].map(t => t * max)
  const labelEvery = Math.ceil(daily.length / Math.max(Math.floor(width / 72), 2))
  const onMove = (event) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientX - rect.left - pad.l) / (width - pad.l - pad.r)
    setHover(Math.max(0, Math.min(daily.length - 1, Math.round(ratio * (daily.length - 1)))))
  }
  const point = hover === null ? null : daily[hover]
  return (
    <div className="md-chart" ref={box}>
      <svg width={width} height={height} role="img" aria-label={t(field === 'views' ? 'Daily views over {n} days, peak {peak}' : 'Daily engagement over {n} days, peak {peak}', { n: daily.length, peak: compact(Math.max(...daily.map(d => d.value))) })} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {ticks.map(tick => (
          <g key={tick}>
            <line x1={pad.l} x2={width - pad.r} y1={y(tick)} y2={y(tick)} className="md-chart-grid" />
            <text x={pad.l - 8} y={y(tick) + 4} textAnchor="end" className="md-chart-axis">{compact(tick)}</text>
          </g>
        ))}
        {daily.map((d, i) => (i % labelEvery === 0 ? <text key={d.date} x={x(i)} y={height - 6} textAnchor="middle" className="md-chart-axis">{Number(d.date.slice(5, 7))}/{Number(d.date.slice(8, 10))}</text> : null))}
        <path d={area} className="md-chart-area" />
        <path d={line} className="md-chart-line" pathLength="1" />
        {point ? (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={height - pad.b} className="md-chart-cross" />
            <circle cx={x(hover)} cy={y(point.value)} r="4.5" className="md-chart-dot" />
          </g>
        ) : null}
      </svg>
      {point ? (
        <div className="md-chart-tip" style={{ left: Math.min(x(hover) + 12, width - 150), top: Math.max(y(point.value) - 56, 0) }}>
          <small>{fmtDate(`${point.date}T12:00:00`)}</small>
          <b>{field === 'views' ? count(point.value, '1 view', '{n} views') : count(point.value, '1 engagement', '{n} engagements')}</b>
          {field === 'views' ? <small>{count(point.engaged, '1 engagement', '{n} engagements')}</small> : null}
        </div>
      ) : null}
    </div>
  )
}

function TrendNote({ skipped }) {
  const text = t('Imported posts show running totals on their publish day') + (skipped ? t('; {n} manual entries for the same posts are not counted twice', { n: skipped }) : '')
  return <span className="md-tile-meta" title={text}>{text}</span>
}

function addMetric(items) {
  setDesk({
    dialog: {
      title: t('Add stats'),
      initial: { platform: 'Instagram', date: dayKey(new Date()) },
      fields: [
        { name: 'itemId', label: t('Piece'), type: 'select', options: [{ value: '', label: t('None') }, ...items.filter(i => !i.parentId).map(i => ({ value: i.id, label: displayItem(i).title.slice(0, 26) }))] },
        { name: 'platform', label: t('Platform'), type: 'select', options: platformChoices().map(v => ({ value: v, label: t(v) })) },
        { name: 'date', label: t('Date'), type: 'date', required: true },
        { name: 'views', label: t('Views / reads'), type: 'number', required: true },
        { name: 'likes', label: t('Likes'), type: 'number' },
        { name: 'comments', label: t('Comments'), type: 'number' },
        { name: 'saves', label: t('Saves'), type: 'number' },
      ],
      onSubmit: (v) => {
        const n = key => Number(v[key]) || 0
        dispatchOps([{ op: 'add_metric', itemId: v.itemId || null, platform: v.platform, date: new Date(`${v.date}T12:00:00`).toISOString(), views: n('views'), likes: n('likes'), comments: n('comments'), saves: n('saves') }], { label: t('Add stats') })
      },
    },
  })
}

/** Platform name, matched case-insensitively. */
function platformOf(name) {
  const value = String(name ?? '').toLowerCase()
  return PLATFORMS.find(p => p.toLowerCase() === value)
}

/** CSV columns: date, platform, views, likes, comments, shares, saves */
export function parseCsv(text) {
  const ops = []
  const errors = []
  text.trim().split(/\r?\n/).forEach((line, index) => {
    const cols = line.split(/[,\t]/).map(c => c.trim())
    if (index === 0 && !/\d/.test(cols[0])) return
    const date = new Date(cols[0])
    const platform = platformOf(cols[1])
    if (Number.isNaN(date.getTime()) || !platform) {
      errors.push(index + 1)
      return
    }
    const [views, likes, comments, shares, saves] = cols.slice(2).map(v => Number(v) || 0)
    ops.push({ op: 'add_metric', platform, date: date.toISOString(), views: views ?? 0, likes: likes ?? 0, comments: comments ?? 0, shares: shares ?? 0, saves: saves ?? 0 })
  })
  return { ops, errors }
}

function importCsv() {
  setDesk({
    dialog: {
      title: t('Paste CSV'),
      submitLabel: t('Import'),
      fields: [{ name: 'csv', label: t('One row per post: date, platform, views, likes, comments, shares, saves'), type: 'textarea', rows: 7, required: true, placeholder: t('2026-10-30,Instagram,3200,120,18,40,66') }],
      onSubmit: (values) => {
        const { ops, errors } = parseCsv(values.csv ?? '')
        const done = count(ops.length, 'Imported 1 row', 'Imported {n} rows')
        if (ops.length) dispatchOps(ops, { label: done, silent: true })
        toast(errors.length ? t('Imported {n}. Skipped rows with the wrong format: {rows}', { n: ops.length, rows: errors.slice(0, 5).join(', ') }) : done, { error: errors.length > 0, undo: !errors.length && ops.length > 0 })
      },
    },
  })
}

function Metric({ label, value, unit, wide }) {
  return <div className={`md-metric ${wide ? 'is-wide' : ''}`}><dt>{label}</dt><dd>{value}{unit ? <small>{unit}</small> : null}</dd></div>
}

export function InsightsView() {
  const items = useDesk(s => s.state.items)
  const metrics = useDesk(s => s.state.metrics)
  const skills = useDesk(s => s.state.skills)
  const [data, setData] = React.useState(null)
  const [show, setShow] = React.useState('chart')
  const [connecting, setConnecting] = React.useState(false)
  const accounts = useDesk(s => s.state.accounts)
  React.useEffect(() => {
    let alive = true
    fetchInsights().then((next) => { if (alive) setData(next) }).catch(err => toast(err.message, { error: true }))
    return () => { alive = false }
  }, [metrics, items])
  if (!data) return <div className="md-board-page"><div className="md-tile md-i-hero" /></div>
  // Once there's real data, stop treating sample-derived rules as suggestions
  const proposed = skills.filter(s => s.status === 'proposed' && (data.hasSample || !s.sample))
  // Some platforms don't expose views publicly, so compare on engagement instead
  const hasViews = data.views > 0
  const barKey = data.platforms.every(p => p.views > 0) ? 'views' : 'engaged'
  const maxBar = Math.max(1, ...data.platforms.map(p => p[barKey]))
  const realAccounts = accounts.some(row => row.externalId)
  const dialog = connecting ? <ConnectDialog onClose={() => setConnecting(false)} /> : null
  const best = data.top[0]
  const bestItem = best && items.find(i => i.id === best.id)
  const heroPic = bestItem && posterOf(displayItem(bestItem))
  const actions = (
    <div className="md-hero-actions">
      <button type="button" className="md-pill is-primary" onClick={() => setConnecting(true)}><Icon name="user" size={14} />{t('Import account')}</button>
      <button type="button" className="md-pill" onClick={() => addMetric(items)}><Icon name="plus" size={14} />{t('Add stats')}</button>
      <button type="button" className="md-pill" onClick={importCsv}><Icon name="upload" size={14} />{t('Paste CSV')}</button>
    </div>
  )
  if (!metrics.length) {
    return (
      <div className="md-board-page">
        <section className="md-tile md-i-hero is-empty">
          <div className="md-hero-copy">
            <h1 className="md-i-line">{t('Publish something and add its stats,')}<br />{t('and this page turns them into insights.')}</h1>
            {actions}
          </div>
        </section>
        {dialog}
      </div>
    )
  }
  return (
    <div className="md-board-page">
      <div className="md-insights">
        <section className="md-tile md-i-hero">
          <div className="md-hero-copy">
            <h1 className="md-i-line">
              <b>{count(data.published, '1 piece', '{n} piece{s}')}</b> {t('drew')} <b>{hasViews ? t(plural(data.views, '1 view', '{n} views'), { n: compact(data.views) }) : t(plural(data.engaged, '1 engagement', '{n} engagements'), { n: compact(data.engaged) })}</b>{best ? ',' : '.'}
              {best ? <><br />{t('led by')} {heroPic ? <img className="md-inline-pic" src={heroPic} alt="" draggable={false} /> : null} <b>{clip(best.title, 30)}</b>.</> : null}
            </h1>
            {actions}
          </div>
          <dl className="md-metrics">
            {hasViews ? <Metric label={t('Engagement rate')} value={(data.engagementRate * 100).toFixed(1)} unit="%" /> : null}
            <Metric label={t('Total engagement')} value={compact(data.engaged)} />
            {realAccounts && data.followers ? <Metric label={t('Followers')} value={compact(data.followers)} /> : <Metric label={t('Platforms')} value={data.platforms.length} unit={t('')} />}
          </dl>
          {data.hasSample ? <span className="md-i-sample">{t('Sample data')}</span> : null}
        </section>

        <section className="md-tile md-i-trend">
          <header className="md-tile-head">
            <h2>{hasViews ? t('Daily views') : t('Daily engagement')}</h2>
            {data.imported ? <TrendNote skipped={data.skipped} /> : null}
            <span className="md-grow" />
            <Segmented label={t('View')} value={show} onChange={setShow} options={[{ value: 'chart', label: t('Chart') }, { value: 'table', label: t('Table') }]} />
          </header>
          {show === 'chart' ? <div className="md-i-chart"><TrendChart daily={data.daily} field={hasViews ? 'views' : 'engaged'} /></div> : (
            <div className="md-i-table">
              <table className="md-table is-plain">
                <thead><tr><th>{t('Date')}</th>{hasViews ? <th className="is-num">{t('Views')}</th> : null}<th className="is-num">{t('Engagement')}</th></tr></thead>
                <tbody>{[...data.daily].reverse().map(d => <tr key={d.date}><td>{fmtDate(`${d.date}T12:00:00`)}</td>{hasViews ? <td className="is-num">{d.views.toLocaleString()}</td> : null}<td className="is-num">{d.engaged.toLocaleString()}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        </section>

        <section className="md-tile md-i-platforms">
          <header className="md-tile-head"><h2>{t('By platform')}</h2><span className="md-tile-meta">{barKey === 'views' ? t('Views') : t('Engagement')}</span></header>
          <ul className="md-bars" aria-label={barKey === 'views' ? t('Views by platform') : t('Engagement by platform')}>
            {data.platforms.map(platform => (
              <li key={platform.platform} title={t(platform.views ? '{platform}: {views} views, {likes} likes, {saves} saves' : '{platform}: {likes} likes, {saves} saves', { platform: t(platform.platform), views: platform.views.toLocaleString(), likes: platform.likes.toLocaleString(), saves: platform.saves.toLocaleString() })}>
                <span>{t(platform.platform)}</span>
                <b>{compact(platform[barKey])}</b>
                <span className="md-bar-track"><i style={{ width: `${(platform[barKey] / maxBar) * 100}%` }} /></span>
              </li>
            ))}
          </ul>
        </section>

        <section className="md-tile md-i-top">
          <header className="md-tile-head"><h2>{t('Top pieces')}</h2></header>
          <ol className="md-top">
            {data.top.slice(0, 5).map((row, index) => {
              const item = items.find(i => i.id === row.id)
              const poster = item && posterOf(displayItem(item))
              return (
                <li key={row.id}>
                  <button type="button" onClick={() => openItem(row.id)}>
                    <span className="md-top-rank">{index + 1}</span>
                    <span className="md-thumb">{poster ? <img src={poster} alt="" loading="lazy" /> : null}</span>
                    <span className="md-top-title"><strong>{row.title}</strong><small>{t(row.platform)} · {t('{likes} likes · {saves} saves', { likes: compact(row.likes), saves: compact(row.saves) })}</small></span>
                    <b>{row.views ? compact(row.views) : t(plural(row.engaged, '1 engagement', '{n} engagements'), { n: compact(row.engaged) })}</b>
                  </button>
                </li>
              )
            })}
          </ol>
        </section>

        <section className="md-tile md-i-advice">
          <header className="md-tile-head">
            <h2>{t('Suggestions')}</h2>
            <span className="md-grow" />
            <button type="button" className="md-pill is-small" onClick={learnSkills}><Icon name="spark" size={13} />{t('Analyze again')}</button>
          </header>
          <div className="md-i-advice-list">
            {proposed.length ? proposed.slice(0, 4).map(skill => (
              <div key={skill.id} className="md-i-tip">
                <strong>{skill.name}</strong>
                <p>{skill.evidence ?? skill.rule}</p>
                <button type="button" className="md-pill is-small" onClick={() => dispatchOps([{ op: 'update_skill', id: skill.id, status: 'active' }], { label: t('Turn on rule “{name}”', { name: skill.name }) })}>{t('Add to rules')}</button>
              </div>
            )) : <p className="md-muted">{t('Click Analyze again to find what’s working in your data.')}</p>}
          </div>
        </section>
      </div>
      {dialog}
    </div>
  )
}
