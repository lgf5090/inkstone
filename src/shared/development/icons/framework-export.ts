import { buildComponentName, buildReactCode, buildSvelteCode, buildSvgString, buildVueCode, type IconCodegenContext } from './codegen'

export type IconFramework = 'react' | 'vue' | 'svelte' | 'angular'

export interface FrameworkIconInput {
  id: string
  name: string
  viewBox: string
  body: string
  license: string
  sourceUrl: string
}

function slugify(name: string, fallback: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return slug || `icon-${fallback.slice(0, 8)}`
}

function uniqueSlugs(items: readonly FrameworkIconInput[]): string[] {
  const used = new Map<string, number>()
  return items.map((item) => {
    const base = slugify(item.name, item.id)
    const count = used.get(base) ?? 0
    used.set(base, count + 1)
    return count === 0 ? base : `${base}-${count + 1}`
  })
}

function contextFor(item: FrameworkIconInput, slug: string): IconCodegenContext {
  return {
    body: item.body,
    viewBox: item.viewBox || '0 0 24 24',
    size: 24,
    strokeWidth: 2,
    color: 'currentColor',
    slug,
  }
}

function angularCode(context: IconCodegenContext): string {
  const name = `${buildComponentName(context.slug)}Component`
  const template = buildSvgString(context).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
  return `import { Component, Input } from "@angular/core"\n\n@Component({\n  selector: "app-${context.slug}",\n  template: \`${template}\`,\n})\nexport class ${name} {\n  @Input() size = ${context.size}\n}`
}

export function buildFrameworkFiles(
  framework: IconFramework,
  items: readonly FrameworkIconInput[],
  generatedAt: string,
): Record<string, string> {
  const slugs = uniqueSlugs(items)
  const files: Record<string, string> = {}
  const exportsList: string[] = []
  const packageNames: Record<IconFramework, string> = {
    react: '@inkstone/icons-react',
    vue: '@inkstone/icons-vue',
    svelte: '@inkstone/icons-svelte',
    angular: '@inkstone/icons-angular',
  }
  const peerDependencies: Record<IconFramework, Record<string, string>> = {
    react: { react: '>=18', typescript: '>=5' },
    vue: { vue: '>=3' },
    svelte: { svelte: '>=4' },
    angular: { '@angular/core': '>=16' },
  }
  items.forEach((item, index) => {
    const slug = slugs[index]!
    const context = contextFor(item, slug)
    const component = buildComponentName(slug)
    if (framework === 'react') {
      files[`components/${component}.tsx`] = buildReactCode(context)
      exportsList.push(`export { ${component} } from "./components/${component}"`)
    } else if (framework === 'vue') {
      files[`components/${component}.vue`] = buildVueCode(context)
      exportsList.push(`export { default as ${component} } from "./components/${component}.vue"`)
    } else if (framework === 'svelte') {
      files[`components/${component}.svelte`] = buildSvelteCode(context)
      exportsList.push(`export { default as ${component} } from "./components/${component}.svelte"`)
    } else {
      files[`components/${slug}.component.ts`] = angularCode(context)
      exportsList.push(`export { ${component}Component } from "./components/${slug}.component"`)
    }
  })
  files['types.ts'] = framework === 'react'
    ? `import type { SVGProps } from "react"\nexport type IconProps = SVGProps<SVGSVGElement> & { size?: number; title?: string }\n`
    : `export interface IconProps {\n  size?: number\n  title?: string\n  class?: string\n}\n`
  files['index.ts'] = `${exportsList.join('\n')}\nexport type { IconProps } from "./types"\n`
  files['package.json'] = JSON.stringify({
    name: packageNames[framework],
    version: '1.0.0',
    type: 'module',
    sideEffects: false,
    main: './index.ts',
    types: './index.ts',
    peerDependencies: peerDependencies[framework],
  }, null, 2)
  files['README.md'] = `# Inkstone ${framework} icons\n\nGenerated ${generatedAt}.\n\n\`\`\`ts\nimport { Icon } from "./index"\n\`\`\`\n`
  files['LICENSES.json'] = JSON.stringify({
    generatedAt,
    framework,
    assets: items.map((item) => ({ id: item.id, name: item.name, license: item.license, sourceUrl: item.sourceUrl })),
  }, null, 2)
  return files
}