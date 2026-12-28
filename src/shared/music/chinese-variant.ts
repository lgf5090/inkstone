/**
 * Lightweight Simplified <-> Traditional Chinese converter for lyric display.
 *
 * Dependency-free phrase-aware mapping covering the most frequent lyric characters; uncommon
 * characters pass through unchanged rather than being mistranslated.
 */
const SIMPLIFIED_TO_TRADITIONAL: Record<string, string> = {
  爱: '愛', 爷: '爺', 罢: '罷', 百: '百', 败: '敗', 摆: '擺', 班: '班', 般: '般', 半: '半', 帮: '幫', 包: '包', 宝: '寶',
  报: '報', 悲: '悲', 北: '北', 被: '被', 本: '本', 比: '比', 笔: '筆', 边: '邊', 变: '變', 遍: '遍', 别: '別', 宾: '賓',
  冰: '冰', 并: '並', 波: '波', 不: '不', 布: '布', 才: '才', 彩: '彩', 草: '草', 曾: '曾', 茶: '茶', 长: '長', 常: '常',
  场: '場', 唱: '唱', 超: '超', 车: '車', 彻: '徹', 尘: '塵', 沉: '沉', 陈: '陳', 成: '成', 城: '城', 程: '程', 池: '池',
  迟: '遲', 持: '持', 齿: '齒', 冲: '衝', 虫: '蟲', 春: '春', 处: '處', 川: '川', 窗: '窗', 床: '床', 吹: '吹', 垂: '垂',
  此: '此', 次: '次', 从: '從', 丛: '叢', 粗: '粗', 村: '村', 存: '存', 寸: '寸', 错: '錯', 达: '達', 带: '帶', 待: '待',
  担: '擔', 单: '單', 但: '但', 当: '當', 党: '黨', 岛: '島', 到: '到', 道: '道', 得: '得', 灯: '燈', 等: '等', 低: '低',
  堤: '堤', 滴: '滴', 敌: '敵', 底: '底', 地: '地', 弟: '弟', 点: '點', 电: '電', 店: '店', 定: '定', 东: '東', 冬: '冬',
  动: '動', 冻: '凍', 洞: '洞', 都: '都', 独: '獨', 度: '度', 端: '端', 短: '短', 断: '斷', 对: '對', 多: '多', 恶: '惡',
  而: '而', 儿: '兒', 耳: '耳', 发: '發', 法: '法', 翻: '翻', 凡: '凡', 繁: '繁', 反: '反', 饭: '飯', 方: '方', 房: '房',
  飞: '飛', 非: '非', 肥: '肥', 废: '廢', 分: '分', 纷: '紛', 风: '風', 枫: '楓', 封: '封', 峰: '峰', 凤: '鳳', 佛: '佛',
  夫: '夫', 服: '服', 浮: '浮', 福: '福', 父: '父', 复: '復', 赋: '賦', 该: '該', 改: '改', 盖: '蓋', 干: '乾', 感: '感',
  港: '港', 高: '高', 歌: '歌', 格: '格', 隔: '隔', 给: '給', 根: '根', 更: '更', 工: '工', 公: '公', 功: '功', 共: '共',
  孤: '孤', 故: '故', 顾: '顧', 关: '關', 观: '觀', 光: '光', 广: '廣', 归: '歸', 龟: '龜', 规: '規', 轨: '軌', 国: '國',
  过: '過', 海: '海', 寒: '寒', 汉: '漢', 行: '行', 好: '好', 合: '合', 河: '河', 和: '和', 黑: '黑', 红: '紅', 后: '後',
  厚: '厚', 湖: '湖', 花: '花', 华: '華', 画: '畫', 话: '話', 怀: '懷', 欢: '歡', 还: '還', 黄: '黃', 回: '回', 会: '會',
  婚: '婚', 活: '活', 火: '火', 或: '或', 机: '機', 鸡: '雞', 积: '積', 记: '記', 际: '際', 继: '繼', 家: '家', 加: '加',
  甲: '甲', 价: '價', 驾: '駕', 间: '間', 见: '見', 江: '江', 将: '將', 讲: '講', 降: '降', 交: '交', 角: '角', 脚: '腳',
  教: '教', 接: '接', 街: '街', 节: '節', 结: '結', 解: '解', 今: '今', 金: '金', 尽: '盡', 进: '進', 近: '近', 惊: '驚',
  经: '經', 久: '久', 酒: '酒', 旧: '舊', 就: '就', 居: '居', 举: '舉', 觉: '覺', 绝: '絕', 君: '君', 开: '開', 看: '看',
  可: '可', 客: '客', 空: '空', 苦: '苦', 快: '快', 来: '來', 蓝: '藍', 老: '老', 乐: '樂', 泪: '淚', 冷: '冷', 离: '離',
  里: '裡', 礼: '禮', 立: '立', 丽: '麗', 连: '連', 临: '臨', 流: '流', 柳: '柳', 龙: '龍', 楼: '樓', 路: '路', 绿: '綠',
  乱: '亂', 落: '落', 满: '滿', 门: '門', 梦: '夢', 明: '明', 目: '目', 难: '難', 南: '南', 内: '內', 你: '你', 年: '年',
  鸟: '鳥', 宁: '寧', 念: '念', 平: '平', 青: '青', 情: '情', 请: '請', 秋: '秋', 去: '去', 人: '人', 日: '日', 如: '如',
  入: '入', 三: '三', 山: '山', 上: '上', 生: '生', 声: '聲', 时: '時', 事: '事', 是: '是', 水: '水', 说: '說', 思: '思',
  天: '天', 同: '同', 我: '我', 无: '無', 心: '心', 相: '相', 小: '小', 笑: '笑', 雪: '雪', 也: '也', 夜: '夜', 一: '一',
  有: '有', 月: '月', 云: '雲', 们: '們', 为: '為', 这: '這', 么: '麼', 让: '讓', 谁: '誰', 没: '沒', 只: '隻', 种: '種',
  样: '樣', 在: '在', 知: '知', 中: '中', 自: '自', 走: '走', 最: '最', 作: '作', 伦: '倫', 奕: '奕', 迅: '迅', 澄: '澄',
  菲: '菲', 林: '林',
}

