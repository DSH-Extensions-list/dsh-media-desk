// One-click drafting pipeline: article -> title and visual plan -> cover, images, storyboard.
// The job runs in the Host, so closing the page doesn't stop it, and every generated image is written to disk once.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { draftFormat, productionSettings } from './draft-brief.js'
import { articlePrompts, extractJson, fallbackArticle, fallbackPlan, planPrompts, shortCoverText } from './ai.js'
import { tr } from './i18n.js'
import { coverPrompt, figurePrompt, shotPrompt } from './images.js'
import { newId } from './ops.js'
import { imageReady } from './settings.js'

const CONCURRENCY = 3
// If the model stalls without emitting text, switch to the draft on time so the progress bar doesn't spin forever
const TEXT_TIMEOUT_MS = 240_000
const RETRY_WAIT_MS = [6000, 14000]

function splitTitle(markdown, fallback) {
  const match = /^\s*#\s+(.+)\n?/.exec(markdown)
  if (!match) return { title: fallback, article: markdown.trim() }
  return { title: match[1].trim(), article: markdown.slice(match[0].length).trim() }
}

/** Model plans are untrusted: keep only the fields we need and cut the counts to the settings. */
export function normalizePlan(plan, settings, title) {
  const text = (value, max = 400) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
  const images = (Array.isArray(plan?.images) ? plan.images : []).slice(0, settings.imageCount).map(row => ({ caption: text(row?.caption, 60), anchor: text(row?.anchor, 60), prompt: text(row?.prompt, 1200) })).filter(row => row.prompt)
  const shots = (Array.isArray(plan?.shots) ? plan.shots : []).slice(0, settings.shotCount).map((row, index) => ({
    no: index + 1, shot: text(row?.shot, 12) || tr('Medium shot'), visual: text(row?.visual, 200), voice: text(row?.voice, 200),
    seconds: Number.isFinite(row?.seconds) ? Math.max(1, Math.min(60, Math.round(row.seconds))) : 5, prompt: text(row?.prompt, 1200),
  })).filter(row => row.prompt || row.visual)
  return {
    title: text(plan?.title, 60) || title,
    coverText: text(plan?.coverText, 24) || shortCoverText(title),
    facts: (Array.isArray(plan?.facts) ? plan.facts : []).map(row => text(row, 120)).filter(Boolean).slice(0, 8),
    outline: (Array.isArray(plan?.outline) ? plan.outline : []).map(row => text(row, 40)).filter(Boolean).slice(0, 6),
    cover: text(plan?.cover, 1200) || title,
    characters: text(plan?.characters, 400),
    images,
    shots,
  }
}

function parseTarget(target) {
  if (target === 'cover') return { kind: 'cover' }
  const match = /^(image|shot):(\d{1,2})$/.exec(String(target))
  return match ? { kind: match[1], index: Number(match[2]) } : null
}

function assetAt(production, target) {
  const parsed = parseTarget(target)
  if (!parsed) return null
  if (parsed.kind === 'cover') return production.cover
  return (parsed.kind === 'image' ? production.images : production.shots)?.[parsed.index] ?? null
}

function fullPrompt(production, target, asset) {
  const { kind } = parseTarget(target)
  if (kind === 'cover') return coverPrompt(asset.prompt)
  if (kind === 'image') return figurePrompt(asset.prompt)
  return shotPrompt(asset.prompt || asset.visual, production.characters)
}

/**
 * Apply edits from the conversation to the finished draft. Model output is untrusted: only these
 * fields are read, and out-of-range indices are dropped.
 * @param {object} production - The draft; mutated in place.
 * @param {object} revise - The edits the model returned.
 * @param {{canDraw?: boolean}} [options] - Without an image model, receipts only say the description was updated.
 * @returns {{receipts: string[], errors: string[], targets: string[]}} Receipts and the images that need redrawing.
 */
