// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  XGET_PLATFORM_KEYS,
  XGET_PLATFORMS,
  xgetPathPrefix,
  type XgetPlatformKey,
} from '../src/shared/development/xget/catalog'
import {
  buildCommands,
  buildEcosystemCommands,
  buildProxyUrl,
  detectPlatform,
} from '../src/client/features/development/xget/utils/commands'
import { PLATFORM_DESCRIPTION_KEYS } from '../src/client/features/development/xget/utils/platform-meta'
import { PLATFORM_ICONS } from '../src/client/features/development/xget/utils/platform-icons'
import {
  getPlatformGuide,
  renderGuideCommand,
} from '../src/client/features/development/xget/utils/platform-guides'
import { EN_US_DEVELOPMENT_XGET_GUIDES } from '../src/shared/locales/en-US-development-xget-guides'
import { EN_US_DEVELOPMENT_XGET_PLATFORMS } from '../src/shared/locales/en-US-development-xget-platforms'
import { ZH_CN_DEVELOPMENT_XGET_GUIDES } from '../src/shared/locales/zh-CN-development-xget-guides'
import { ZH_CN_DEVELOPMENT_XGET_PLATFORMS } from '../src/shared/locales/zh-CN-development-xget-platforms'

const enPlatforms: Record<string, string> = { ...EN_US_DEVELOPMENT_XGET_PLATFORMS }
const zhPlatforms: Record<string, string> = { ...ZH_CN_DEVELOPMENT_XGET_PLATFORMS }
const enGuides: Record<string, string> = { ...EN_US_DEVELOPMENT_XGET_GUIDES }
const zhGuides: Record<string, string> = { ...ZH_CN_DEVELOPMENT_XGET_GUIDES }

describe('the Xget platform catalogue', () => {
  it('lists every platform with unique keys', () => {
    expect(XGET_PLATFORMS.length).toBeGreaterThan(0)
    expect(new Set(XGET_PLATFORM_KEYS).size).toBe(XGET_PLATFORMS.length)
  })

  it('describes every platform through a literal locale key', () => {
    const descriptionKeys = Object.keys(PLATFORM_DESCRIPTION_KEYS) as XgetPlatformKey[]
    expect(new Set(descriptionKeys)).toEqual(new Set(XGET_PLATFORM_KEYS))
    for (const key of descriptionKeys) {
      const localeKey = `development.xget.platform.${key.replace(/-/g, '_')}.desc`
      expect(PLATFORM_DESCRIPTION_KEYS[key]).toBe(localeKey)
      expect(enPlatforms[localeKey]).toBeTruthy()
      expect(zhPlatforms[localeKey]).toBeTruthy()
    }
  })

  it('maps the recorded brands and leaves unlisted ones to the category fallback', () => {
    expect(PLATFORM_ICONS.gh?.slug).toBe('github')
    expect(PLATFORM_ICONS['cr-docker']?.slug).toBe('docker')
    expect(PLATFORM_ICONS['ip-anthropic']?.slug).toBe('anthropic')
    expect(PLATFORM_ICONS['ip-openai']).toBeUndefined()
    expect(PLATFORM_ICONS['pypi-files']?.slug).toBe('pypi')
    expect(PLATFORM_ICONS['homebrew-bottles']?.slug).toBe('homebrew')
    expect(PLATFORM_ICONS['cr-gitpod']?.slug).toBe('gitpod')
  })
})