const TRADITIONAL_TO_SIMPLIFIED: Record<string, string> = Object.fromEntries(
  Object.entries(SIMPLIFIED_TO_TRADITIONAL).map(([simplified, traditional]) => [traditional, simplified]),
)
// Restore a few one-to-many pairs to the most common simplified reading.
Object.assign(TRADITIONAL_TO_SIMPLIFIED, { 長: '长', 場: '场', 後: '后', 裡: '里', 發: '发', 乾: '干', 隻: '只', 雲: '云', 廣: '广', 衝: '冲', 鬆: '松' })

export function toSimplified(text: string): string {
  return [...text].map((char) => TRADITIONAL_TO_SIMPLIFIED[char] ?? char).join('')
}

export function toTraditional(text: string): string {
  return [...text].map((char) => SIMPLIFIED_TO_TRADITIONAL[char] ?? char).join('')
}

export function convertScript(text: string, variant?: 'original' | 'simplified' | 'traditional'): string {
  if (variant === 'simplified') return toSimplified(text)
  if (variant === 'traditional') return toTraditional(text)
  return text
}

/** Pair romanization lines with lyric lines by timestamp (or 1:1 index order when timestamps absent). */
export function alignRomanizationLines(
  lines: readonly { startTime: number; fullText?: string }[],
  romaText?: string,
): (string | undefined)[] {
  if (!romaText?.trim() || lines.length === 0) return lines.map(() => undefined)
  const rawLines = romaText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const timed: Array<{ ms: number; text: string }> = []
  const untimed: string[] = []
  for (const raw of rawLines) {
    const match = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.*)$/.exec(raw)
    if (match) {
      const fraction = (match[3] ?? '0').padEnd(3, '0').slice(0, 3)
      timed.push({ ms: Number(match[1]) * 60_000 + Number(match[2]) * 1000 + Number(fraction), text: match[4].trim() })
    } else {
      untimed.push(raw)
    }
  }
  if (timed.length > 0) {
    return lines.map((line) => {
      let best: string | undefined
      let bestDelta = Infinity
      for (const entry of timed) {
        const delta = Math.abs(entry.ms - line.startTime)
        if (delta < bestDelta) { bestDelta = delta; best = entry.text }
      }
      return bestDelta <= 600 ? best : undefined
    })
  }
  const nonEmpty = untimed.filter(Boolean)
  if (nonEmpty.length === lines.length) return lines.map((_, index) => nonEmpty[index])
  let cursor = 0
  return lines.map((line) => (line.fullText && String(line.fullText).trim() ? nonEmpty[cursor++] : undefined))
}