export function applyRevision(production, revise, { canDraw = true } = {}) {
  const receipts = []
  const errors = []
  const targets = []
  const redraw = what => (canDraw ? tr('Redrew {what}', { what }) : tr('Updated the image description for {what} (it will be redrawn once an image model is connected)', { what }))
  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
  const title = text(revise?.title, 80)
  if (title && title !== production.title) {
    production.title = title
    receipts.push(tr('Changed the title to "{title}"', { title }))
  }
  const coverText = text(revise?.coverText, 24)
  if (coverText && coverText !== production.coverText) {
    production.coverText = coverText
    receipts.push(tr('Changed the cover text to "{text}"', { text: coverText }))
  }
  if (typeof revise?.article === 'string' && revise.article.trim()) {
    production.article = revise.article.replace(/^\s*#\s+.*\n?/, '').trim().slice(0, 200000)
    receipts.push(tr('Rewrote the script'))
  } else if (Array.isArray(revise?.edits)) {
    let changed = 0
    for (const edit of revise.edits.slice(0, 20)) {
      if (typeof edit?.find !== 'string' || typeof edit?.replace !== 'string' || !edit.find) continue
      if (production.article.includes(edit.find)) {
        production.article = production.article.replace(edit.find, () => edit.replace)
        changed += 1
      } else {
        errors.push(tr('Couldn\'t find "{text}" in the script', { text: edit.find.slice(0, 16) }))
      }
    }
    if (changed) receipts.push(tr(changed === 1 ? 'Made 1 edit to the script' : 'Made {n} edits to the script', { n: changed }))
  }
  const coverPrompt = text(revise?.cover?.prompt, 1200)
  if (coverPrompt && production.cover) {
    production.cover.prompt = coverPrompt
    targets.push('cover')
    receipts.push(redraw(tr('the cover')))
  }
  for (const row of Array.isArray(revise?.images) ? revise.images.slice(0, 8) : []) {
    const image = production.images?.[Number(row?.no) - 1]
    if (!image) continue
    const caption = text(row.caption, 40)
    if (caption) image.caption = caption
    const prompt = text(row.prompt, 1200)
    if (prompt) {
      image.prompt = prompt
      targets.push(`image:${Number(row.no) - 1}`)
    }
    receipts.push(prompt ? redraw(tr('image {no}', { no: row.no })) : tr('Changed the caption of image {no}', { no: row.no }))
  }
  for (const row of Array.isArray(revise?.shots) ? revise.shots.slice(0, 24) : []) {
    const shot = production.shots?.[Number(row?.no) - 1]
    if (!shot) continue
    for (const [key, max] of [['shot', 12], ['visual', 200], ['voice', 200]]) {
      const value = text(row[key], max)
      if (value) shot[key] = value
    }
    if (Number.isFinite(row.seconds)) shot.seconds = Math.max(1, Math.min(60, Math.round(row.seconds)))
    const prompt = text(row.prompt, 1200)
    if (prompt) {
      shot.prompt = prompt
      targets.push(`shot:${Number(row.no) - 1}`)
    }
    receipts.push(prompt ? redraw(tr('shot {no}', { no: row.no })) : tr('Changed the text of shot {no}', { no: row.no }))
  }
  return { receipts, errors, targets }
}

export class Producer {
  /**
   * @param {{store: object, settings: object, callText: Function, generate: Function}} deps - Store, settings, text model and image generator.
   */
  constructor({ store, settings, callText, generate, ready = imageReady }) {
    this.store = store
    this.settings = settings
    this.callText = callText
    this.ready = ready
    this.generate = generate
    this.jobs = new Map()
    this.assets = new Set()
  }

  isRunning(id) {
    return this.jobs.has(id)
  }

  status(id) {
    const job = this.jobs.get(id)
    if (!job) return { running: false }
    // The plan streams in: show the title and shots as soon as they appear
    const plan = job.planText
    return {
      running: true,
      stage: job.stage,
      text: job.text,
      title: /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(plan)?.[1],
      visuals: [...plan.matchAll(/"visual"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]),
    }
  }

  patch(id, mutate) {
    return this.store.mutate('Studio', (state) => {
      const item = state.items.find(row => row.id === id)
      if (item?.production) mutate(item.production, item)
      return state
    }, { undoable: false })
  }

  async start(id, { withImages } = {}) {
    if (this.jobs.has(id)) return false
    const state = await this.store.read()
    const item = state.items.find(row => row.id === id)
    if (!item) throw Object.assign(new Error(tr('Can\'t find this idea')), { status: 404 })
    if (item.draftIdentity === 'brand' && !item.draftBrand?.trim()) throw Object.assign(new Error(tr('Enter the brand name before drafting.')), { status: 400 })
    const settings = await this.settings.read()
    const draw = typeof withImages === 'boolean' ? withImages : settings.generateImages !== false
    if (this.jobs.has(id)) return false
    const job = { withImages: draw, stage: 'brief', text: '', planText: '', controller: new AbortController() }
    this.jobs.set(id, job)
    await this.store.mutate('Start drafting', (draft) => {
      const target = draft.items.find(row => row.id === id)
      const { savedPath, savedHashes } = target.production ?? {}
      target.production = { ...(savedPath ? { savedPath, savedHashes } : {}), withImages: draw, status: 'running', stage: 'brief', startedAt: new Date().toISOString(), title: target.title, format: draftFormat(target), article: '', cover: null, images: [], shots: [] }
      return draft
    }, { undoable: false })
    // Don't await: the browser polls for progress
    this.run(id, job).catch(() => {}).finally(() => this.jobs.delete(id))
    return true
  }

  async cancel(id) {
    this.jobs.get(id)?.controller.abort()
  }

  async run(id, job) {
    const { signal } = job.controller
    try {
      const state = await this.store.read()
      const item = state.items.find(row => row.id === id)
      const settings = productionSettings(await this.settings.read(), item)
      const needsVisuals = draftFormat(item) !== 'post'
      const snapshot = JSON.parse(JSON.stringify(state))

      signal.throwIfAborted()
      const backup = normalizePlan(fallbackPlan(item, '', settings), settings, item.title)

      let plan
      try {
        const prompts = planPrompts(snapshot, item, settings)
        const { text } = await this.callText({ ...prompts, maxTokens: 3000, light: true, signal: AbortSignal.any([signal, AbortSignal.timeout(TEXT_TIMEOUT_MS)]), onText: (delta) => { job.planText += delta } })
        plan = normalizePlan(extractJson(text), settings, item.title)
      } catch (err) {
        if (signal.aborted) throw err
        plan = backup
      }
      // Backfill images or shots the model left out from the template; the pipeline must not lose a piece
      if (plan.images.length < settings.imageCount) plan.images = [...plan.images, ...backup.images.slice(plan.images.length)]
      if (plan.shots.length < settings.shotCount) plan.shots = [...plan.shots, ...backup.shots.slice(plan.shots.length).map((row, i) => ({ ...row, no: plan.shots.length + i + 1 }))]

      const ready = needsVisuals && job.withImages !== false && this.ready(settings)
      const initial = ready ? 'pending' : 'skipped'
      job.stage = 'making'
      await this.patch(id, (production) => {
        production.stage = 'making'
        production.title = plan.title
        production.coverText = plan.coverText
        production.facts = plan.facts
        production.outline = plan.outline
        production.characters = plan.characters
        production.cover = needsVisuals ? { prompt: plan.cover, status: initial } : null
        production.images = plan.images.map(row => ({ ...row, status: initial }))
        production.shots = plan.shots.map(row => ({ ...row, status: initial }))
        if (needsVisuals && job.withImages !== false && !ready) production.needsProvider = true
      })

      // Once the plan is settled, the article and all the visuals start together
      const writeArticle = async () => {
        let engine = 'local'
        let notice = null
        let markdown = ''
        try {
          const prompts = articlePrompts(snapshot, item, settings.voice, plan)
          const result = await this.callText({ ...prompts, maxTokens: 6000, signal: AbortSignal.any([signal, AbortSignal.timeout(TEXT_TIMEOUT_MS)]), onText: (delta) => { job.text += delta } })
          markdown = result.text
          engine = result.model
          if (!markdown.trim()) throw new Error(tr('The model returned nothing'))
        } catch (err) {
          if (signal.aborted) throw err
          markdown = fallbackArticle(snapshot, item)
          job.text = markdown
          notice = tr('No text model is connected, so here\'s an outline to start from. Check the model in DeepSeek Harness settings.')
        }
        const { article } = splitTitle(markdown, plan.title)
        await this.patch(id, (production) => {
          production.article = article
          production.aiArticle = article
          production.engine = engine
          production.notice = notice
        })
      }

      const tasks = [writeArticle()]
      if (ready) {
        const targets = ['cover', ...plan.images.map((_, i) => `image:${i}`), ...plan.shots.map((_, i) => `shot:${i}`)]
        let next = 0
        const worker = async () => {
          while (next < targets.length && !signal.aborted) {
            const target = targets[next]
            next += 1
            await this.renderAsset(id, target, settings, signal)
          }
        }
        for (let i = 0; i < CONCURRENCY; i += 1) tasks.push(worker())
      }
      await Promise.all(tasks)
      if (signal.aborted) throw new Error('cancelled')

      await this.store.mutate('Finish drafting', (draft) => {
        const target = draft.items.find(row => row.id === id)
        if (!target?.production) return draft
        target.production.status = 'done'
        target.production.stage = 'done'
        target.production.finishedAt = new Date().toISOString()
        if (['idea', 'outline'].includes(target.status)) target.status = target.scheduledAt ? 'ready' : 'draft'
        return draft
      }, { undoable: false })
    } catch (err) {
      const cancelled = signal.aborted
      await this.patch(id, (production) => {
        production.status = cancelled ? 'cancelled' : 'failed'
        production.stage = 'done'
        production.error = cancelled ? null : err.message
        for (const asset of [production.cover, ...production.images ?? [], ...production.shots ?? []]) {
          if (asset && ['pending', 'running'].includes(asset.status)) asset.status = 'idle'
        }
      })
    }
  }

  /** When the image service rate-limits (429), wait and retry at most twice; report anything else straight away. */
  async generateWithRetry(image, prompt, signal) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.generate(image, prompt, { signal })
      } catch (err) {
        const limited = err?.status === 429 || /429/.test(String(err?.message))
        if (err.permanent || !limited || attempt >= RETRY_WAIT_MS.length || signal?.aborted) throw err
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, RETRY_WAIT_MS[attempt] * (this.retryScale ?? 1))
          signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('cancelled')) }, { once: true })
        })
      }
    }
  }

  async renderAsset(id, target, settings, signal) {
    let prompt = null
    await this.patch(id, (production) => {
      const asset = assetAt(production, target)
      if (!asset) return
      asset.status = 'running'
      asset.error = null
      prompt = fullPrompt(production, target, asset)
    })
    if (!prompt) return
    try {
      const { buffer, ext } = await this.generateWithRetry(settings.image, prompt, signal)
      const name = `${newId('g')}${ext}`
      await writeFile(join(this.store.filesDir, name), buffer)
      await this.patch(id, (production) => {
        const asset = assetAt(production, target)
        if (!asset) return
        asset.status = 'done'
        asset.src = `media-desk/files/${name}`
      })
    } catch (err) {
      if (signal?.aborted) return
      await this.patch(id, (production) => {
        const asset = assetAt(production, target)
        if (!asset) return
        asset.status = 'failed'
        asset.error = err.message
      })
    }
  }

  /** Redraw a single asset. */
  async regenerate(id, target) {
    const settings = await this.settings.read()
    if (!this.ready(settings)) throw Object.assign(new Error(tr('No image model is connected yet')), { status: 400 })
    if (!parseTarget(target)) throw Object.assign(new Error(tr('Invalid target')), { status: 400 })
    const key = `${id}:${target}`
    if (this.assets.has(key)) return
    const state = await this.store.read()
    const production = state.items.find(row => row.id === id)?.production
    if (!production || !assetAt(production, target)) throw Object.assign(new Error(tr('Can\'t find this image')), { status: 404 })
    this.assets.add(key)
    await this.patch(id, (next) => { assetAt(next, target).status = 'running' })
    this.renderAsset(id, target, settings).catch(() => {}).finally(() => this.assets.delete(key))
  }

  /** After a Host restart, mark drafts left running last time as interrupted so cards stop showing "drafting". */
  async settleAll() {
    const state = await this.store.read()
    for (const item of state.items) if (item.production?.status === 'running') await this.settle(item.id)
  }

  async settle(id) {
    const state = await this.store.read()
    const production = state.items.find(row => row.id === id)?.production
    if (!production || this.jobs.has(id)) return
    const stuck = !this.anyAssetActive(id) && [production.cover, ...production.images ?? [], ...production.shots ?? []].some(asset => asset?.status === 'running')
    if (production.status !== 'running' && !stuck) return
    await this.patch(id, (next) => {
      if (next.status === 'running') {
        next.status = 'failed'
        next.stage = 'done'
        next.error = tr('The last draft was interrupted. You can start it again.')
      }
      for (const asset of [next.cover, ...next.images ?? [], ...next.shots ?? []]) {
        if (asset && ['pending', 'running'].includes(asset.status)) asset.status = 'idle'
      }
    })
  }

  anyAssetActive(id) {
    return [...this.assets].some(key => key.startsWith(`${id}:`))
  }
}