describe('the Xget platform guides', () => {
  const specificKeys = [
    'gh', 'gist', 'gl', 'gitea', 'codeberg', 'hf', 'npm', 'pypi', 'conda', 'maven', 'gradle', 'homebrew',
    'rubygems', 'cran', 'cpan', 'ctan', 'golang', 'nuget', 'crates', 'packagist',
    'flathub', 'debian', 'ubuntu', 'fedora', 'rocky', 'opensuse', 'arch', 'arxiv',
    'fdroid', 'jenkins', 'apache', 'sf', 'aosp', 'civitai',
    'ip-openai', 'ip-anthropic', 'ip-gemini',
  ]

  it('uses a specific guide for the 37 authored platforms', () => {
    expect(specificKeys).toHaveLength(37)
    for (const key of specificKeys) {
      expect(getPlatformGuide(key, key).summaryKey).toBe(
        `development.xget.guide.${key.replace(/-/g, '_')}.summary`,
      )
    }
  })

  it('reuses an authored guide for alias prefixes', () => {
    expect(getPlatformGuide('homebrew-api', 'Homebrew API').format).toBe(
      '{proxy}/homebrew/api/<path>',
    )
    expect(getPlatformGuide('homebrew-bottles', 'Homebrew Bottles').format).toBe(
      '{proxy}/homebrew/bottles/<path>',
    )
    expect(getPlatformGuide('pypi-files', 'PyPI Files').format).toBe('{proxy}/pypi/files/<path>')
    expect(getPlatformGuide('conda-community', 'conda Community').format).toBe(
      '{proxy}/conda/community/<path>',
    )
  })

  it('falls back to the registry, AI and generic templates', () => {
    expect(getPlatformGuide('cr-docker', 'Docker Hub').summaryKey).toBe(
      'development.xget.guide.category.registry.summary',
    )
    expect(getPlatformGuide('ip-groq', 'Groq').summaryKey).toBe(
      'development.xget.guide.category.ai.summary',
    )
    expect(getPlatformGuide('unknown-platform', 'Unknown').summaryKey).toBe(
      'development.xget.guide.category.generic.summary',
    )
  })

  it('covers the package-manager and AI setup recipes', () => {
    const commands = (key: string) =>
      getPlatformGuide(key, key)
        .sections.flatMap((section) => section.commands.map((command) => command.cmd))
        .join('\n')
    expect(commands('debian')).toContain('sudo apt update')
    expect(commands('ubuntu')).toContain('sudo apt update')
    expect(commands('fedora')).toContain('sudo dnf makecache')
    expect(commands('rocky')).toContain('sudo dnf makecache')
    expect(commands('opensuse')).toContain('sudo zypper refresh')
    expect(commands('arch')).toContain('sudo pacman -Sy')
    expect(commands('conda')).toContain('msys2')
    expect(commands('conda')).toContain('bioconda')
    expect(commands('conda')).toContain('channel_priority strict')
    expect(commands('packagist')).toContain('composer config')
    expect(commands('ctan')).toContain('tlmgr option repository')
    expect(commands('gitea')).toContain('git clone')
    expect(commands('codeberg')).toContain('git clone')
    expect(commands('gh')).toContain('git lfs pull')
    expect(commands('gh')).toContain('git push')
    expect(commands('ip-anthropic')).toContain('/v1/messages')
    expect(commands('ip-gemini')).toContain('generateContent')
    expect(commands('ip-vertexai')).toContain('GOOGLE_ACCESS_TOKEN')
    expect(commands('ip-cohere')).toContain('/v1/chat')
    expect(commands('ip-jina')).toContain('/v1/embeddings')
    expect(commands('ip-falai')).toContain('Key $FAL_KEY')
    expect(commands('ip-replicate')).toContain('/v1/predictions')
  })

  it('gives every platform a non-empty guide in both languages', () => {
    for (const platform of XGET_PLATFORMS) {
      const guide = getPlatformGuide(platform.key, platform.name)
      expect(guide.format.startsWith(`{proxy}/${xgetPathPrefix(platform.key)}/`)).toBe(true)
      expect(guide.sections.length).toBeGreaterThan(0)
      expect(enGuides[guide.summaryKey]).toBeTruthy()
      expect(zhGuides[guide.summaryKey]).toBeTruthy()
      for (const section of guide.sections) {
        expect(section.commands.length).toBeGreaterThan(0)
        expect(enGuides[section.titleKey]).toBeTruthy()
        expect(zhGuides[section.titleKey]).toBeTruthy()
        if (section.noteKey) {
          expect(enGuides[section.noteKey]).toBeTruthy()
          expect(zhGuides[section.noteKey]).toBeTruthy()
        }
        for (const command of section.commands) {
          expect(command.cmd.length).toBeGreaterThan(0)
          expect(command.cmd).toMatch(/^[\x20-\x7e\n]+$/)
          if (command.labelKey) {
            expect(enGuides[command.labelKey]).toBeTruthy()
            expect(zhGuides[command.labelKey]).toBeTruthy()
          }
        }
      }
    }
  })

  it('renders an HTTP manifest example and states the Docker limitation', () => {
    const guide = getPlatformGuide('cr-docker', 'Docker Hub')
    const rendered = guide.sections
      .flatMap((section) => section.commands.map((command) => renderGuideCommand(command.cmd, 'https://proxy.example/api/xget')))
      .join('\n')
    expect(rendered).toContain('/cr/docker/v2/<repo>/manifests/<tag>')
    expect(rendered).toContain('Accept: application/vnd.oci.image.manifest.v1+json')
    expect(rendered).not.toContain('registry-mirrors')
    expect(rendered).toContain('docker pull cannot reach it')
  })

  it('renders trusted hosts as a host name, not a proxy path', () => {
    const command = getPlatformGuide('pypi', 'PyPI').sections[1].commands[1].cmd
    expect(renderGuideCommand(command, 'http://localhost:8787/api/xget')).toBe(
      'pip config set global.trusted-host localhost:8787',
    )
  })

  it('uses a language-neutral generic URL example', () => {
    const commands = getPlatformGuide('homebrew-api', 'Homebrew API').sections.flatMap((section) =>
      section.commands.map((command) => command.cmd),
    )
    expect(commands.join('\n')).not.toContain('Original:')
    expect(commands.join('\n')).not.toContain('Accelerated:')
  })
})

