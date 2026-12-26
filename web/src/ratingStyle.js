// 第三方媒体评分的图标 / 配色规范（详情页评分行与分享卡片共用）。
// 颜色与 public/icons 里的官方 SVG 填充色保持一致，分档阈值遵循各站公开口径：
//   Metacritic：61–100 绿（必玩/佳作）、40–60 黄（褒贬不一）、0–39 红
//   Rotten Tomatoes：Tomatometer ≥75% 认证新鲜（红番茄 + 认证徽章）、≥60% 新鲜（红番茄）、<60% 腐烂（绿番茄泥）
//   Popcornmeter（观众分）：≥60% 热（爆米花暖黄）、<60% 不新鲜（绿）
export const PRESS_COLORS = {
  imdb: '#F5C518',
  tmdb: '#01B4E4',
  tvmaze: '#3A9AD9',
  mcGreen: '#66CC33',
  mcYellow: '#FFCC33',
  mcRed: '#FF0000',
  rtFresh: '#FA320A',
  rtCertified: '#FA320A',
  rtRotten: '#3FBF55',
  popHot: '#F9D320',
  popStale: '#3FBF55',
}

export function metacriticTier(score) {
  const v = Number(score)
  if (v >= 61) return { key: 'green', icon: '/icons/metacritic-green.svg', color: PRESS_COLORS.mcGreen }
  if (v >= 40) return { key: 'yellow', icon: '/icons/metacritic-yellow.svg', color: PRESS_COLORS.mcYellow }
  return { key: 'red', icon: '/icons/metacritic-red.svg', color: PRESS_COLORS.mcRed }
}

export function tomatometerTier(score) {
  const v = Number(score)
  if (v >= 75) return { key: 'certified', icon: '/icons/rottentomatoes-certified.svg', color: PRESS_COLORS.rtCertified }
  if (v >= 60) return { key: 'fresh', icon: '/icons/rottentomatoes.svg', color: PRESS_COLORS.rtFresh }
  return { key: 'rotten', icon: '/icons/rottentomatoes-rotten.svg', color: PRESS_COLORS.rtRotten }
}

export function popcornTier(score) {
  const v = Number(score)
  return v >= 60
    ? { key: 'hot', icon: '/icons/popcornmeter.svg', color: PRESS_COLORS.popHot }
    : { key: 'stale', icon: '/icons/popcornmeter.svg', color: PRESS_COLORS.popStale }
}

// IMDb / TMDB / TVmaze 均为 10 分制，使用各自品牌色
export const SCORE10_COLORS = {
  imdb: PRESS_COLORS.imdb,
  tmdb: PRESS_COLORS.tmdb,
  tvmaze: PRESS_COLORS.tvmaze,
}

// 个人评分（0–10 整数）：按分数分三档配色，并与卡片上的星形图标同色
//   ≥8 高：绿 · 5–7 中：黄 · ≤4 低：红
export const MY_RATING_COLORS = {
  high: '#66CC33',
  mid: '#FFCC33',
  low: '#FF0000',
}

export function myRatingTier(score) {
  const v = Number(score)
  if (v >= 8) return { key: 'high', icon: '/icons/my-rating-green.svg', color: MY_RATING_COLORS.high }
  if (v >= 5) return { key: 'mid', icon: '/icons/my-rating-yellow.svg', color: MY_RATING_COLORS.mid }
  return { key: 'low', icon: '/icons/my-rating-red.svg', color: MY_RATING_COLORS.low }
}
