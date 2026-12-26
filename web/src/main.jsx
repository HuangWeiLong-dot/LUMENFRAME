import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// 自托管字体（按 unicode-range 分包，只下载用到的字形）。
// 必须早于 index.css 引入，保证字体栈引用时 @font-face 已注册。
// Inter 原先走 fonts.googleapis.com 的阻塞样式表 + fonts.gstatic.com 的 woff2，
// 在移动端实测占关键路径 450ms + 1097ms（且是两个第三方源）；自托管后与中文同一来源。
import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-sc'
// 展示字体（均为无衬线，不做粗细对比的衬线字）：
// - Jost：几何无衬线（Futura 气质），顶栏字标与英文片名标题
// - Anton：首页巨幅滚动字（粗窄体，参考 Shakey Graves）
// 中文由 Noto Sans SC 兜底，与 Jost 的几何无衬线气质一致。
import '@fontsource-variable/jost'
import '@fontsource/anton/latin-400.css'
import App from './App.jsx'
import './index.css'
import './author-avatar.js'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
)