describe('the Xget URL detection', () => {
  it('matches host plus path prefixes before plain hosts', () => {
    const cases: [string, string][] = [
      ['https://github.com/microsoft/vscode/archive/refs/heads/main.zip', 'gh'],
      ['https://github.com/Homebrew/homebrew-core/raw/HEAD/Formula/g/git.rb', 'homebrew'],
      ['https://formulae.brew.sh/api/formula/git.json', 'homebrew-api'],
      ['https://ghcr.io/v2/homebrew/core/git/manifests/2.39.0', 'homebrew-bottles'],
      ['https://formulae.brew.sh/formula/git', 'homebrew-api'],
      ['https://dl.fedoraproject.org/pub/fedora/linux/releases/43/Everything/x86_64/os/Packages/n/nginx-1.28.0-3.fc43.x86_64.rpm', 'fedora'],
      ['https://registry-1.docker.io/v2/library/nginx/manifests/latest', 'cr-docker'],
      ['https://api.openai.com/v1/chat/completions', 'ip-openai'],
      ['http://github.com/facebook/react', 'gh'],
    ]
    for (const [input, key] of cases) {
      expect(detectPlatform(input)?.platform.key).toBe(key)
    }
  })

  it('rejects bare platform roots without a resource path', () => {
    expect(detectPlatform('https://github.com')).toBeNull()
    expect(detectPlatform('https://github.com/')).toBeNull()
    expect(detectPlatform('https://huggingface.co')).toBeNull()
  })

  it('accepts a bare root only where the platform maps its root to a resource', () => {
    expect(detectPlatform('https://crates.io')?.platform.key).toBe('crates')
    expect(detectPlatform('https://crates.io/')?.platform.key).toBe('crates')
  })

  it('accepts only supported absolute http URLs', () => {
    expect(detectPlatform('ftp://github.com/facebook/react')).toBeNull()
    expect(detectPlatform('file:///etc/passwd')).toBeNull()
    expect(detectPlatform('not a url')).toBeNull()
    expect(detectPlatform('https://example.com/archive.zip')).toBeNull()
  })
})

describe('the Xget URL builder', () => {
  it('prefixes dotted platform keys onto the trimmed base', () => {
    expect(
      buildProxyUrl(
        'https://proxy.example/api/development/xget/',
        'ip-openai',
        '/v1/chat/completions',
        '?stream=1',
      ),
    ).toBe('https://proxy.example/api/development/xget/ip/openai/v1/chat/completions?stream=1')
    expect(
      buildProxyUrl(
        'https://proxy.example/api/development/xget',
        'cr-docker',
        '/v2/library/nginx/manifests/latest',
      ),
    ).toBe('https://proxy.example/api/development/xget/cr/docker/v2/library/nginx/manifests/latest')
  })
})

