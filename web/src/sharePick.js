import { createContext, useContext } from 'react'

// 接触印样编辑：左侧选中的格子（picking）与右侧画廊之间的桥。
// DetailStage 在右栏提供本 context；FilmGrabShots（由 App 构造后作为 sheets.filmGrab 节点挂载）
// 通过它读取「哪些图已经在印样里（ON CARD）」并把点击路由为「替换当前选中格」。
export const SharePickContext = createContext(null)
export const useSharePick = () => useContext(SharePickContext)
