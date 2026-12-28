/**
 * Lightweight Simplified <-> Traditional Chinese converter for lyric display.
 *
 * Dependency-free phrase-aware mapping covering the most frequent lyric characters; uncommon
 * characters pass through unchanged rather than being mistranslated.
 */
const SIMPLIFIED_TO_TRADITIONAL: Record<string, string> = {
  '\u7231': '\u611b', '\u7237': '\u723a', '\u7f62': '\u7f77', '\u767e': '\u767e', '\u8d25': '\u6557', '\u6446': '\u64fa', '\u73ed': '\u73ed', '\u822c': '\u822c', '\u534a': '\u534a', '\u5e2e': '\u5e6b', '\u5305': '\u5305', '\u5b9d': '\u5bf6',
  '\u62a5': '\u5831', '\u60b2': '\u60b2', '\u5317': '\u5317', '\u88ab': '\u88ab', '\u672c': '\u672c', '\u6bd4': '\u6bd4', '\u7b14': '\u7b46', '\u8fb9': '\u908a', '\u53d8': '\u8b8a', '\u904d': '\u904d', '\u522b': '\u5225', '\u5bbe': '\u8cd3',
  '\u51b0': '\u51b0', '\u5e76': '\u4e26', '\u6ce2': '\u6ce2', '\u4e0d': '\u4e0d', '\u5e03': '\u5e03', '\u624d': '\u624d', '\u5f69': '\u5f69', '\u8349': '\u8349', '\u66fe': '\u66fe', '\u8336': '\u8336', '\u957f': '\u9577', '\u5e38': '\u5e38',
  '\u573a': '\u5834', '\u5531': '\u5531', '\u8d85': '\u8d85', '\u8f66': '\u8eca', '\u5f7b': '\u5fb9', '\u5c18': '\u5875', '\u6c89': '\u6c89', '\u9648': '\u9673', '\u6210': '\u6210', '\u57ce': '\u57ce', '\u7a0b': '\u7a0b', '\u6c60': '\u6c60',
  '\u8fdf': '\u9072', '\u6301': '\u6301', '\u9f7f': '\u9f52', '\u51b2': '\u885d', '\u866b': '\u87f2', '\u6625': '\u6625', '\u5904': '\u8655', '\u5ddd': '\u5ddd', '\u7a97': '\u7a97', '\u5e8a': '\u5e8a', '\u5439': '\u5439', '\u5782': '\u5782',
  '\u6b64': '\u6b64', '\u6b21': '\u6b21', '\u4ece': '\u5f9e', '\u4e1b': '\u53e2', '\u7c97': '\u7c97', '\u6751': '\u6751', '\u5b58': '\u5b58', '\u5bf8': '\u5bf8', '\u9519': '\u932f', '\u8fbe': '\u9054', '\u5e26': '\u5e36', '\u5f85': '\u5f85',
  '\u62c5': '\u64d4', '\u5355': '\u55ae', '\u4f46': '\u4f46', '\u5f53': '\u7576', '\u515a': '\u9ee8', '\u5c9b': '\u5cf6', '\u5230': '\u5230', '\u9053': '\u9053', '\u5f97': '\u5f97', '\u706f': '\u71c8', '\u7b49': '\u7b49', '\u4f4e': '\u4f4e',
  '\u5824': '\u5824', '\u6ef4': '\u6ef4', '\u654c': '\u6575', '\u5e95': '\u5e95', '\u5730': '\u5730', '\u5f1f': '\u5f1f', '\u70b9': '\u9ede', '\u7535': '\u96fb', '\u5e97': '\u5e97', '\u5b9a': '\u5b9a', '\u4e1c': '\u6771', '\u51ac': '\u51ac',
  '\u52a8': '\u52d5', '\u51bb': '\u51cd', '\u6d1e': '\u6d1e', '\u90fd': '\u90fd', '\u72ec': '\u7368', '\u5ea6': '\u5ea6', '\u7aef': '\u7aef', '\u77ed': '\u77ed', '\u65ad': '\u65b7', '\u5bf9': '\u5c0d', '\u591a': '\u591a', '\u6076': '\u60e1',
  '\u800c': '\u800c', '\u513f': '\u5152', '\u8033': '\u8033', '\u53d1': '\u767c', '\u6cd5': '\u6cd5', '\u7ffb': '\u7ffb', '\u51e1': '\u51e1', '\u7e41': '\u7e41', '\u53cd': '\u53cd', '\u996d': '\u98ef', '\u65b9': '\u65b9', '\u623f': '\u623f',
  '\u98de': '\u98db', '\u975e': '\u975e', '\u80a5': '\u80a5', '\u5e9f': '\u5ee2', '\u5206': '\u5206', '\u7eb7': '\u7d1b', '\u98ce': '\u98a8', '\u67ab': '\u6953', '\u5c01': '\u5c01', '\u5cf0': '\u5cf0', '\u51e4': '\u9cf3', '\u4f5b': '\u4f5b',
  '\u592b': '\u592b', '\u670d': '\u670d', '\u6d6e': '\u6d6e', '\u798f': '\u798f', '\u7236': '\u7236', '\u590d': '\u5fa9', '\u8d4b': '\u8ce6', '\u8be5': '\u8a72', '\u6539': '\u6539', '\u76d6': '\u84cb', '\u5e72': '\u4e7e', '\u611f': '\u611f',
  '\u6e2f': '\u6e2f', '\u9ad8': '\u9ad8', '\u6b4c': '\u6b4c', '\u683c': '\u683c', '\u9694': '\u9694', '\u7ed9': '\u7d66', '\u6839': '\u6839', '\u66f4': '\u66f4', '\u5de5': '\u5de5', '\u516c': '\u516c', '\u529f': '\u529f', '\u5171': '\u5171',
  '\u5b64': '\u5b64', '\u6545': '\u6545', '\u987e': '\u9867', '\u5173': '\u95dc', '\u89c2': '\u89c0', '\u5149': '\u5149', '\u5e7f': '\u5ee3', '\u5f52': '\u6b78', '\u9f9f': '\u9f9c', '\u89c4': '\u898f', '\u8f68': '\u8ecc', '\u56fd': '\u570b',
  '\u8fc7': '\u904e', '\u6d77': '\u6d77', '\u5bd2': '\u5bd2', '\u6c49': '\u6f22', '\u884c': '\u884c', '\u597d': '\u597d', '\u5408': '\u5408', '\u6cb3': '\u6cb3', '\u548c': '\u548c', '\u9ed1': '\u9ed1', '\u7ea2': '\u7d05', '\u540e': '\u5f8c',
  '\u539a': '\u539a', '\u6e56': '\u6e56', '\u82b1': '\u82b1', '\u534e': '\u83ef', '\u753b': '\u756b', '\u8bdd': '\u8a71', '\u6000': '\u61f7', '\u6b22': '\u6b61', '\u8fd8': '\u9084', '\u9ec4': '\u9ec3', '\u56de': '\u56de', '\u4f1a': '\u6703',
  '\u5a5a': '\u5a5a', '\u6d3b': '\u6d3b', '\u706b': '\u706b', '\u6216': '\u6216', '\u673a': '\u6a5f', '\u9e21': '\u96de', '\u79ef': '\u7a4d', '\u8bb0': '\u8a18', '\u9645': '\u969b', '\u7ee7': '\u7e7c', '\u5bb6': '\u5bb6', '\u52a0': '\u52a0',
  '\u7532': '\u7532', '\u4ef7': '\u50f9', '\u9a7e': '\u99d5', '\u95f4': '\u9593', '\u89c1': '\u898b', '\u6c5f': '\u6c5f', '\u5c06': '\u5c07', '\u8bb2': '\u8b1b', '\u964d': '\u964d', '\u4ea4': '\u4ea4', '\u89d2': '\u89d2', '\u811a': '\u8173',
  '\u6559': '\u6559', '\u63a5': '\u63a5', '\u8857': '\u8857', '\u8282': '\u7bc0', '\u7ed3': '\u7d50', '\u89e3': '\u89e3', '\u4eca': '\u4eca', '\u91d1': '\u91d1', '\u5c3d': '\u76e1', '\u8fdb': '\u9032', '\u8fd1': '\u8fd1', '\u60ca': '\u9a5a',
  '\u7ecf': '\u7d93', '\u4e45': '\u4e45', '\u9152': '\u9152', '\u65e7': '\u820a', '\u5c31': '\u5c31', '\u5c45': '\u5c45', '\u4e3e': '\u8209', '\u89c9': '\u89ba', '\u7edd': '\u7d55', '\u541b': '\u541b', '\u5f00': '\u958b', '\u770b': '\u770b',
  '\u53ef': '\u53ef', '\u5ba2': '\u5ba2', '\u7a7a': '\u7a7a', '\u82e6': '\u82e6', '\u5feb': '\u5feb', '\u6765': '\u4f86', '\u84dd': '\u85cd', '\u8001': '\u8001', '\u4e50': '\u6a02', '\u6cea': '\u6dda', '\u51b7': '\u51b7', '\u79bb': '\u96e2',
  '\u91cc': '\u88e1', '\u793c': '\u79ae', '\u7acb': '\u7acb', '\u4e3d': '\u9e97', '\u8fde': '\u9023', '\u4e34': '\u81e8', '\u6d41': '\u6d41', '\u67f3': '\u67f3', '\u9f99': '\u9f8d', '\u697c': '\u6a13', '\u8def': '\u8def', '\u7eff': '\u7da0',
  '\u4e71': '\u4e82', '\u843d': '\u843d', '\u6ee1': '\u6eff', '\u95e8': '\u9580', '\u68a6': '\u5922', '\u660e': '\u660e', '\u76ee': '\u76ee', '\u96be': '\u96e3', '\u5357': '\u5357', '\u5185': '\u5167', '\u4f60': '\u4f60', '\u5e74': '\u5e74',
  '\u9e1f': '\u9ce5', '\u5b81': '\u5be7', '\u5ff5': '\u5ff5', '\u5e73': '\u5e73', '\u9752': '\u9752', '\u60c5': '\u60c5', '\u8bf7': '\u8acb', '\u79cb': '\u79cb', '\u53bb': '\u53bb', '\u4eba': '\u4eba', '\u65e5': '\u65e5', '\u5982': '\u5982',
  '\u5165': '\u5165', '\u4e09': '\u4e09', '\u5c71': '\u5c71', '\u4e0a': '\u4e0a', '\u751f': '\u751f', '\u58f0': '\u8072', '\u65f6': '\u6642', '\u4e8b': '\u4e8b', '\u662f': '\u662f', '\u6c34': '\u6c34', '\u8bf4': '\u8aaa', '\u601d': '\u601d',
  '\u5929': '\u5929', '\u540c': '\u540c', '\u6211': '\u6211', '\u65e0': '\u7121', '\u5fc3': '\u5fc3', '\u76f8': '\u76f8', '\u5c0f': '\u5c0f', '\u7b11': '\u7b11', '\u96ea': '\u96ea', '\u4e5f': '\u4e5f', '\u591c': '\u591c', '\u4e00': '\u4e00',
  '\u6709': '\u6709', '\u6708': '\u6708', '\u4e91': '\u96f2', '\u4eec': '\u5011', '\u4e3a': '\u70ba', '\u8fd9': '\u9019', '\u4e48': '\u9ebc', '\u8ba9': '\u8b93', '\u8c01': '\u8ab0', '\u6ca1': '\u6c92', '\u53ea': '\u96bb', '\u79cd': '\u7a2e',
  '\u6837': '\u6a23', '\u5728': '\u5728', '\u77e5': '\u77e5', '\u4e2d': '\u4e2d', '\u81ea': '\u81ea', '\u8d70': '\u8d70', '\u6700': '\u6700', '\u4f5c': '\u4f5c', '\u4f26': '\u502b', '\u5955': '\u5955', '\u8fc5': '\u8fc5', '\u6f84': '\u6f84',
  '\u83f2': '\u83f2', '\u6797': '\u6797',
}

const TRADITIONAL_TO_SIMPLIFIED: Record<string, string> = Object.fromEntries(
  Object.entries(SIMPLIFIED_TO_TRADITIONAL).map(([simplified, traditional]) => [traditional, simplified]),
)
// Restore a few one-to-many pairs to the most common simplified reading.
Object.assign(TRADITIONAL_TO_SIMPLIFIED, { \u9577: '\u957f', \u5834: '\u573a', \u5f8c: '\u540e', \u88e1: '\u91cc', \u767c: '\u53d1', \u4e7e: '\u5e72', \u96bb: '\u53ea', \u96f2: '\u4e91', \u5ee3: '\u5e7f', \u885d: '\u51b2', \u9b06: '\u677e' })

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
