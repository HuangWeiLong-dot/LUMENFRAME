// 艺术长廊「获奖清单」英文映射：豆瓣奖项接口返回的是中文颁奖礼与中文类别名，
// 长廊里一律用英文展示 —— 颁奖礼按 slug 映射，类别按下面的词典映射；
// 映射不到的颁奖礼 / 类别直接返回空串，调用方跳过，保证画面上不出现中文。

// 豆瓣颁奖礼 slug → 英文名（覆盖常见影展与工会奖）
const EN_CEREMONY = {
  Oscar: 'Academy Awards',
  'golden-globes': 'Golden Globe Awards',
  bafta: 'British Academy Film Awards',
  cannes: 'Cannes Film Festival',
  venice: 'Venice Film Festival',
  berlin: 'Berlin International Film Festival',
  sundance: 'Sundance Film Festival',
  tiff: 'Toronto International Film Festival',
  rotterdam: 'Rotterdam International Film Festival',
  cesar: 'César Awards',
  daviddidonatello: 'David di Donatello Awards',
  goya: 'Goya Awards',
  jap: 'Japan Academy Film Prize',
  'blue-dragon': 'Blue Dragon Awards',
  'golden-rooster': 'Golden Rooster Awards',
  'blue-ribbon': 'Blue Ribbon Awards',
  '100sang': 'Baeksang Arts Awards',
  daejongsang: 'Grand Bell Awards',
  afa: 'Asian Film Awards',
  dgaa: 'Directors Guild of America Awards',
  sag: 'Screen Actors Guild Awards',
  wgaa: 'Writers Guild of America Awards',
  pgaa: 'Producers Guild of America Awards',
  acea: 'American Cinema Editors Awards',
  adga: 'Art Directors Guild Awards',
  cdga: 'Costume Designers Guild Awards',
  mpse: 'Motion Picture Sound Editors Awards',
  casa: 'Cinema Audio Society Awards',
  asc: 'American Society of Cinematographers Awards',
  vesa: 'Visual Effects Society Awards',
  nyfcca: 'New York Film Critics Circle Awards',
  nbr: 'National Board of Review Awards',
  ccma: 'Critics\' Choice Awards',
  spiritawards: 'Independent Spirit Awards',
  gotham: 'Gotham Independent Film Awards',
  saturn: 'Saturn Awards',
  asa: 'Golden Satellite Awards',
  afi: 'AFI Awards',
  mtvma: 'MTV Movie & TV Awards',
  pca: 'People\'s Choice Awards',
  huabiao: 'Huabiao Awards',
  ofcsa: 'Online Film Critics Society Awards',
  sefcaa: 'Southeastern Film Critics Association Awards',
  bsfca: 'Boston Society of Film Critics Awards',
  cfcaa: 'Chicago Film Critics Association Awards',
  kcfcca: 'Kansas City Film Critics Circle Awards',
  lafca: 'Los Angeles Film Critics Association Awards',
  lfcca: 'London Film Critics\' Circle Awards',
  nsfca: 'National Society of Film Critics Awards',
}

const ordinal = (n) => {
  const v = Number(n)
  if (!Number.isFinite(v) || v <= 0) return ''
  const rem100 = v % 100
  if (rem100 >= 11 && rem100 <= 13) return `${v}th`
  const rem10 = v % 10
  return `${v}${rem10 === 1 ? 'st' : rem10 === 2 ? 'nd' : rem10 === 3 ? 'rd' : 'th'}`
}

// 颁奖礼英文标签：如 "45th Academy Awards"；没有英文映射时返回空串
export function ceremonyEn(g) {
  const en = EN_CEREMONY[g?.slug]
  if (!en) return ''
  const ord = ordinal(g?.number)
  return ord ? `${ord} ${en}` : en
}

