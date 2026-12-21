import type { PlatformGuide } from './platform-guides-types'

export const PLATFORM_GUIDES_PART1: Record<string, PlatformGuide> = {
  gh: {
    summaryKey: 'development.xget.guide.gh.summary',
    format: "{proxy}/gh/<owner>/<repo>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.gh.s0.title',
        commands: [
          { labelKey: 'development.xget.guide.gh.s0.c0.label', cmd: "git clone {proxy}/gh/owner/repo.git" },
          { labelKey: 'development.xget.guide.gh.s0.c1.label', cmd: "git clone --depth 1 {proxy}/gh/owner/repo.git" },
          { labelKey: 'development.xget.guide.gh.s0.c2.label', cmd: "git clone -b main {proxy}/gh/facebook/react.git" },
        ],
      },
      {
        titleKey: 'development.xget.guide.gh.s1.title',
        commands: [
          { labelKey: 'development.xget.guide.gh.s1.c0.label', cmd: "git config --global url.\"{proxy}/gh/\".insteadOf \"https://github.com/\"" },
          { labelKey: 'development.xget.guide.gh.s1.c1.label', cmd: "git config --global --get-regexp url" },
        ],
        noteKey: 'development.xget.guide.gh.s1.note',
      },
      {
        titleKey: 'development.xget.guide.gh.s2.title',
        commands: [
          { labelKey: 'development.xget.guide.gh.s2.c0.label', cmd: "wget -c \"{proxy}/gh/owner/repo/archive/refs/heads/main.zip\"" },
          { labelKey: 'development.xget.guide.gh.s2.c1.label', cmd: "curl -L -O \"{proxy}/gh/owner/repo/releases/download/v1.0.0/file.tar.gz\"" },
          { labelKey: 'development.xget.guide.gh.s2.c2.label', cmd: "aria2c -x 16 -s 16 \"{proxy}/gh/owner/repo/archive/refs/tags/v1.0.0.tar.gz\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.gh.s3.title',
        commands: [
          { cmd: 'git lfs install' },
          { cmd: 'git clone --recurse-submodules {proxy}/gh/owner/repo.git' },
          { cmd: 'cd repo && git lfs pull' },
        ],
        noteKey: 'development.xget.guide.gh.s3.note',
      },
      {
        titleKey: 'development.xget.guide.gh.s4.title',
        commands: [
          { cmd: 'git remote set-url origin {proxy}/gh/owner/repo.git' },
          { cmd: 'git push origin main' },
        ],
        noteKey: 'development.xget.guide.gh.s4.note',
      },
    ],
  },
  gist: {
    summaryKey: 'development.xget.guide.gist.summary',
    format: "{proxy}/gist/<user>/<gist-id>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.gist.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/gist/user/gist-id/raw/hash/file.md\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.gist.s1.title',
        commands: [
          { cmd: "git clone {proxy}/gist/user/gist-id.git" },
        ],
      },
    ],
  },
  gl: {
    summaryKey: 'development.xget.guide.gl.summary',
    format: "{proxy}/gl/<group>/<project>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.gl.s0.title',
        commands: [
          { cmd: "git clone {proxy}/gl/gitlab-org/gitlab.git" },
        ],
      },
      {
        titleKey: 'development.xget.guide.gl.s1.title',
        commands: [
          { cmd: "curl -L -O \"{proxy}/gl/gitlab-org/gitlab/-/archive/master/gitlab-master.zip\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.gl.s2.title',
        commands: [
          { cmd: "git config --global url.\"{proxy}/gl/\".insteadOf \"https://gitlab.com/\"" },
        ],
      },
    ],
  },
  hf: {
    summaryKey: 'development.xget.guide.hf.summary',
    format: "{proxy}/hf/<owner>/<model>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.hf.s0.title',
        commands: [
          { cmd: "export HF_ENDPOINT='{proxy}/hf'" },
        ],
        noteKey: 'development.xget.guide.hf.s0.note',
      },
      {
        titleKey: 'development.xget.guide.hf.s1.title',
        commands: [
          { cmd: "wget -c \"{proxy}/hf/microsoft/DialoGPT-medium/resolve/main/pytorch_model.bin\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.hf.s2.title',
        commands: [
          { cmd: "curl -L -O \"{proxy}/hf/datasets/rajpurkar/squad/resolve/main/plain_text/train-00000-of-00001.parquet\"" },
        ],
      },
    ],
  },
  npm: {
    summaryKey: 'development.xget.guide.npm.summary',
    format: "{proxy}/npm/<package>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.npm.s0.title',
        commands: [
          { cmd: "npm install --registry {proxy}/npm/" },
        ],
      },
      {
        titleKey: 'development.xget.guide.npm.s1.title',
        commands: [
          { labelKey: 'development.xget.guide.npm.s1.c0.label', cmd: "npm config set registry {proxy}/npm/" },
          { labelKey: 'development.xget.guide.npm.s1.c1.label', cmd: "npm config get registry" },
        ],
      },
      {
        titleKey: 'development.xget.guide.npm.s2.title',
        commands: [
          { cmd: "[install]\nregistry = \"{proxy}/npm/\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.npm.s3.title',
        commands: [
          { cmd: "wget -c \"{proxy}/npm/react/-/react-18.2.0.tgz\"" },
        ],
      },
    ],
  },
  pypi: {
    summaryKey: 'development.xget.guide.pypi.summary',
    format: "{proxy}/pypi/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.pypi.s0.title',
        commands: [
          { cmd: "pip install requests -i {proxy}/pypi/simple/" },
        ],
      },
      {
        titleKey: 'development.xget.guide.pypi.s1.title',
        commands: [
          { cmd: "pip config set global.index-url {proxy}/pypi/simple/" },
          { labelKey: 'development.xget.guide.pypi.s1.c1.label', cmd: "pip config set global.trusted-host {proxyHostname}" },
        ],
      },
      {
        titleKey: 'development.xget.guide.pypi.s2.title',
        commands: [
          { cmd: "--index-url {proxy}/pypi/simple/\n--trusted-host {proxyHostname}\n\nrequests>=2.25.0" },
        ],
      },
    ],
  },
  conda: {
    summaryKey: 'development.xget.guide.conda.summary',
    format: "{proxy}/conda/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.conda.s0.title',
        commands: [
          { cmd: "conda config --add default_channels {proxy}/conda/pkgs/main" },
          { cmd: "conda config --add default_channels {proxy}/conda/pkgs/r" },
          { cmd: "conda config --add default_channels {proxy}/conda/pkgs/msys2" },
        ],
      },
      {
        titleKey: 'development.xget.guide.conda.s1.title',
        commands: [
          { cmd: "conda config --set channel_alias {proxy}/conda/community" },
        ],
      },
      {
        titleKey: 'development.xget.guide.conda.s2.title',
        commands: [
          { cmd: "conda config --add channels {proxy}/conda/community/conda-forge" },
          { cmd: "conda config --add channels {proxy}/conda/community/bioconda" },
        ],
      },
      {
        titleKey: 'development.xget.guide.conda.s3.title',
        commands: [
          { cmd: "conda config --set channel_priority strict" },
        ],
      },
    ],
  },
}
