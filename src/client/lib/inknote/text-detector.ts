interface DetectedText {
  rawValue: string
}

interface InknoteTextDetector {
  detect(image: HTMLCanvasElement): Promise<DetectedText[]>
}

type TextDetectorConstructor = new () => InknoteTextDetector

export async function detectInknoteText(image: HTMLCanvasElement): Promise<string | null> {
  const view = window as unknown as { TextDetector?: TextDetectorConstructor }
  if (!view.TextDetector) return null
  const detector = new view.TextDetector()
  const results = await detector.detect(image)
  const text = results.map((item) => item.rawValue.trim()).filter(Boolean).join('\n').trim()
  return text || null
}
