import { describe, expect, it } from 'vitest'
import { FLOW_EXPORT_PALETTES, buildExportSvg, readFlowPalette } from './flow-export'

describe('flow export themes', () => {
  const nodes = [{ id: 'users', x: 0, y: 0, width: 180, height: 80 }]
  const exportNode = () => ({ title: 'users', lines: ['PK id integer'] })

  it('uses fixed light and dark palettes independent of document theme', () => {
    expect(readFlowPalette('light')).toEqual(FLOW_EXPORT_PALETTES.light)
    expect(readFlowPalette('dark')).toEqual(FLOW_EXPORT_PALETTES.dark)
    const lightSvg = buildExportSvg(nodes, [], exportNode, FLOW_EXPORT_PALETTES.light).svg
    const darkSvg = buildExportSvg(nodes, [], exportNode, FLOW_EXPORT_PALETTES.dark).svg
    expect(lightSvg).toContain('fill="#ffffff"')
    expect(darkSvg).toContain('fill="#09090b"')
    expect(darkSvg).toContain('fill="#18181b"')
    expect(lightSvg).not.toBe(darkSvg)
  })
})