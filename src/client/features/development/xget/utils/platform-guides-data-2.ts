import type { PlatformGuide } from './platform-guides-types'

export const PLATFORM_GUIDES_PART2: Record<string, PlatformGuide> = {
  maven: {
    summaryKey: 'development.xget.guide.maven.summary',
    format: "{proxy}/maven/maven2/<groupId>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.maven.s0.title',
        commands: [
          { cmd: "<mirror>\n  <id>xget</id>\n  <mirrorOf>central</mirrorOf>\n  <url>{proxy}/maven/maven2</url>\n</mirror>" },
        ],
      },
      {
        titleKey: 'development.xget.guide.maven.s1.title',
        commands: [
          { cmd: "mvn dependency:get -Dartifact=org.springframework:spring-core:5.3.21 -DremoteRepositories={proxy}/maven/maven2" },
        ],
      },
      {
        titleKey: 'development.xget.guide.maven.s2.title',
        commands: [
          { cmd: "wget -c \"{proxy}/maven/maven2/org/springframework/spring-core/5.3.21/spring-core-5.3.21.jar\"" },
        ],
      },
    ],
  },
  gradle: {
    summaryKey: 'development.xget.guide.gradle.summary',
    format: "{proxy}/gradle/m2/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.gradle.s0.title',
        commands: [
          { cmd: "repositories {\n    maven { url '{proxy}/maven/maven2' }\n    gradlePluginPortal { url '{proxy}/gradle/m2' }\n}" },
        ],
      },
      {
        titleKey: 'development.xget.guide.gradle.s1.title',
        commands: [
          { cmd: "pluginManagement {\n    repositories {\n        maven { url '{proxy}/gradle/m2' }\n    }\n}" },
        ],
      },
    ],
  },
  homebrew: {
    summaryKey: 'development.xget.guide.homebrew.summary',
    format: "{proxy}/homebrew/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.homebrew.s0.title',
        commands: [
          { cmd: "export HOMEBREW_BREW_GIT_REMOTE=\"{proxy}/homebrew/brew.git\"" },
          { cmd: "export HOMEBREW_CORE_GIT_REMOTE=\"{proxy}/homebrew/homebrew-core.git\"" },
          { cmd: "export HOMEBREW_API_DOMAIN=\"{proxy}/homebrew/api\"" },
          { cmd: "export HOMEBREW_BOTTLE_DOMAIN=\"{proxy}/homebrew/bottles\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.homebrew.s1.title',
        commands: [
          { cmd: "echo 'export HOMEBREW_BOTTLE_DOMAIN=\"{proxy}/homebrew/bottles\"' >> ~/.zprofile" },
        ],
      },
    ],
  },
  rubygems: {
    summaryKey: 'development.xget.guide.rubygems.summary',
    format: "{proxy}/rubygems/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.rubygems.s0.title',
        commands: [
          { cmd: "gem install rails --source {proxy}/rubygems/" },
        ],
      },
      {
        titleKey: 'development.xget.guide.rubygems.s1.title',
        commands: [
          { cmd: "gem sources --add {proxy}/rubygems/" },
          { cmd: "gem sources --remove https://rubygems.org/" },
        ],
      },
      {
        titleKey: 'development.xget.guide.rubygems.s2.title',
        commands: [
          { cmd: "bundle config mirror.https://rubygems.org {proxy}/rubygems/" },
        ],
      },
    ],
  },
  cran: {
    summaryKey: 'development.xget.guide.cran.summary',
    format: "{proxy}/cran/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.cran.s0.title',
        commands: [
          { cmd: "install.packages(\"ggplot2\", repos = \"{proxy}/cran/\")" },
        ],
      },
      {
        titleKey: 'development.xget.guide.cran.s1.title',
        commands: [
          { cmd: "options(repos = c(CRAN = \"{proxy}/cran/\"))" },
        ],
      },
      {
        titleKey: 'development.xget.guide.cran.s2.title',
        commands: [
          { cmd: "Rscript -e \"options(repos = c(CRAN = '{proxy}/cran/')); install.packages('dplyr')\"" },
        ],
      },
    ],
  },
  cpan: {
    summaryKey: 'development.xget.guide.cpan.summary',
    format: "{proxy}/cpan/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.cpan.s0.title',
        commands: [
          { cmd: "cpan o conf urllist push {proxy}/cpan/" },
          { cmd: "cpan o conf commit" },
        ],
      },
      {
        titleKey: 'development.xget.guide.cpan.s1.title',
        commands: [
          { cmd: "cpanm --mirror {proxy}/cpan/ DBI" },
        ],
      },
    ],
  },
  ctan: {
    summaryKey: 'development.xget.guide.ctan.summary',
    format: "{proxy}/ctan/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.ctan.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/ctan/tex-archive/macros/latex/contrib/beamer.zip\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.ctan.s1.title',
        commands: [
          { cmd: "tlmgr option repository {proxy}/ctan/systems/texlive/tlnet" },
          { cmd: "tlmgr update --self --all" },
        ],
      },
    ],
  },
  golang: {
    summaryKey: 'development.xget.guide.golang.summary',
    format: "{proxy}/golang/<module>/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.golang.s0.title',
        commands: [
          { cmd: "go env -w GOPROXY={proxy}/golang,direct" },
        ],
      },
      {
        titleKey: 'development.xget.guide.golang.s1.title',
        commands: [
          { cmd: "wget -c \"{proxy}/golang/github.com/gin-gonic/gin/@v/v1.9.1.zip\"" },
        ],
      },
    ],
  },
  nuget: {
    summaryKey: 'development.xget.guide.nuget.summary',
    format: "{proxy}/nuget/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.nuget.s0.title',
        commands: [
          { cmd: "dotnet nuget add source {proxy}/nuget/v3/index.json -n xget" },
        ],
      },
      {
        titleKey: 'development.xget.guide.nuget.s1.title',
        commands: [
          { cmd: "wget -c \"{proxy}/nuget/v3-flatcontainer/newtonsoft.json/13.0.3/newtonsoft.json.13.0.3.nupkg\"" },
        ],
      },
    ],
  },
  crates: {
    summaryKey: 'development.xget.guide.crates.summary',
    format: "{proxy}/crates/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.crates.s0.title',
        commands: [
          { cmd: "curl -L -O \"{proxy}/crates/serde/1.0.0/download\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.crates.s1.title',
        commands: [
          { cmd: "curl -s \"{proxy}/crates/serde\"" },
        ],
      },
    ],
  },
  packagist: {
    summaryKey: 'development.xget.guide.packagist.summary',
    format: "{proxy}/packagist/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.packagist.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/packagist/p2/symfony/console.json\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.packagist.s1.title',
        commands: [
          { cmd: "composer config -g repo.packagist composer {proxy}/packagist/" },
          { cmd: "composer config repo.packagist composer {proxy}/packagist/" },
          { cmd: "composer config -l" },
        ],
      },
    ],
  },
  flathub: {
    summaryKey: 'development.xget.guide.flathub.summary',
    format: "{proxy}/flathub/repo/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.flathub.s0.title',
        commands: [
          { cmd: "flatpak install --from {proxy}/flathub/repo/appstream/org.gnome.gedit.flatpakref" },
        ],
      },
      {
        titleKey: 'development.xget.guide.flathub.s1.title',
        commands: [
          { cmd: "wget -c \"{proxy}/flathub/repo/summary\"" },
        ],
      },
    ],
  },
  debian: {
    summaryKey: 'development.xget.guide.debian.summary',
    format: "{proxy}/debian/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.debian.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/debian/debian/pool/main/c/curl/curl_7.88.1-10+deb12u4_amd64.deb\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.linux.apt.title',
        commands: [
          { cmd: 'sudo cp /etc/apt/sources.list /etc/apt/sources.list.backup' },
          { cmd: 'echo "deb {proxy}/debian/debian bookworm main" | sudo tee /etc/apt/sources.list' },
          { cmd: 'echo "deb {proxy}/debian/debian-security bookworm-security main" | sudo tee -a /etc/apt/sources.list' },
          { cmd: 'sudo apt update' },
        ],
      },
    ],
  },
  ubuntu: {
    summaryKey: 'development.xget.guide.ubuntu.summary',
    format: "{proxy}/ubuntu/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.ubuntu.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/ubuntu/ubuntu/pool/main/g/git/git_2.34.1-1ubuntu1.9_amd64.deb\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.linux.apt.title',
        commands: [
          { cmd: 'sudo cp /etc/apt/sources.list /etc/apt/sources.list.backup' },
          { cmd: 'echo "deb {proxy}/ubuntu/ubuntu jammy main restricted universe multiverse" | sudo tee /etc/apt/sources.list' },
          { cmd: 'echo "deb {proxy}/ubuntu/ubuntu jammy-updates main restricted universe multiverse" | sudo tee -a /etc/apt/sources.list' },
          { cmd: 'sudo apt update' },
        ],
      },
    ],
  },
  fedora: {
    summaryKey: 'development.xget.guide.fedora.summary',
    format: "{proxy}/fedora/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.fedora.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/fedora/releases/43/Everything/x86_64/os/Packages/n/nginx-1.28.0-3.fc43.x86_64.rpm\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.linux.dnf.title',
        commands: [
          { cmd: "sudo sed -i 's|^metalink=|#metalink=|g' /etc/yum.repos.d/fedora*.repo" },
          { cmd: "sudo sed -i 's|^#baseurl=http://download.example/pub/fedora/linux|baseurl={proxy}/fedora/pub/fedora/linux|g' /etc/yum.repos.d/fedora*.repo" },
          { cmd: 'sudo dnf makecache' },
        ],
      },
    ],
  },
  rocky: {
    summaryKey: 'development.xget.guide.rocky.summary',
    format: "{proxy}/rocky/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.rocky.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/rocky/pub/rocky/9/BaseOS/x86_64/os/Packages/b/bash-5.1.8-6.el9.x86_64.rpm\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.linux.dnf.title',
        commands: [
          { cmd: "sudo sed -i 's|^mirrorlist=|#mirrorlist=|g' /etc/yum.repos.d/rocky*.repo" },
          { cmd: "sudo sed -i 's|^#baseurl=http://dl.rockylinux.org|baseurl={proxy}/rocky|g' /etc/yum.repos.d/rocky*.repo" },
          { cmd: 'sudo dnf makecache' },
        ],
      },
    ],
  },
  opensuse: {
    summaryKey: 'development.xget.guide.opensuse.summary',
    format: "{proxy}/opensuse/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.opensuse.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/opensuse/distribution/leap/15.5/repo/oss/x86_64/vim-9.0.1572-150500.20.8.1.x86_64.rpm\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.linux.zypper.title',
        commands: [
          { cmd: 'sudo zypper mr -d repo-oss' },
          { cmd: 'sudo zypper ar -f {proxy}/opensuse/distribution/leap/15.5/repo/oss/ repo-oss-xget' },
          { cmd: 'sudo zypper refresh' },
        ],
      },
    ],
  },
  arch: {
    summaryKey: 'development.xget.guide.arch.summary',
    format: "{proxy}/arch/<path>",
    sections: [
      {
        titleKey: 'development.xget.guide.arch.s0.title',
        commands: [
          { cmd: "wget -c \"{proxy}/arch/core/os/x86_64/linux-6.6.10.arch1-1-x86_64.pkg.tar.zst\"" },
        ],
      },
      {
        titleKey: 'development.xget.guide.linux.pacman.title',
        commands: [
          { cmd: 'sudo cp /etc/pacman.d/mirrorlist /etc/pacman.d/mirrorlist.backup' },
          { cmd: "echo 'Server = {proxy}/arch/$repo/os/$arch' | sudo tee /etc/pacman.d/mirrorlist" },
          { cmd: 'sudo pacman -Sy' },
        ],
      },
    ],
  },
}
