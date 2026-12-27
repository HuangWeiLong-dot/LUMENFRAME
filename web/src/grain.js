// 与长廊（FilmFooter）完全一致的全屏胶片颗粒贴图：160×160 单色随机噪点，
// 供 .lf-artfoot-grain 的 --lf-grain 使用。全局只生成一次并缓存。
let cachedGrainUrl = null

export function getCorridorGrainUrl() {
  if (cachedGrainUrl) return cachedGrainUrl
  try {
    const size = 160
    const c = document.createElement('canvas')
    c.width = size
    c.height = size
    const ctx = c.getContext('2d')
    if (!ctx) return ''
    const img = ctx.createImageData(size, size)
    const d = img.data
    for (let i = 0; i < d.length; i += 4) {
      const v = (Math.random() * 255) | 0
      d[i] = v
      d[i + 1] = v
      d[i + 2] = v
      d[i + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
    cachedGrainUrl = `url("${c.toDataURL('image/png')}")`
    return cachedGrainUrl
  } catch {
    return ''
  }
}