// 类别核心名 → 英文（中文前缀如「电影类 / 电影奖 / MTV电影奖」在查找前会被剥掉）
const CAT = {
  '最佳影片': 'Best Picture',
  '最佳电影': 'Best Picture',
  '最佳剧情片': 'Best Motion Picture – Drama',
  '最佳剧情电影': 'Best Motion Picture – Drama',
  '最佳动作/冒险电影': 'Best Action / Adventure Film',
  '最佳奇幻电影': 'Best Fantasy Film',
  '最佳科幻电影': 'Best Science Fiction Film',
  '最佳动作片': 'Best Action Film',
  '最佳欧洲电影': 'Best European Film',
  '最佳英语片': 'Best English-Language Film',
  '最佳非英语片': 'Best Film Not in the English Language',
  '最佳外语片': 'Best Foreign Language Film',
  '最佳外国影片': 'Best Foreign Language Film',
  '最佳国际影片': 'Best International Feature Film',
  '最佳动画长片': 'Best Animated Feature',
  '最佳动画电影': 'Best Animated Feature',
  '最佳动画短片': 'Best Animated Short Film',
  '最佳纪录长片': 'Best Documentary Feature',
  '最佳纪录片': 'Best Documentary',
  '最佳纪录短片': 'Best Documentary Short',
  '最佳短片': 'Best Short Film',
  '最佳剧情短片': 'Best Live Action Short Film',
  '最佳真人短片': 'Best Live Action Short Film',

  '最佳导演': 'Best Director',
  '最佳电影导演': 'Best Director',
  '年度导演': 'Director of the Year',
  '最佳电影制片人奖': 'Best Producer Award',
  '最佳制片人': 'Best Producer',

  '最佳男主角': 'Best Actor',
  '最佳男演员': 'Best Actor',
  '最佳电影男主角': 'Best Actor',
  '最佳外语男演员': 'Best Foreign Actor',
  '剧情片最佳男主角': 'Best Actor in a Drama',
  '年度男主角': 'Actor of the Year',
  '最佳女主角': 'Best Actress',
  '最佳女演员': 'Best Actress',
  '最佳电影女主角': 'Best Actress',
  '最佳外语女演员': 'Best Foreign Actress',
  '最佳女配角': 'Best Supporting Actress',
  '最佳电影女配角': 'Best Supporting Actress',
  '最佳男配角': 'Best Supporting Actor',
  '最佳电影男配角': 'Best Supporting Actor',
  '剧情片最佳男配角': 'Best Supporting Actor in a Drama',
  '最佳新人男演员': 'Best Newcomer (Male)',
  '最佳新人女演员': 'Best Newcomer (Female)',
  '最具潜力男演员': 'Best Newcomer (Male)',
  '最具潜力电影主演新人': 'Best Newcomer',
  '最具突破男演员': 'Best Breakthrough Performance (Male)',
  '突破表演奖': 'Breakthrough Performance',
  '最佳群戏': 'Best Ensemble Cast',
  '最佳群像': 'Best Ensemble Cast',
  '最佳银幕搭档': 'Best On-Screen Duo',

  '最佳原创剧本': 'Best Original Screenplay',
  '最佳改编剧本': 'Best Adapted Screenplay',
  '最佳剧情改编剧本': 'Best Adapted Screenplay',
  '最佳剧本': 'Best Screenplay',
  '最佳编剧': 'Best Screenplay',
  '最佳电影编剧': 'Best Screenplay',
  '年度编剧': 'Screenwriter of the Year',

  '最佳摄影': 'Best Cinematography',
  '电影长片最佳摄影': 'Best Cinematography',
  '最佳剪辑': 'Best Film Editing',
  '最佳剪接': 'Best Film Editing',
  '最佳长片剪辑': 'Best Film Editing',
  '剧情片最佳剪辑': 'Best Film Editing (Drama)',
  '最佳艺术指导': 'Best Production Design',
  '最佳美术指导': 'Best Production Design',
  '最佳美术': 'Best Art Direction',
  '最佳美术设计': 'Best Production Design',
  '最佳电影制作设计': 'Best Production Design',
  '最佳幻想电影艺术指导': 'Best Production Design (Fantasy Film)',
  '最佳当代电影艺术指导': 'Best Production Design (Contemporary Film)',
  '最佳艺术奖': 'Best Art Award',
  '最佳照明': 'Best Lighting',
  '最佳服装设计': 'Best Costume Design',
  '最佳电影服装设计': 'Best Costume Design',
  '现代电影最佳服装设计': 'Best Costume Design (Contemporary Film)',
  '科幻/奇幻题材电影最佳服装设计': 'Best Costume Design (Sci-Fi / Fantasy)',
  '最佳造型设计': 'Best Costume & Makeup Design',
  '最佳服装造型设计': 'Best Costume & Makeup Design',
  '最佳化妆': 'Best Makeup',
  '最佳电影化妆': 'Best Makeup',
  '最佳化妆/发型': 'Best Makeup and Hairstyling',
  '最佳化妆与发型设计': 'Best Makeup and Hairstyling',

  '最佳原创配乐': 'Best Original Score',
  '最佳配乐': 'Best Original Score',
  '最佳电影配乐': 'Best Original Score',
  '最佳原创音乐': 'Best Original Score',
  '最佳音乐': 'Best Music',
  '剧情片最佳原创配乐': 'Best Original Score (Drama)',
  '最佳歌曲': 'Best Original Song',
  '最佳原创歌曲': 'Best Original Song',
  '最佳原创电影歌曲': 'Best Original Song',

  '最佳音响': 'Best Sound',
  '最佳混音': 'Best Sound Mixing',
  '最佳音效': 'Best Sound',
  '真人电影最佳音效': 'Best Sound (Live Action)',
  '最佳音效剪辑': 'Best Sound Editing',
  '电影类最佳音效剪辑': 'Best Sound Editing',
  '最佳电影音效剪辑': 'Best Sound Editing',
  '最佳外语片音效剪辑': 'Best Sound Editing (Foreign Language)',
  '最佳配乐剪辑': 'Best Music Editing',
  '最佳对白补录（ADR）剪辑': 'Best ADR Editing',
  '最佳电影对白剪辑': 'Best Dialogue Editing',
  '最佳声音设计': 'Best Sound Design',

  '最佳视觉效果': 'Best Visual Effects',
  '最佳特殊视觉效果': 'Best Visual Effects',
  '最佳电影特效': 'Best Visual Effects',
  '最佳特效电影视觉效果': 'Best Visual Effects',
  '最佳电影视觉效果合成': 'Best Visual Effects Compositing',
  '最佳电影实拍特效': 'Best Special Effects (Live Action)',
  '最佳电影模型': 'Best Miniature / Model Design',
  '最佳真人电影CG背景': 'Best Live-Action CG Background',
  '最佳动作设计': 'Best Action Choreography',

  '年度电影': 'Film of the Year',
  '年度剧情电影': 'Drama Film of the Year',
  '年度佳片': 'Film of the Year',
  '年度十佳影片': 'Top Ten Films of the Year',
  '大赏': 'Grand Prize',
  '金棕榈奖': 'Palme d\'Or',
  '金狮奖': 'Golden Lion',
  '金熊奖': 'Golden Bear',
  '评委会大奖': 'Grand Jury Prize',
  '评审团大奖': 'Grand Jury Prize',
  '观众奖': 'Audience Award',
  '观众选择奖': 'Audience Choice Award',
  '大卫特别奖': 'David Special Award',
  '优秀译制片奖': 'Outstanding Translated Film Award',
  '最佳外国影片译制奖': 'Best Dubbed Foreign Film',
  '最佳家庭媒体收藏': 'Best Home Media Collection',
  '最佳特别版发行': 'Best Special Edition Release',
  '最佳经典DVD': 'Best Classic DVD',
  '最佳蓝光碟': 'Best Blu-ray',
  '最令人印象深刻奖': 'Most Memorable Moment',
  '最佳反派': 'Best Villain',
  '最佳台词': 'Best Line',
  '最佳吻戏': 'Best Kiss',
  '最佳惊恐戏表演': 'Best Frightened Performance',
  '最佳打斗': 'Best Fight',
  '最佳舞蹈场面': 'Best Dance Sequence',
  '最佳单集剧': 'Best Single Episode',
  '电影最佳特技群戏': 'Best Stunt Ensemble',
  '最佳特技群戏': 'Best Stunt Ensemble',
  '最佳特技': 'Best Stunts',
}

// 中文类别名 → 英文；剥掉「电影类 / 电影奖 / 评论家选择电影奖」等前缀后查表，
// 查不到返回空串（调用方跳过，不展示中文）
export function categoryEn(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (CAT[s]) return CAT[s]
  const parts = s.split(/\s+/)
  if (parts.length > 1) {
    const core = parts[parts.length - 1]
    if (CAT[core]) return CAT[core]
    if (core.includes('最佳') || core.includes('年度')) {
      const stripped = core.replace(/^(剧情片|真人电影|电影长片|电影)/, '')
      if (CAT[stripped]) return CAT[stripped]
    }
  }
  return ''
}