describe('the Xget download commands', () => {
  it('offers git clone only for repository roots of git platforms', () => {
    const repo = buildCommands('https://proxy.example/api/xget/gh/microsoft/vscode', 'gh')
    expect(repo.map((entry) => entry.name)).toEqual(['git clone', 'wget', 'curl', 'aria2'])
    expect(repo[0]?.command).toBe(
      "git clone 'https://proxy.example/api/xget/gh/microsoft/vscode.git'",
    )

    const trailing = buildCommands('https://proxy.example/api/xget/gh/microsoft/vscode/', 'gh')
    expect(trailing[0]?.command).toBe(
      "git clone 'https://proxy.example/api/xget/gh/microsoft/vscode.git'",
    )

    const homebrew = buildCommands('https://proxy.example/api/xget/homebrew/homebrew-core', 'homebrew')
    expect(homebrew.map((entry) => entry.name)).toContain('git clone')

    const archive = buildCommands(
      'https://proxy.example/api/xget/gh/microsoft/vscode/archive/refs/heads/main.zip',
      'gh',
    )
    expect(archive.map((entry) => entry.name)).toEqual(['wget', 'curl', 'aria2'])

    const release = buildCommands(
      'https://proxy.example/api/xget/gh/microsoft/vscode/releases/download/v1.0.0/file.tar.gz',
      'gh',
    )
    expect(release.map((entry) => entry.name)).not.toContain('git clone')

    const raw = buildCommands(
      'https://proxy.example/api/xget/gh/microsoft/vscode/raw/main/README.md',
      'gh',
    )
    expect(raw.map((entry) => entry.name)).not.toContain('git clone')

    const crates = buildCommands(
      'https://proxy.example/api/xget/crates/serde/1.0.0/download',
      'crates',
    )
    expect(crates.map((entry) => entry.name)).toEqual(['wget', 'curl', 'aria2'])
  })

  it('adds token placeholders when the proxy token is enabled', () => {
    const commands = buildCommands('https://proxy.example/api/xget/gh/a/b', 'gh', { token: true })
    expect(commands.find((entry) => entry.name === 'git clone')?.command).toContain(
      "git -c 'http.extraHeader=X-Xget-Token: <token>' clone",
    )
    expect(commands.find((entry) => entry.name === 'wget')?.command).toContain(
      "--header='X-Xget-Token: <token>'",
    )
    expect(commands.find((entry) => entry.name === 'curl')?.command).toContain(
      "-H 'X-Xget-Token: <token>'",
    )
    const ecosystem = buildEcosystemCommands('https://proxy.example/api/xget', { token: true })
    const gitCommand = ecosystem.find((entry) => entry.id === 'git')?.command ?? ''
    expect(gitCommand).toContain('http.https://proxy.example/api/xget/.extraHeader')
    expect(gitCommand).toContain("'X-Xget-Token: <token>'")
  })

  it('builds the ecosystem commands against the trimmed base', () => {
    const commands = buildEcosystemCommands('https://proxy.example/api/xget///')
    expect(commands.map((entry) => entry.id)).toEqual([
      'pip', 'npm', 'git', 'hf', 'conda', 'go', 'crates', 'gem', 'composer', 'maven', 'gradle',
      'apt', 'dnf', 'zypper', 'pacman', 'brew',
    ])
    expect(commands.map((entry) => entry.command).slice(0, 6)).toEqual([
      "pip config set global.index-url 'https://proxy.example/api/xget/pypi/simple/'",
      "npm config set registry 'https://proxy.example/api/xget/npm/'",
      "git config --global 'url.https://proxy.example/api/xget/gh/.insteadOf' 'https://github.com/'",
      "export HF_ENDPOINT='https://proxy.example/api/xget/hf'",
      "conda config --set channel_alias 'https://proxy.example/api/xget/conda/community'",
      "go env -w GOPROXY='https://proxy.example/api/xget/golang,direct'",
    ])
  })
})

describe('the Xget locale catalogues', () => {
  it('keeps English and Chinese key sets equal', () => {
    expect(Object.keys(enPlatforms).sort()).toEqual(Object.keys(zhPlatforms).sort())
    expect(Object.keys(enGuides).sort()).toEqual(Object.keys(zhGuides).sort())
  })

  it('contains no untranslated Chinese or French copy in English', () => {
    const han = /\p{Script=Han}/u
    const french = /(?:télécharger|téléchargement|paquet|accélération|français|avec|pour)/i
    for (const value of [...Object.values(enPlatforms), ...Object.values(enGuides)]) {
      expect(value).not.toMatch(han)
      expect(value).not.toMatch(french)
    }
    expect(enPlatforms['development.xget.platform.gh.desc']).toContain('Git protocol')
    expect(enPlatforms['development.xget.platform.ip_openai.desc']).toContain('GPT')
    expect(enGuides['development.xget.guide.gh.summary']).toContain('GitHub')
    expect(enGuides['development.xget.guide.category.registry.summary']).toContain('{name}')
    expect(zhPlatforms['development.xget.platform.gh.desc']).not.toBe(
      enPlatforms['development.xget.platform.gh.desc'],
    )
    expect(zhPlatforms['development.xget.platform.gh.desc']).toContain('Release')
  })
})
