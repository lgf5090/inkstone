import type { PlatformGuide } from './platform-guides-types'

export const PLATFORM_GUIDES_PART3: Record<string, PlatformGuide> = {
  arxiv: {
    summaryKey: 'development.xget.guide.arxiv.summary',
    format: "{proxy}/arxiv/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.arxiv.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/arxiv/pdf/2301.07041.pdf\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.arxiv.s1.title',
        commands: [
          { cmd: "curl -L -O \"{proxy}/arxiv/e-print/2301.07041\"" },
        ],
      },
    ],
  },
  fdroid: {
    summaryKey: 'development.xget.guide.fdroid.summary',
    format: "{proxy}/fdroid/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.fdroid.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/fdroid/repo/org.fdroid.fdroid_1016050.apk\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.fdroid.s1.title',
        commands: [
          { cmd: "curl -s \"{proxy}/fdroid/api/v1/packages/org.fdroid.fdroid\"" },
        ],
      },
    ],
  },
  jenkins: {
    summaryKey: 'development.xget.guide.jenkins.summary',
    format: "{proxy}/jenkins/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.jenkins.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/jenkins/download/plugins/maven-plugin/3.27/maven-plugin.hpi\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.jenkins.s1.title',
        commands: [
          { cmd: "curl -s \"{proxy}/jenkins/update-center.json\"" },
        ],
      },
    ],
  },
  apache: {
    summaryKey: 'development.xget.guide.apache.summary',
    format: "{proxy}/apache/<project>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.apache.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/apache/kafka/3.6.1/kafka_2.13-3.6.1.tgz\"" },
          { cmd: "curl -L -O \"{proxy}/apache/maven/maven-3/3.9.5/binaries/apache-maven-3.9.5-bin.tar.gz\"" },
        ],
      },
    ],
  },
  sf: {
    summaryKey: 'development.xget.guide.sf.summary',
    format: "{proxy}/sf/projects/<project>/files/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.sf.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/sf/projects/sevenzip/files/7-Zip/23.01/7z2301-x64.exe/download\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.sf.s1.title',
        commands: [
          { cmd: "git clone {proxy}/sf/projects/mingw-w64/code.git" },
        ],
      },
    ],
  },
  aosp: {
    summaryKey: 'development.xget.guide.aosp.summary',
    format: "{proxy}/aosp/<project>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.aosp.s0.title',
        commands: [
          { cmd: "git clone {proxy}/aosp/platform/frameworks/base.git" },
        ],
      },
      {
        titleKey: 'development.xget.guide.aosp.s1.title',
        commands: [
          { cmd: "git config --global url.\"{proxy}/aosp/\".insteadOf \"https://android.googlesource.com/\"" },
        ],
      },
    ],
  },
  civitai: {
    summaryKey: 'development.xget.guide.civitai.summary',
    format: "{proxy}/civitai/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.civitai.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/civitai/api/download/models/128713\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.civitai.s1.title',
        commands: [
          { cmd: "curl -s \"{proxy}/civitai/api/v1/models/7240\"" },
        ],
      },
    ],
  },
  gitea: {
    summaryKey: 'development.xget.guide.gitea.summary',
    format: "{proxy}/gitea/<owner>/<repo>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.git.s0.title',
        commands: [{ cmd: "git clone {proxy}/gitea/owner/repo.git" }],
      },
      {
        titleKey: 'development.xget.guide.git.s1.title',
        commands: [{ cmd: "git config --global url.\"{proxy}/gitea/\".insteadOf \"https://gitea.com/\"" }],
      },
      {
        titleKey: 'development.xget.guide.git.s2.title',
        commands: [{ cmd: "wget -c \"{proxy}/gitea/owner/repo/archive/master.zip\"" }],
      },
    ],
  },
  codeberg: {
    summaryKey: 'development.xget.guide.codeberg.summary',
    format: "{proxy}/codeberg/<owner>/<repo>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.git.s0.title',
        commands: [{ cmd: "git clone {proxy}/codeberg/owner/repo.git" }],
      },
      {
        titleKey: 'development.xget.guide.git.s1.title',
        commands: [{ cmd: "git config --global url.\"{proxy}/codeberg/\".insteadOf \"https://codeberg.org/\"" }],
      },
      {
        titleKey: 'development.xget.guide.git.s2.title',
        commands: [{ cmd: "wget -c \"{proxy}/codeberg/owner/repo/archive/master.zip\"" }],
      },
    ],
  },
  'ip-openai': {
    summaryKey: 'development.xget.guide.ip_openai.summary',
    format: "{proxy}/ip/openai/v1",
    sections: [
      {
        titleKey: 'development.xget.guide.category.ai.s0.title',
        commands: [{ cmd: "base_url = \"{proxy}/ip/openai/v1\"" }],
      },
      {
        titleKey: 'development.xget.guide.category.ai.s1.title',
        commands: [
          { cmd: "curl -s \"{proxy}/ip/openai/v1/responses\" -H \"Authorization: Bearer $OPENAI_API_KEY\" -H \"Content-Type: application/json\" -d '{\"model\":\"gpt-5.1\",\"input\":\"Hello\"}'" },
        ],
        noteKey: 'development.xget.guide.category.ai.s1.note',
      },
    ],
  },
  'ip-anthropic': {
    summaryKey: 'development.xget.guide.ip_anthropic.summary',
    format: "{proxy}/ip/anthropic/",
    sections: [
      {
        titleKey: 'development.xget.guide.category.ai.s0.title',
        commands: [{ cmd: "client = Anthropic(api_key=\"$ANTHROPIC_API_KEY\", base_url=\"{proxy}/ip/anthropic\")" }],
      },
      {
        titleKey: 'development.xget.guide.category.ai.s1.title',
        commands: [
          { cmd: "curl -s \"{proxy}/ip/anthropic/v1/messages\" -H \"x-api-key: $ANTHROPIC_API_KEY\" -H \"anthropic-version: 2023-06-01\" -H \"Content-Type: application/json\" -d '{\"model\":\"claude-sonnet-4-5\",\"max_tokens\":256,\"messages\":[{\"role\":\"user\",\"content\":\"Hello\"}]}'" },
        ],
        noteKey: 'development.xget.guide.category.ai.s1.note',
      },
    ],
  },
  'ip-gemini': {
    summaryKey: 'development.xget.guide.ip_gemini.summary',
    format: "{proxy}/ip/gemini/",
    sections: [
      {
        titleKey: 'development.xget.guide.category.ai.s0.title',
        commands: [{ cmd: "client = genai.Client(http_options=types.HttpOptions(base_url=\"{proxy}/ip/gemini\"))" }],
      },
      {
        titleKey: 'development.xget.guide.category.ai.s1.title',
        commands: [
          { cmd: "curl -s \"{proxy}/ip/gemini/v1beta/models/gemini-3-pro-preview:generateContent\" -H \"x-goog-api-key: $GEMINI_API_KEY\" -H \"Content-Type: application/json\" -d '{\"contents\":[{\"parts\":[{\"text\":\"Hello\"}]}]}'" },
        ],
        noteKey: 'development.xget.guide.category.ai.s1.note',
      },
    ],
  },
}
