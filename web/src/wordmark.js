import antonInline from '@fontsource/anton/files/anton-latin-400-normal.woff2?inline'

// 「LUMENFRAME」在 Anton 400 下的排版尺寸（font-size=200px、letter-spacing=1px、line-height=0.82 实测）：
// 字宽 1019.09、行盒高 164；字形墨迹纵向略溢出（上 5.5 / 下 3.5），所以遮罩 viewBox 上下各留 10px → 高 184。
// 下面用 em 写死宽高（5.09545em × 0.92em），与 viewBox（1019.09 × 184）等比，字号一变整体跟着缩放。
export const WORD_W = 1019.09
export const WORD_H = 184
export const WORD_TOP = -10
export const WORD_BASELINE = 166.5

// 把 Anton 以 base64 内嵌进 SVG 遮罩：SVG 被当作图片加载时拿不到页面的 @font-face，
// 只有内嵌 data URI 字体，遮罩里的字形才和页面上量出来的完全一致。
// Canvas 绘制用：同一份内嵌 Anton 字体（woff2 data URI），可注册成 FontFace 后直接 fillText
// 再以 destination-in 合成出与页眉一致的镂空字。
export const ANTON_SOURCE = antonInline

const MASK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${WORD_TOP} ${WORD_W} ${WORD_H}"><style>@font-face{font-family:'Anton';font-style:normal;font-weight:400;src:url(${antonInline}) format('woff2');}</style><text x="0" y="${WORD_BASELINE}" font-family="Anton" font-size="200" letter-spacing="1" fill="#fff">LUMENFRAME</text></svg>`
export const WORD_MASK = `url("data:image/svg+xml,${encodeURIComponent(MASK_SVG)}")`

// 与 WORD_MASK 搭配的统一字标样式：背景是抠空的字形，内容（视频 / 海报）从字里透出来。
export const WORD_MASK_STYLE = {
  width: `${WORD_W / 200}em`,
  height: `${WORD_H / 200}em`,
  WebkitMaskImage: WORD_MASK,
  maskImage: WORD_MASK,
  WebkitMaskSize: '100% 100%',
  maskSize: '100% 100%',
  WebkitMaskRepeat: 'no-repeat',
  maskRepeat: 'no-repeat',
}
