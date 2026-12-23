import type { XgetCategory } from './types'

export interface XgetPlatform {
  key: string
  name: string
  upstreamBase: string
  category: XgetCategory
  hosts: readonly string[]
  example: string
  rootResource?: boolean
}

export const XGET_PLATFORMS: readonly XgetPlatform[] = [
  {
    key: 'gh',
    name: 'GitHub',
    upstreamBase: 'https://github.com',
    category: 'code',
    hosts: ['github.com'],
    example: '/microsoft/vscode/archive/refs/heads/main.zip',
  },
  {
    key: 'gist',
    name: 'GitHub Gist',
    upstreamBase: 'https://gist.github.com',
    category: 'code',
    hosts: ['gist.github.com'],
    example: '/xixu-me/e2ea9db6b1f143892495f796fef18631/raw/3b8807172ee492d0da3a7e370b0fb88fc97b53e6/Free-ChatGPT-Paid-Plan.md',
  },
  {
    key: 'gl',
    name: 'GitLab',
    upstreamBase: 'https://gitlab.com',
    category: 'code',
    hosts: ['gitlab.com'],
    example: '/gitlab-org/gitlab/-/archive/master/gitlab-master.zip',
  },
  {
    key: 'gitea',
    name: 'Gitea',
    upstreamBase: 'https://gitea.com',
    category: 'code',
    hosts: ['gitea.com'],
    example: '/gitea/gitea/archive/master.zip',
  },
  {
    key: 'codeberg',
    name: 'Codeberg',
    upstreamBase: 'https://codeberg.org',
    category: 'code',
    hosts: ['codeberg.org'],
    example: '/forgejo/forgejo/archive/forgejo.zip',
  },
  {
    key: 'sf',
    name: 'SourceForge',
    upstreamBase: 'https://sourceforge.net',
    category: 'code',
    hosts: ['sourceforge.net'],
    example: '/projects/sevenzip/files/7-Zip/23.01/7z2301-x64.exe/download',
  },
  {
    key: 'aosp',
    name: 'AOSP',
    upstreamBase: 'https://android.googlesource.com',
    category: 'code',
    hosts: ['android.googlesource.com'],
    example: '/platform/frameworks/base',
  },
  {
    key: 'hf',
    name: 'Hugging Face',
    upstreamBase: 'https://huggingface.co',
    category: 'code',
    hosts: ['huggingface.co'],
    example: '/microsoft/DialoGPT-medium/resolve/main/pytorch_model.bin',
  },
  {
    key: 'civitai',
    name: 'Civitai',
    upstreamBase: 'https://civitai.com',
    category: 'code',
    hosts: ['civitai.com'],
    example: '/api/download/models/128713',
  },
  {
    key: 'npm',
    name: 'npm',
    upstreamBase: 'https://registry.npmjs.org',
    category: 'package',
    hosts: ['registry.npmjs.org'],
    example: '/react/-/react-18.2.0.tgz',
  },
  {
    key: 'pypi',
    name: 'PyPI',
    upstreamBase: 'https://pypi.org',
    category: 'package',
    hosts: ['pypi.org'],
    example: '/packages/source/r/requests/requests-2.31.0.tar.gz',
  },
  {
    key: 'pypi-files',
    name: 'PyPI Files',
    upstreamBase: 'https://files.pythonhosted.org',
    category: 'package',
    hosts: ['files.pythonhosted.org'],
    example: '/packages/source/r/requests/requests-2.31.0.tar.gz',
  },
  {
    key: 'conda',
    name: 'conda',
    upstreamBase: 'https://repo.anaconda.com',
    category: 'package',
    hosts: ['repo.anaconda.com'],
    example: '/pkgs/main/linux-64/numpy-1.24.3-py311h08b1b3b_1.conda',
  },
  {
    key: 'conda-community',
    name: 'conda Community',
    upstreamBase: 'https://conda.anaconda.org',
    category: 'package',
    hosts: ['conda.anaconda.org'],
    example: '/conda-forge/linux-64/repodata.json',
  },
  {
    key: 'maven',
    name: 'Maven',
    upstreamBase: 'https://repo1.maven.org',
    category: 'package',
    hosts: ['repo1.maven.org'],
    example: '/maven2/org/springframework/spring-core/5.3.21/spring-core-5.3.21.jar',
  },
  {
    key: 'apache',
    name: 'Apache',
    upstreamBase: 'https://downloads.apache.org',
    category: 'package',
    hosts: ['downloads.apache.org'],
    example: '/kafka/3.6.1/kafka_2.13-3.6.1.tgz',
  },
  {
    key: 'gradle',
    name: 'Gradle',
    upstreamBase: 'https://plugins.gradle.org',
    category: 'package',
    hosts: ['plugins.gradle.org'],
    example: '/m2/org/gradle/gradle-hello-world-plugin/0.2/gradle-hello-world-plugin-0.2.jar',
  },
  {
    key: 'homebrew',
    name: 'Homebrew',
    upstreamBase: 'https://github.com/Homebrew',
    category: 'package',
    hosts: ['github.com/Homebrew'],
    example: '/homebrew-core/raw/HEAD/Formula/g/git.rb',
  },
  {
    key: 'homebrew-api',
    name: 'Homebrew API',
    upstreamBase: 'https://formulae.brew.sh/api',
    category: 'package',
    hosts: ['formulae.brew.sh/api', 'formulae.brew.sh'],
    example: '/formula/git.json',
  },
  {
    key: 'homebrew-bottles',
    name: 'Homebrew Bottles',
    upstreamBase: 'https://ghcr.io',
    category: 'package',
    hosts: ['ghcr.io/v2/homebrew'],
    example: '/v2/homebrew/core/git/manifests/2.39.0',
  },
  {
    key: 'rubygems',
    name: 'RubyGems',
    upstreamBase: 'https://rubygems.org',
    category: 'package',
    hosts: ['rubygems.org'],
    example: '/gems/rails-7.0.4.gem',
  },
  {
    key: 'cran',
    name: 'CRAN',
    upstreamBase: 'https://cran.r-project.org',
    category: 'package',
    hosts: ['cran.r-project.org'],
    example: '/src/contrib/ggplot2_3.5.2.tar.gz',
  },
  {
    key: 'cpan',
    name: 'CPAN',
    upstreamBase: 'https://www.cpan.org',
    category: 'package',
    hosts: ['www.cpan.org'],
    example: '/modules/by-module/DBI/DBI-1.643.tar.gz',
  },
  {
    key: 'ctan',
    name: 'CTAN',
    upstreamBase: 'https://tug.ctan.org',
    category: 'package',
    hosts: ['tug.ctan.org'],
    example: '/tex-archive/macros/latex/contrib/beamer.zip',
  },
  {
    key: 'golang',
    name: 'Go Modules',
    upstreamBase: 'https://proxy.golang.org',
    category: 'package',
    hosts: ['proxy.golang.org'],
    example: '/github.com/gin-gonic/gin/@v/v1.9.1.zip',
  },
  {
    key: 'nuget',
    name: 'NuGet',
    upstreamBase: 'https://api.nuget.org',
    category: 'package',
    hosts: ['api.nuget.org'],
    example: '/v3-flatcontainer/newtonsoft.json/13.0.3/newtonsoft.json.13.0.3.nupkg',
  },
  {
    key: 'crates',
    name: 'Rust Crates',
    upstreamBase: 'https://crates.io',
    category: 'package',
    hosts: ['crates.io'],
    example: '/serde/1.0.0/download',
    rootResource: true,
  },
  {
    key: 'packagist',
    name: 'Packagist',
    upstreamBase: 'https://repo.packagist.org',
    category: 'package',
    hosts: ['repo.packagist.org'],
    example: '/p2/symfony/console.json',
  },
  {
    key: 'flathub',
    name: 'Flathub',
    upstreamBase: 'https://dl.flathub.org',
    category: 'package',
    hosts: ['dl.flathub.org'],
    example: '/repo/summary',
  },
  {
    key: 'debian',
    name: 'Debian',
    upstreamBase: 'https://deb.debian.org',
    category: 'linux',
    hosts: ['deb.debian.org'],
    example: '/debian/pool/main/c/curl/curl_7.88.1-10+deb12u4_amd64.deb',
  },
  {
    key: 'ubuntu',
    name: 'Ubuntu',
    upstreamBase: 'https://archive.ubuntu.com',
    category: 'linux',
    hosts: ['archive.ubuntu.com'],
    example: '/ubuntu/pool/main/g/git/git_2.34.1-1ubuntu1.9_amd64.deb',
  },
  {
    key: 'fedora',
    name: 'Fedora',
    upstreamBase: 'https://mirrors.kernel.org/fedora',
    category: 'linux',
    hosts: ['mirrors.kernel.org', 'dl.fedoraproject.org'],
    example: '/releases/43/Everything/x86_64/os/Packages/n/nginx-1.28.0-3.fc43.x86_64.rpm',
  },
  {
    key: 'rocky',
    name: 'Rocky Linux',
    upstreamBase: 'https://download.rockylinux.org',
    category: 'linux',
    hosts: ['download.rockylinux.org'],
    example: '/pub/rocky/9/BaseOS/x86_64/os/Packages/b/bash-5.1.8-6.el9.x86_64.rpm',
  },
  {
    key: 'opensuse',
    name: 'openSUSE',
    upstreamBase: 'https://download.opensuse.org',
    category: 'linux',
    hosts: ['download.opensuse.org'],
    example: '/distribution/leap/15.5/repo/oss/x86_64/vim-9.0.1572-150500.20.8.1.x86_64.rpm',
  },
  {
    key: 'arch',
    name: 'Arch Linux',
    upstreamBase: 'https://geo.mirror.pkgbuild.com',
    category: 'linux',
    hosts: ['geo.mirror.pkgbuild.com'],
    example: '/core/os/x86_64/linux-6.6.10.arch1-1-x86_64.pkg.tar.zst',
  },
  {
    key: 'arxiv',
    name: 'arXiv',
    upstreamBase: 'https://arxiv.org',
    category: 'misc',
    hosts: ['arxiv.org'],
    example: '/pdf/2301.07041.pdf',
  },
  {
    key: 'fdroid',
    name: 'F-Droid',
    upstreamBase: 'https://f-droid.org',
    category: 'misc',
    hosts: ['f-droid.org'],
    example: '/repo/org.fdroid.fdroid_1016050.apk',
  },
  {
    key: 'jenkins',
    name: 'Jenkins',
    upstreamBase: 'https://updates.jenkins.io',
    category: 'misc',
    hosts: ['updates.jenkins.io'],
    example: '/update-center.json',
  },
  {
    key: 'ip-openai',
    name: 'OpenAI',
    upstreamBase: 'https://api.openai.com',
    category: 'ai',
    hosts: ['api.openai.com'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-anthropic',
    name: 'Anthropic',
    upstreamBase: 'https://api.anthropic.com',
    category: 'ai',
    hosts: ['api.anthropic.com'],
    example: '/v1/messages',
  },
  {
    key: 'ip-gemini',
    name: 'Gemini',
    upstreamBase: 'https://generativelanguage.googleapis.com',
    category: 'ai',
    hosts: ['generativelanguage.googleapis.com'],
    example: '/v1beta/models/gemini-2.5-flash:generateContent',
  },
  {
    key: 'ip-vertexai',
    name: 'Vertex AI',
    upstreamBase: 'https://aiplatform.googleapis.com',
    category: 'ai',
    hosts: ['aiplatform.googleapis.com'],
    example: '/v1/projects/-/locations/-/publishers/google/models/gemini-pro:predict',
  },
  {
    key: 'ip-cohere',
    name: 'Cohere',
    upstreamBase: 'https://api.cohere.ai',
    category: 'ai',
    hosts: ['api.cohere.ai'],
    example: '/v1/generate',
  },
  {
    key: 'ip-mistralai',
    name: 'Mistral AI',
    upstreamBase: 'https://api.mistral.ai',
    category: 'ai',
    hosts: ['api.mistral.ai'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-xai',
    name: 'xAI',
    upstreamBase: 'https://api.x.ai',
    category: 'ai',
    hosts: ['api.x.ai'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-githubmodels',
    name: 'GitHub Models',
    upstreamBase: 'https://models.github.ai',
    category: 'ai',
    hosts: ['models.github.ai'],
    example: '/chat/completions',
  },
  {
    key: 'ip-nvidiaapi',
    name: 'NVIDIA API',
    upstreamBase: 'https://integrate.api.nvidia.com',
    category: 'ai',
    hosts: ['integrate.api.nvidia.com'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-perplexity',
    name: 'Perplexity',
    upstreamBase: 'https://api.perplexity.ai',
    category: 'ai',
    hosts: ['api.perplexity.ai'],
    example: '/chat/completions',
  },
  {
    key: 'ip-braintrust',
    name: 'Braintrust',
    upstreamBase: 'https://api.braintrust.dev',
    category: 'ai',
    hosts: ['api.braintrust.dev'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-groq',
    name: 'Groq',
    upstreamBase: 'https://api.groq.com',
    category: 'ai',
    hosts: ['api.groq.com'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-cerebras',
    name: 'Cerebras',
    upstreamBase: 'https://api.cerebras.ai',
    category: 'ai',
    hosts: ['api.cerebras.ai'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-sambanova',
    name: 'SambaNova',
    upstreamBase: 'https://api.sambanova.ai',
    category: 'ai',
    hosts: ['api.sambanova.ai'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-siray',
    name: 'Siray',
    upstreamBase: 'https://api.siray.ai',
    category: 'ai',
    hosts: ['api.siray.ai'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-huggingface',
    name: 'HF Inference',
    upstreamBase: 'https://router.huggingface.co',
    category: 'ai',
    hosts: ['router.huggingface.co'],
    example: '/hf-inference/models/openai/whisper-large-v3',
  },
  {
    key: 'ip-together',
    name: 'Together',
    upstreamBase: 'https://api.together.xyz',
    category: 'ai',
    hosts: ['api.together.xyz'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-replicate',
    name: 'Replicate',
    upstreamBase: 'https://api.replicate.com',
    category: 'ai',
    hosts: ['api.replicate.com'],
    example: '/v1/predictions',
  },
  {
    key: 'ip-fireworks',
    name: 'Fireworks',
    upstreamBase: 'https://api.fireworks.ai',
    category: 'ai',
    hosts: ['api.fireworks.ai'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-nebius',
    name: 'Nebius',
    upstreamBase: 'https://api.studio.nebius.ai',
    category: 'ai',
    hosts: ['api.studio.nebius.ai'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-jina',
    name: 'Jina',
    upstreamBase: 'https://api.jina.ai',
    category: 'ai',
    hosts: ['api.jina.ai'],
    example: '/v1/embeddings',
  },
  {
    key: 'ip-voyageai',
    name: 'Voyage AI',
    upstreamBase: 'https://api.voyageai.com',
    category: 'ai',
    hosts: ['api.voyageai.com'],
    example: '/v1/embeddings',
  },
  {
    key: 'ip-falai',
    name: 'Fal AI',
    upstreamBase: 'https://fal.run',
    category: 'ai',
    hosts: ['fal.run'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-novita',
    name: 'Novita',
    upstreamBase: 'https://api.novita.ai',
    category: 'ai',
    hosts: ['api.novita.ai'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-burncloud',
    name: 'Burncloud',
    upstreamBase: 'https://ai.burncloud.com',
    category: 'ai',
    hosts: ['ai.burncloud.com'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-openrouter',
    name: 'OpenRouter',
    upstreamBase: 'https://openrouter.ai',
    category: 'ai',
    hosts: ['openrouter.ai'],
    example: '/api/v1/chat/completions',
  },
  {
    key: 'ip-poe',
    name: 'Poe',
    upstreamBase: 'https://api.poe.com',
    category: 'ai',
    hosts: ['api.poe.com'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-featherlessai',
    name: 'Featherless AI',
    upstreamBase: 'https://api.featherless.ai',
    category: 'ai',
    hosts: ['api.featherless.ai'],
    example: '/v1/chat/completions',
  },
  {
    key: 'ip-hyperbolic',
    name: 'Hyperbolic',
    upstreamBase: 'https://api.hyperbolic.xyz',
    category: 'ai',
    hosts: ['api.hyperbolic.xyz'],
    example: '/v1/chat/completions',
  },
  {
    key: 'cr-docker',
    name: 'Docker Hub',
    upstreamBase: 'https://registry-1.docker.io',
    category: 'registry',
    hosts: ['registry-1.docker.io'],
    example: '/v2/library/nginx/manifests/latest',
  },
  {
    key: 'cr-quay',
    name: 'Quay.io',
    upstreamBase: 'https://quay.io',
    category: 'registry',
    hosts: ['quay.io'],
    example: '/v2/nginxinc/nginx/manifests/latest',
  },
  {
    key: 'cr-gcr',
    name: 'Google GCR',
    upstreamBase: 'https://gcr.io',
    category: 'registry',
    hosts: ['gcr.io'],
    example: '/v2/distroless/base/manifests/latest',
  },
  {
    key: 'cr-mcr',
    name: 'Microsoft MCR',
    upstreamBase: 'https://mcr.microsoft.com',
    category: 'registry',
    hosts: ['mcr.microsoft.com'],
    example: '/v2/dotnet/runtime/manifests/8.0',
  },
  {
    key: 'cr-ecr',
    name: 'Amazon ECR',
    upstreamBase: 'https://public.ecr.aws',
    category: 'registry',
    hosts: ['public.ecr.aws'],
    example: '/v2/nginx/nginx/manifests/latest',
  },
  {
    key: 'cr-ghcr',
    name: 'GitHub GHCR',
    upstreamBase: 'https://ghcr.io',
    category: 'registry',
    hosts: ['ghcr.io'],
    example: '/v2/nginxinc/nginx-unprivileged/manifests/latest',
  },
  {
    key: 'cr-gitlab',
    name: 'GitLab Registry',
    upstreamBase: 'https://registry.gitlab.com',
    category: 'registry',
    hosts: ['registry.gitlab.com'],
    example: '/v2/gitlab-org/gitlab-runner/manifests/latest',
  },
  {
    key: 'cr-redhat',
    name: 'Red Hat',
    upstreamBase: 'https://registry.redhat.io',
    category: 'registry',
    hosts: ['registry.redhat.io'],
    example: '/v2/ubi9/ubi/manifests/latest',
  },
  {
    key: 'cr-oracle',
    name: 'Oracle',
    upstreamBase: 'https://container-registry.oracle.com',
    category: 'registry',
    hosts: ['container-registry.oracle.com'],
    example: '/v2/database/enterprise/manifests/latest',
  },
  {
    key: 'cr-cloudsmith',
    name: 'Cloudsmith',
    upstreamBase: 'https://docker.cloudsmith.io',
    category: 'registry',
    hosts: ['docker.cloudsmith.io'],
    example: '/v2/org/repo/manifests/latest',
  },
  {
    key: 'cr-digitalocean',
    name: 'DigitalOcean',
    upstreamBase: 'https://registry.digitalocean.com',
    category: 'registry',
    hosts: ['registry.digitalocean.com'],
    example: '/v2/org/repo/manifests/latest',
  },
  {
    key: 'cr-vmware',
    name: 'VMware',
    upstreamBase: 'https://projects.registry.vmware.com',
    category: 'registry',
    hosts: ['projects.registry.vmware.com'],
    example: '/v2/tkg/packages/manifests/latest',
  },
  {
    key: 'cr-k8s',
    name: 'Kubernetes',
    upstreamBase: 'https://registry.k8s.io',
    category: 'registry',
    hosts: ['registry.k8s.io'],
    example: '/v2/kube-apiserver/manifests/latest',
  },
  {
    key: 'cr-heroku',
    name: 'Heroku',
    upstreamBase: 'https://registry.heroku.com',
    category: 'registry',
    hosts: ['registry.heroku.com'],
    example: '/v2/app/web/manifests/latest',
  },
  {
    key: 'cr-suse',
    name: 'SUSE',
    upstreamBase: 'https://registry.suse.com',
    category: 'registry',
    hosts: ['registry.suse.com'],
    example: '/v2/suse/sle15/manifests/latest',
  },
  {
    key: 'cr-opensuse',
    name: 'openSUSE Registry',
    upstreamBase: 'https://registry.opensuse.org',
    category: 'registry',
    hosts: ['registry.opensuse.org'],
    example: '/v2/opensuse/tumbleweed/manifests/latest',
  },
  {
    key: 'cr-gitpod',
    name: 'Gitpod',
    upstreamBase: 'https://registry.gitpod.io',
    category: 'registry',
    hosts: ['registry.gitpod.io'],
    example: '/v2/workspace-images/manifests/latest',
  },
]

export type XgetPlatformKey = (typeof XGET_PLATFORMS)[number]['key']

export const XGET_PLATFORM_BY_KEY = Object.fromEntries(
  XGET_PLATFORMS.map((platform) => [platform.key, platform]),
) as Record<XgetPlatformKey, XgetPlatform>

export const XGET_PLATFORM_KEYS = XGET_PLATFORMS.map((platform) => platform.key)

export function xgetPathPrefix(key: string): string {
  return key.replace(/-/g, '/')
}

export function xgetCategoryOf(key: string): XgetCategory | null {
  return XGET_PLATFORM_BY_KEY[key as XgetPlatformKey]?.category ?? null
}

export const XGET_PLATFORMS_BY_LONGEST_PREFIX = XGET_PLATFORMS.toSorted(
  (a, b) => xgetPathPrefix(b.key).length - xgetPathPrefix(a.key).length,
)

const XGET_PLATFORMS_BY_FIRST_SEGMENT = (() => {
  const index = new Map<string, XgetPlatform[]>()
  for (const platform of XGET_PLATFORMS_BY_LONGEST_PREFIX) {
    const first = xgetPathPrefix(platform.key).split('/')[0]
    const entries = index.get(first)
    if (entries) entries.push(platform)
    else index.set(first, [platform])
  }
  return index
})()

/** Resolve a pathname such as `/gh/owner/repo` to its catalog platform key. */
export function xgetPlatformForPath(pathname: string): string | null {
  const first = pathname.split('/')[1] ?? ''
  const candidates = XGET_PLATFORMS_BY_FIRST_SEGMENT.get(first)
  if (!candidates) return null
  for (const platform of candidates) {
    const prefix = `/${xgetPathPrefix(platform.key)}`
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return platform.key
  }
  return null
}

const XGET_REGISTRY_KEYS = new Set([
  ...XGET_PLATFORMS.filter((platform) => platform.category === 'registry').map(
    (platform) => platform.key,
  ),
  'homebrew-bottles',
])

export const XGET_REGISTRY_PLATFORMS = XGET_PLATFORMS.filter((platform) =>
  XGET_REGISTRY_KEYS.has(platform.key),
)

export const XGET_REGISTRY_PLATFORMS_BY_LONGEST_PREFIX = XGET_REGISTRY_PLATFORMS.toSorted(
  (a, b) => xgetPathPrefix(b.key).length - xgetPathPrefix(a.key).length,
)

export function xgetRegistryPlatformForPath(pathname: string): string | null {
  for (const platform of XGET_REGISTRY_PLATFORMS_BY_LONGEST_PREFIX) {
    const prefix = `/${xgetPathPrefix(platform.key)}`
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return platform.key
  }
  return null
}

export function xgetRegistryPlatformForV2Path(pathname: string): string | null {
  for (const platform of XGET_REGISTRY_PLATFORMS_BY_LONGEST_PREFIX) {
    const prefix = `/${xgetPathPrefix(platform.key)}`
    if (pathname === `${prefix}/v2` || pathname.startsWith(`${prefix}/v2/`)) return platform.key
  }
  return null
}

export function xgetRegistryPlatformForAuthPath(pathname: string): string | null {
  for (const platform of XGET_REGISTRY_PLATFORMS_BY_LONGEST_PREFIX) {
    const prefix = `/${xgetPathPrefix(platform.key)}`
    if (pathname === `${prefix}/v2/auth` || pathname === `${prefix}/v2/auth/`) return platform.key
  }
  return null
}

