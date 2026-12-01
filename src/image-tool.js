import { randomUUID } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { imageBuffer } from './images.js'
import { tr } from './i18n.js'
import { dshHome } from './store.js'

const NAMES = ['dsh_subscriptions_image_generate', 'image_generate']
const SIZES = ['1024x1024', '1024x1536', '1536x1024', 'auto']
const QUALITIES = ['low', 'medium', 'high', 'auto']
const MAX_BYTES = 40_000_000

export function imageTool(ctx) {
  const tools = ctx.get('tools')
  if (typeof tools?.executable !== 'function' || typeof tools?.execute !== 'function' || typeof tools?.selectExecutor !== 'function') return null
  try {
    const executor = tools.selectExecutor()
    if (typeof executor?.describe !== 'function') return null
    for (const name of NAMES) {
      const definition = tools.executable(name)
      if (definition?.parameters?.properties?.prompt?.type !== 'string' || definition?.output?.schema?.properties?.paths?.type !== 'array') continue
      if (executor.describe([definition])?.schemas?.some(schema => schema.name === name)) return { tools, name }
    }
  } catch {
  }
  return null
}

async function readGeneratedImage(path, signal) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(tr('The image tool returned an invalid image path'))
  const root = await realpath(join(dshHome(), 'plugins', 'subscriptions', 'images'))
  const file = await realpath(path)
  const rel = relative(root, file)
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) throw new Error(tr('The image tool returned an invalid image path'))
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error(tr('The image is too large'))
    signal.throwIfAborted()
    const buffer = Buffer.alloc(info.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== info.size) throw new Error(tr('The image tool returned an invalid image path'))
    signal.throwIfAborted()
    return imageBuffer(buffer.subarray(0, offset))
  } finally {
    await handle.close()
  }
}

export async function generateToolImage(ctx, image, prompt, { signal } = {}) {
  try {
    const selected = imageTool(ctx)
    if (!selected) throw new Error(tr('No subscription image tool found, or the default executor does not support direct calls. Check the plugin and executor, then refresh Media Desk'))
    const args = { prompt }
    if (image.toolSize !== undefined && image.toolSize !== '') {
      if (!SIZES.includes(image.toolSize)) throw new Error(tr('This size is not supported by the subscription image tool'))
      args.size = image.toolSize
    }
    if (image.toolQuality !== undefined && image.toolQuality !== '') {
      if (!QUALITIES.includes(image.toolQuality)) throw new Error(tr('This quality is not supported by the subscription image tool'))
      args.quality = image.toolQuality
    }
    const timeout = AbortSignal.timeout(300_000)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    combined.throwIfAborted()
    const id = `media-desk:${randomUUID()}`
    const batch = await selected.tools.execute({ calls: [{ type: 'tool-call', id, name: selected.name, arguments: JSON.stringify(args) }], signal: combined })
    combined.throwIfAborted()
    const result = batch.results?.find(entry => entry.callId === id)?.result
    if (result?.isError) {
      if (result.error?.info?.code === 'UNKNOWN_TOOL') throw new Error(tr('The current tool executor does not support direct image calls. Use a native tool executor or HTTP images'))
      throw new Error(tr('Image tool failed: {reason}', { reason: String(result.error?.message ?? '').slice(0, 500) }))
    }
    const path = result?.value?.paths?.[0]
    if (result?.isError !== false || !path) throw new Error(tr('The image tool returned no image'))
    return await readGeneratedImage(path, combined)
  } catch (error) {
    const failure = new Error(error instanceof Error ? error.message : String(error), { cause: error })
    failure.name = error instanceof Error ? error.name : 'Error'
    failure.permanent = true
    throw failure
  }
}
