import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { walkSource } from './lib/scratch-files.mjs';
const root = path.resolve('src/client');
const localeRoot = path.resolve('src/shared/locales');
const failures = [];
const forbiddenCjk = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;
const visibleAttributes = new Set(['alt', 'aria-label', 'description', 'hint', 'label', 'placeholder', 'title']);
const ruleExampleCache = new WeakMap();
const allowedHanFragments = new Map([
    // A language's name is the only label its speakers look for: "Chinese" is not what a reader picks
    // when the list is offering the endonym. These are data about the language, not interface copy.
    [path.resolve('src/client/features/reading/reader/AppearancePanel.tsx'), [
        '\u7b80\u4f53\u4e2d\u6587',
        '\u7e41\u9ad4\u4e2d\u6587',
        '\u65e5\u672c\u8a9e',
    ]],
    // The EPUB fixture is a Chinese book on purpose: the parser is proved against the title, creator and
    // chapter names a reader actually has, and an ASCII-only fixture would leave the path that matters
    // untested. Longest first, because the gate strips one occurrence per listed fragment.
    [path.resolve('tests/reading-fixtures.ts'), [
        '\u7b2c\u4e00\u6bb5\u6587\u5b57\u3002',
        '\u7b2c\u4e8c\u6bb5\u6587\u5b57\uff0c\u542b',
        '\u6d4b\u8bd5\u51fa\u7248\u793e',
        '\u6d4b\u8bd5\u4e66',
        '\u6d4b\u8bd5\u4e66',
        '\u7b2c\u4e00\u7ae0',
        '\u7b2c\u4e00\u7ae0',
        '\u7b2c\u4e8c\u7ae0',
        '\u7b2c\u4e8c\u7ae0',
        '\u7b2c\u4e00\u573a',
        '\u67d0\u4f5c\u8005',
        '\u4e0b\u4e00\u7ae0',
        '\u5f3a\u8c03',
        '\u5c01\u9762',
        '\u5c01\u9762',
        '\u3002',
    ]],
    // A member name with a space and a Han character is the case under test: the reader has to answer a
    // percent-encoded reference for the decoded name the archiver wrote.
    [path.resolve('tests/reading-zip.test.ts'), [
        '\u7b2c',
        '\u7ae0',
    ]],
    [path.resolve('README.md'), ['<a href="./README_ZH.md">\u4e2d\u6587</a>']],
    // The OAuth consent page is a self-contained HTML document with its own
    // language switch (cookie-based); it does not use the React i18n layer.
    [path.resolve('src/worker/routes/mcp-authorize.ts'), [        'AI \u4e0e MCP',
        '\u6388\u6743',
        '\u9700\u8981\u4e24\u6b65\u9a8c\u8bc1\uff1a\u8bf7\u5728 Inkstone \u767b\u5f55\u9875\u5b8c\u6210\u9a8c\u8bc1\u540e\u518d\u56de\u5230\u6b64\u5904',
        '\u5207\u6362\u4e3a\u82f1\u6587',
        'MCP \u5ba2\u6237\u7aef',
        '\u8bf7\u6c42\u8bbf\u95ee',
        '\u5df2\u767b\u5f55\u4e3a ',
        '\u3002\u4ec5\u53ef\u8bbf\u95ee\u6b64\u8d26\u6237\u7684\u7b14\u8bb0\u3002',
        '\u6743\u9650',
        '\u8bfb\u53d6\u4e0e\u641c\u7d22\u7b14\u8bb0',
        '\u5fc5\u9700\u3002\u8fde\u63a5\u7684 AI \u5ba2\u6237\u7aef\u53ea\u4f1a\u6536\u5230\u5de5\u5177\u9009\u4e2d\u7684\u7b14\u8bb0\u5185\u5bb9\u3002',
        '\u8bfb\u53d6\u4e0e\u641c\u7d22\u7b14\u8bb0\u4e3a\u5fc5\u9700\u6743\u9650',
        '\u65b0\u5efa\u4e0e\u7f16\u8f91\u7b14\u8bb0',
        '\u5199\u5165\u64cd\u4f5c\u5305\u542b\u7248\u672c\u6821\u9a8c\u3001\u5e42\u7b49\u952e\uff0c\u5e76\u4f1a\u4fdd\u7559\u7b14\u8bb0\u5386\u53f2\u7248\u672c\u3002',
        '\u79fb\u5165\u56de\u6536\u7ad9',
        '\u4ec5\u8f6f\u5220\u9664\uff1bMCP \u4e0d\u63d0\u4f9b\u6c38\u4e45\u6e05\u9664\u529f\u80fd\u3002',
        '\u9690\u79c1',
        'Cloudflare \u6258\u7ba1\u9759\u6001\u52a0\u5bc6\u7684\u670d\u52a1\u6570\u636e\u3002\u53ea\u6709\u5de5\u5177\u8bfb\u53d6\u7b14\u8bb0\u65f6\uff0c\u5185\u5bb9\u624d\u4f1a\u53d1\u9001\u7ed9 ${clientName}\uff0c\u4e4b\u540e\u7531\u8be5\u5ba2\u6237\u7aef\u7684\u9690\u79c1\u653f\u7b56\u7ea6\u675f\u3002',
        '\u53d6\u6d88',
        '\u5141\u8bb8\u8bbf\u95ee',
        '\u767b\u5f55\u4ee5\u6388\u6743 ${clientName}',
        '\u5bc6\u7801\u53ea\u4f1a\u53d1\u9001\u5230\u5f53\u524d Inkstone \u90e8\u7f72\u3002',
        'Inkstone \u8d26\u6237',
        '\u7528\u6237\u540d',
        '\u5bc6\u7801',
        '\u767b\u5f55\u5e76\u7ee7\u7eed',
        '\u8fd8\u6ca1\u6709\u8d26\u6237\uff1f\u8bf7\u5148\u5728\u53e6\u4e00\u4e2a\u6807\u7b7e\u9875\u6253\u5f00 Inkstone\u3002',
        '\u767b\u5f55\u5931\u8d25',
        '\u6388\u6743\u5931\u8d25',
        '\u6253\u5f00 Inkstone',
        'MCP \u5df2\u5728 Inkstone \u8bbe\u7f6e\u4e2d\u505c\u7528\u3002',
        '\u672a\u77e5\u7684 OAuth \u5ba2\u6237\u7aef\u3002',
        '\u672a\u6ce8\u518c\u5916\u90e8\u5ba2\u6237\u7aef\uff0c\u6765\u6e90\u5730\u5740 ${host}\uff0c\u8bf7\u6838\u5bf9\u540e\u518d\u6388\u6743\u3002',
        'Inkstone \u4f1a\u8bdd\u5df2\u8fc7\u671f\uff0c\u8bf7\u767b\u5f55\u540e\u91cd\u8bd5\u3002',
        '\u4e2d\u6587',
    ]],
    // Address data is localized place content, not interface copy: city and region names are the
    // values a generated test profile must print in the reader's chosen language.
    [path.resolve('src/shared/country.ts'), ['\u672a\u77e5\u5730\u533a']],
    [path.resolve('src/shared/tools/address/engine/format.ts'), ['\u9999\u6e2f']],
    // The scatter table's own column vocabulary, matched against a note's cells and never rendered.
    // See inputVocabularyConstants for the AST half of the same allowance.
    [path.resolve('src/client/lib/markdown/chart/columns.ts'), [
        '\u6a2a\u5750\u6807',
        '\u7eb5\u5750\u6807',
        '\u5927\u5c0f',
        '\u7cfb\u5217',
        '\u5206\u7ec4',
    ]],
    // The demo data that exercises that vocabulary: the same column words plus two group labels, each
    // written once so the first-occurrence replacement below covers the whole file.
    [path.resolve('src/client/lib/markdown/chart/config.test.ts'), [
        '\u6a2a\u5750\u6807',
        '\u7eb5\u5750\u6807',
        '\u5927\u5c0f',
        '\u7cfb\u5217',
        '\u5206\u7ec4',
        '\u7ec4\u4e00',
        '\u7ec4\u4e8c',
    ]],
    // Slice-chart fixtures: the value column word appears in two tables, and the gate's allowance
    // replaces one occurrence per listed fragment, so it is named twice rather than widened.
    [path.resolve('src/client/lib/markdown/enhance-chart.test.ts'), [
        '\u6570\u503c',
        '\u6570\u503c',
        '\u7532',
        '\u4e59',
        '\u4e19',
        '\u4e00',
        '\u4e8c',
    ]],
    // The timeline fixture is the reference project's own demo text, copied verbatim so the
    // space-free `:::timeline` spelling and the Han titles are exercised as authors write them.
    [path.resolve('src/client/lib/markdown/timeline.test.ts'), [
        '\u53d1\u5c55\u5386\u7a0b',
        '\u53d1\u5c55\u5386\u7a0b',
        '\u9879\u76ee\u5f00\u6e90',
        '\u9879\u76ee\u5f00\u6e90',
        '\u6b63\u5f0f\u5f00\u6e90',
    ]],
    // A built-in template tags its notes with a Han label, so the tag merge has to keep a
    // non-ASCII item in a flow list intact. The gate replaces one occurrence per listed
        // fragment, so the tag is named as many times as the fixture spells it.
    // A tag view is the case that matters for the merge, and the built-in catalog tags in Han,
    // so the fixture spells the tag twice: once going in, once coming back out.
    [path.resolve('src/client/store/new-note.test.ts'), [
        '\u6bcf\u65e5',
        '\u6bcf\u65e5',
    ]],
    [path.resolve('src/client/features/templates/gallery-persist.test.ts'), [
        // The separators a Chinese keyboard produces are the thing under test.
        '\uFF0C',
        '\u3001',
    ]],
    [path.resolve('src/shared/note-template-render.test.ts'), [
        '\u6bcf\u65e5',
        '\u6bcf\u65e5',
        '\u6bcf\u65e5',
        '\u5e74\u5ea6\u8ba1\u5212',
        '\u5e74\u5ea6\u8ba1\u5212',
        // YAML-hostile folder names, which only exist in the language users type them in.
        '\u5de5\u4f5c: \u9879\u76ee',
        '\u5de5\u4f5c: \u9879\u76ee',
        '\u5de5\u4f5c: \u9879\u76ee',
        '\u5de5\u4f5c: \u9879\u76ee',
        '\u5de5\u4f5c: \u9879\u76ee',
        '\u5de5\u4f5c: \u9879\u76ee',
        '\u5de5\u4f5c: \u9879\u76ee',
        '\u4e2d\u6587 \u540d\u79f0',
        '\u4e2d\u6587',
        '\u8349\u7a3f',
    ]],
    [path.resolve('src/client/lib/emoji-catalog.test.ts'), [
        // Icon search has to answer in the language the user types it in, so the probe words are Han.
        '\u6587\u4ef6\u5939',
        '\u6587\u4ef6\u5939',
        'plane \u98de\u673a',
        '\u7ea2 \u70b9',
    ]],
    [path.resolve('src/client/editor/text-format.test.ts'), [
        // The width converter is defined by the characters it swaps, so every case is written in the
        // script under test. Each fragment is listed once per place it is spelled.
        '1. buy\uff08a\uff0cb\uff09',
        '\u4f60\u597d\uff0c\u4e16\u754c.',
        '\u4f60\u597d\uff0c\u4e16\u754c\u3002',
        '\uff21\uff11\uff08\uff58\uff09\u3000\uff31',
        '\u7b2c\u4e09\u3002\u3001\u7ae0',
        '\u7b2c\u4e09.,\u7ae0',
        '`\uff0c\u3002` $\uff0c$ %%\uff0c%% [[\uff0c]] [\uff0c](https://ex.com/\uff0c) \uff0c',
        '`\uff0c\u3002` $\uff0c$ %%\uff0c%% [[\uff0c]] [\uff0c](https://ex.com/\uff0c) ,',
    ]],
    // The layout block's fixtures are the reference plugin's own demo line, copied verbatim so the
    // alternate embed spellings and a Han label are exercised the way an author writes them.
    [path.resolve('src/client/lib/markdown/media-layout.test.ts'), ['\u8bbe\u8ba1\u8349\u56fe', '\u8bbe\u8ba1\u8349\u56fe', '\u8bbe\u8ba1\u8349\u56fe']],
    [path.resolve('src/client/lib/markdown/media-block.test.ts'), ['\u8bbe\u8ba1\u8349\u56fe']],
    [path.resolve('src/client/lib/markdown/media-layout-source.test.ts'), ['\u8bbe\u8ba1\u8349\u56fe']],
    // The start-up failure screen is the one message that cannot come from the catalog: a document
    // served one build behind loses the locale chunk, and the screen exists to be readable exactly
    // then. It lives in the script that runs before any module, so the copy ships with it.
    [path.resolve('public/boot.js'), [
        '\u8fd9\u4e2a\u9875\u9762\u6765\u81ea\u65e7\u7248\u672c\uff0c\u91cd\u65b0\u52a0\u8f7d\u53ef\u4ee5\u53d6\u5230\u5f53\u524d\u7248\u672c\u3002',
        'Inkstone \u6ca1\u80fd\u542f\u52a8',
        '\u91cd\u65b0\u52a0\u8f7d',
    ]],
]);
/**
 * Named constants that hold the vocabulary a note is written *with* rather than the copy a page renders.
 * A chart table's scatter headers name the columns the author chose, and they must mean the same chart
 * whatever language the reader's interface is in, so they cannot come from the locale catalog. Only these
 * constants' own initializers are exempt — a Han literal anywhere else still fails the gate.
 *
 * `CJK_DATE_FIXTURES` is the same argument in a test: a QuickAdd date format and the heading a reader
 * writes with it are note text the ordering rule has to *read*, so a Chinese user's real headings are
 * what the test must feed it. ASCII would prove the rule on a shape nobody has.
 *
 * `CJK_CHOICE_FIXTURES` is that argument one level up: a choice's name is text the reader typed, and
 * the launcher and the palette filter it through the same fuzzy + pinyin path the notes use.
 *
 * `TITLE_BREAK_PUNCTUATION` is the assistant's own version of the heading rule: a long first line of
 * a conversation is cut after a clause mark, and the full-width marks are what the reader typed.
 *
 * The lunar block (`TERM_NAMES`, `LUNAR_MONTH_NAMES`, `LUNAR_DAY_NAMES`, `GANZI_VOCABULARY`,
 * `ALMANAC_TEXT`, `FESTIVAL_DATA`) is the almanac's own vocabulary: a solar term, a sexagenary year
 * or a traditional feast keeps its name whatever language the interface is in, and the calendar
 * prints it beside a translated day number. The `LUNAR_*`/`TERM_*` fixtures are the same argument in
 * a test - the table is only worth having if the test can read what it produces.
 */
const inputVocabularyConstants = new Set(['SCATTER_HEADER_WORDS', 'EMOJI_ICON_CATEGORIES', 'EMOJI_UNICODE_GROUPS', 'PROTECTED_SPANS', 'HALF_TO_FULL', 'FULL_TO_HALF', 'CJK_DATE_FIXTURES', 'CJK_CHOICE_FIXTURES', 'TERM_NAMES', 'LUNAR_MONTH_NAMES', 'LUNAR_DAY_NAMES', 'GANZI_VOCABULARY', 'ALMANAC_TEXT', 'FESTIVAL_DATA', 'LUNAR_ALMANAC_FIXTURES', 'LUNAR_TERM_FIXTURES', 'LUNAR_DAY_NAME_FIXTURES', 'LUNAR_MONTH_NAME_FIXTURES', 'LUNAR_SHORT_NAME_FIXTURES', 'FESTIVAL_CELL_FIXTURES', 'LUNAR_FESTIVAL_FIXTURES', 'ALMANAC_WORDS', 'ALMANAC_LOADER_FIXTURES', 'HAN_PUNCTUATION_CLASS', 'HEADINGS_TRAILING_PUNCTUATION', 'hanCharacterOrCommonChinesePunctuationRegex',
    // The language picker's endonyms: a reader looks for the language's own name rather than for the
    // translation of it, so these are data about the language and not interface copy.
    'TARGET_LANGUAGES',
    // The chat composer's own punctuation table: the values are data the assistant edits, not copy.
    'TITLE_BREAK_PUNCTUATION',
    // What a CSV boolean column accepts as "yes". A file is the reader's artefact, not the interface's:
    // the vocabulary has to hold whatever they or their spreadsheet wrote, whatever language the app
    // happens to be in when the file is read back.
    'CSV_YES_WORDS',
    'CSV_NO_WORDS',
    // Password vault CSV/TXT import column vocabulary
    'PASSWORD_CSV_HEADERS',
    'IMPORT_TXT_VOCABULARY',
    // Prompt Optimizer's image-understanding vocabulary: the Chinese branch is model input for the
    // Chinese template edition, mirroring the reference project's own prompt data.
    'IMAGE_UNDERSTANDING_VOCABULARY',
    // The optimizer's global stable prefix: its few-shot pair is model input, in the source prompt's
    // language, not interface copy.
    'GLOBAL_STABLE_PREFIX',
    // Structured compare guidance, role names and subject labels are model input for each template
    // edition, matching the reference project's prompt copy rather than the interface.
    'STRUCTURED_COMPARE_COPY',
    // Tools Color Assistant traditional datasets & AI prompt vocabularies
    'TRADITIONAL_CHINESE_COLORS',
    'TRADITIONAL_NIPPON_COLORS',
    'COLOR_AI_PALETTE_SYSTEM',
    'COLOR_AI_NAMER_SYSTEM',
    'COLOR_AI_FALLBACK_NAMES',
    'COLOR_AI_FALLBACK_STORIES']);
// The built-in note template bodies live in their own file so they stay out of the
// start-up locale chunk. The gate reads them as one catalog with the rest, otherwise
// the two languages would be proven against each other only for the keys that happen
// to sit in the main file.
const noteTemplateBodyFiles = {
    en: [path.join(localeRoot, 'en-US-note-template-content.ts'), 'EN_US_NOTE_TEMPLATE_CONTENT'],
    zh: [path.join(localeRoot, 'zh-CN-note-template-content.ts'), 'ZH_CN_NOTE_TEMPLATE_CONTENT'],
};
// The assistant's model instructions are a catalog of their own so the worker can assemble a prompt
// without loading the interface strings, and the interface never loads the instructions. They are read
// by the prompt builder rather than by `t()`, so they keep short key names instead of the dotted form
// the interface keys are held to — but the two languages are still proven against each other below.
const assistantPromptBodyFiles = {
    en: [path.join(localeRoot, 'en-US-assistant-prompt.ts'), 'EN_US_ASSISTANT_PROMPT'],
    zh: [path.join(localeRoot, 'zh-CN-assistant-prompt.ts'), 'ZH_CN_ASSISTANT_PROMPT'],
};
const memoCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-memos.ts'), 'EN_US_MEMOS'],
        [path.join(localeRoot, 'en-US-memos-core.ts'), 'EN_US_MEMOS_CORE'],
        [path.join(localeRoot, 'en-US-memos-org.ts'), 'EN_US_MEMOS_ORG'],
        [path.join(localeRoot, 'en-US-memos-media.ts'), 'EN_US_MEMOS_MEDIA'],
        [path.join(localeRoot, 'en-US-memos-share.ts'), 'EN_US_MEMOS_SHARE'],
        [path.join(localeRoot, 'en-US-memos-data.ts'), 'EN_US_MEMOS_DATA'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-memos.ts'), 'ZH_CN_MEMOS'],
        [path.join(localeRoot, 'zh-CN-memos-core.ts'), 'ZH_CN_MEMOS_CORE'],
        [path.join(localeRoot, 'zh-CN-memos-org.ts'), 'ZH_CN_MEMOS_ORG'],
        [path.join(localeRoot, 'zh-CN-memos-media.ts'), 'ZH_CN_MEMOS_MEDIA'],
        [path.join(localeRoot, 'zh-CN-memos-share.ts'), 'ZH_CN_MEMOS_SHARE'],
        [path.join(localeRoot, 'zh-CN-memos-data.ts'), 'ZH_CN_MEMOS_DATA'],
    ],
};
const emailCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-email-mcp.ts'), 'EN_US_EMAIL_MCP'],
        [path.join(localeRoot, 'en-US-email-backup.ts'), 'EN_US_EMAIL_BACKUP'],
        [path.join(localeRoot, 'en-US-email-org.ts'), 'EN_US_EMAIL_ORG'],
        [path.join(localeRoot, 'en-US-email-contacts.ts'), 'EN_US_EMAIL_CONTACTS'],
        [path.join(localeRoot, 'en-US-email-stats.ts'), 'EN_US_EMAIL_STATS'],
        [path.join(localeRoot, 'en-US-email-shortcuts.ts'), 'EN_US_EMAIL_SHORTCUTS'],
        [path.join(localeRoot, 'en-US-email-compose.ts'), 'EN_US_EMAIL_COMPOSE'],
        [path.join(localeRoot, 'en-US-email-raw.ts'), 'EN_US_EMAIL_RAW'],
        [path.join(localeRoot, 'en-US-email-rules.ts'), 'EN_US_EMAIL_RULES'],
        [path.join(localeRoot, 'en-US-email-templates.ts'), 'EN_US_EMAIL_TEMPLATES'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-email-mcp.ts'), 'ZH_CN_EMAIL_MCP'],
        [path.join(localeRoot, 'zh-CN-email-backup.ts'), 'ZH_CN_EMAIL_BACKUP'],
        [path.join(localeRoot, 'zh-CN-email-org.ts'), 'ZH_CN_EMAIL_ORG'],
        [path.join(localeRoot, 'zh-CN-email-contacts.ts'), 'ZH_CN_EMAIL_CONTACTS'],
        [path.join(localeRoot, 'zh-CN-email-stats.ts'), 'ZH_CN_EMAIL_STATS'],
        [path.join(localeRoot, 'zh-CN-email-shortcuts.ts'), 'ZH_CN_EMAIL_SHORTCUTS'],
        [path.join(localeRoot, 'zh-CN-email-compose.ts'), 'ZH_CN_EMAIL_COMPOSE'],
        [path.join(localeRoot, 'zh-CN-email-raw.ts'), 'ZH_CN_EMAIL_RAW'],
        [path.join(localeRoot, 'zh-CN-email-rules.ts'), 'ZH_CN_EMAIL_RULES'],
        [path.join(localeRoot, 'zh-CN-email-templates.ts'), 'ZH_CN_EMAIL_TEMPLATES'],
    ],
};
const musicCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-music.ts'), 'EN_US_MUSIC'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-music.ts'), 'ZH_CN_MUSIC'],
    ],
};
const navCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-nav.ts'), 'EN_US_NAV'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-nav.ts'), 'ZH_CN_NAV'],
    ],
};
const clouddriveCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-clouddrive.ts'), 'EN_US_CLOUDDRIVE'],
        [path.join(localeRoot, 'en-US-clouddrive-admin.ts'), 'EN_US_CLOUDDRIVE_ADMIN'],
        [path.join(localeRoot, 'en-US-clouddrive-media.ts'), 'EN_US_CLOUDDRIVE_MEDIA'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-clouddrive.ts'), 'ZH_CN_CLOUDDRIVE'],
        [path.join(localeRoot, 'zh-CN-clouddrive-admin.ts'), 'ZH_CN_CLOUDDRIVE_ADMIN'],
        [path.join(localeRoot, 'zh-CN-clouddrive-media.ts'), 'ZH_CN_CLOUDDRIVE_MEDIA'],
    ],
};
const websshCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-webssh.ts'), 'EN_US_WEBSSH'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-webssh.ts'), 'ZH_CN_WEBSSH'],
    ],
};
const imgbedCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-imgbed.ts'), 'EN_US_IMGBED'],
        [path.join(localeRoot, 'en-US-imgbed-help.ts'), 'EN_US_IMGBED_HELP'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-imgbed.ts'), 'ZH_CN_IMGBED'],
        [path.join(localeRoot, 'zh-CN-imgbed-help.ts'), 'ZH_CN_IMGBED_HELP'],
    ],
};
const toolsCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-tools.ts'), 'EN_US_TOOLS'],
        [path.join(localeRoot, 'en-US-calculator.ts'), 'EN_US_CALCULATOR'],
        [path.join(localeRoot, 'en-US-calculator-ui.ts'), 'EN_US_CALCULATOR_UI'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-tools.ts'), 'ZH_CN_TOOLS'],
        [path.join(localeRoot, 'zh-CN-calculator.ts'), 'ZH_CN_CALCULATOR'],
        [path.join(localeRoot, 'zh-CN-calculator-ui.ts'), 'ZH_CN_CALCULATOR_UI'],
    ],
};
const scriptshubCatalogFiles = {
    en: [[path.join(localeRoot, 'en-US-scriptshub.ts'), 'EN_US_SCRIPTSHUB']],
    zh: [[path.join(localeRoot, 'zh-CN-scriptshub.ts'), 'ZH_CN_SCRIPTSHUB']],
};
const youtubeCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-youtube.ts'), 'EN_US_YOUTUBE'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-youtube.ts'), 'ZH_CN_YOUTUBE'],
    ],
};
const calendarCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-calendar.ts'), 'EN_US_CALENDAR'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-calendar.ts'), 'ZH_CN_CALENDAR'],
    ],
};
const inkCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-ink.ts'), 'EN_US_INK'],
        [path.join(localeRoot, 'en-US-ink-elements.ts'), 'EN_US_INK_ELEMENTS'],
        [path.join(localeRoot, 'en-US-ink-settings.ts'), 'EN_US_INK_SETTINGS'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-ink.ts'), 'ZH_CN_INK'],
        [path.join(localeRoot, 'zh-CN-ink-elements.ts'), 'ZH_CN_INK_ELEMENTS'],
        [path.join(localeRoot, 'zh-CN-ink-settings.ts'), 'ZH_CN_INK_SETTINGS'],
    ],
};
const cloudflareCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-cloudflare-accounts.ts'), 'EN_US_CLOUDFLARE_ACCOUNTS'],
        [path.join(localeRoot, 'en-US-cloudflare-dashboard.ts'), 'EN_US_CLOUDFLARE_DASHBOARD'],
        [path.join(localeRoot, 'en-US-cloudflare-dns.ts'), 'EN_US_CLOUDFLARE_DNS'],
        [path.join(localeRoot, 'en-US-cloudflare-network.ts'), 'EN_US_CLOUDFLARE_NETWORK'],
        [path.join(localeRoot, 'en-US-cloudflare-workers.ts'), 'EN_US_CLOUDFLARE_WORKERS'],
        [path.join(localeRoot, 'en-US-cloudflare-storage.ts'), 'EN_US_CLOUDFLARE_STORAGE'],
        [path.join(localeRoot, 'en-US-cloudflare-tunnels.ts'), 'EN_US_CLOUDFLARE_TUNNELS'],
        [path.join(localeRoot, 'en-US-cloudflare-ai.ts'), 'EN_US_CLOUDFLARE_AI'],
        [path.join(localeRoot, 'en-US-cloudflare-browser-render.ts'), 'EN_US_CLOUDFLARE_BROWSER_RENDER'],
        [path.join(localeRoot, 'en-US-cloudflare-store.ts'), 'EN_US_CLOUDFLARE_STORE'],
        [path.join(localeRoot, 'en-US-cloudflare-settings.ts'), 'EN_US_CLOUDFLARE_SETTINGS'],
        [path.join(localeRoot, 'en-US-cloudflare-platform.ts'), 'EN_US_CLOUDFLARE_PLATFORM'],
        [path.join(localeRoot, 'en-US-cloudflare-alerting.ts'), 'EN_US_CLOUDFLARE_ALERTING'],
        [path.join(localeRoot, 'en-US-cloudflare-toolbox.ts'), 'EN_US_CLOUDFLARE_TOOLBOX'],
        [path.join(localeRoot, 'en-US-cloudflare-zero-trust.ts'), 'EN_US_CLOUDFLARE_ZERO_TRUST'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-cloudflare-accounts.ts'), 'ZH_CN_CLOUDFLARE_ACCOUNTS'],
        [path.join(localeRoot, 'zh-CN-cloudflare-dashboard.ts'), 'ZH_CN_CLOUDFLARE_DASHBOARD'],
        [path.join(localeRoot, 'zh-CN-cloudflare-dns.ts'), 'ZH_CN_CLOUDFLARE_DNS'],
        [path.join(localeRoot, 'zh-CN-cloudflare-network.ts'), 'ZH_CN_CLOUDFLARE_NETWORK'],
        [path.join(localeRoot, 'zh-CN-cloudflare-workers.ts'), 'ZH_CN_CLOUDFLARE_WORKERS'],
        [path.join(localeRoot, 'zh-CN-cloudflare-storage.ts'), 'ZH_CN_CLOUDFLARE_STORAGE'],
        [path.join(localeRoot, 'zh-CN-cloudflare-tunnels.ts'), 'ZH_CN_CLOUDFLARE_TUNNELS'],
        [path.join(localeRoot, 'zh-CN-cloudflare-ai.ts'), 'ZH_CN_CLOUDFLARE_AI'],
        [path.join(localeRoot, 'zh-CN-cloudflare-browser-render.ts'), 'ZH_CN_CLOUDFLARE_BROWSER_RENDER'],
        [path.join(localeRoot, 'zh-CN-cloudflare-store.ts'), 'ZH_CN_CLOUDFLARE_STORE'],
        [path.join(localeRoot, 'zh-CN-cloudflare-settings.ts'), 'ZH_CN_CLOUDFLARE_SETTINGS'],
        [path.join(localeRoot, 'zh-CN-cloudflare-platform.ts'), 'ZH_CN_CLOUDFLARE_PLATFORM'],
        [path.join(localeRoot, 'zh-CN-cloudflare-alerting.ts'), 'ZH_CN_CLOUDFLARE_ALERTING'],
        [path.join(localeRoot, 'zh-CN-cloudflare-toolbox.ts'), 'ZH_CN_CLOUDFLARE_TOOLBOX'],
        [path.join(localeRoot, 'zh-CN-cloudflare-zero-trust.ts'), 'ZH_CN_CLOUDFLARE_ZERO_TRUST'],
    ],
};
const projectCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-project.ts'), 'EN_US_PROJECT'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-project.ts'), 'ZH_CN_PROJECT'],
    ],
};
const inknoteCatalogFiles = {
    en: [[path.join(localeRoot, 'en-US-inknote.ts'), 'EN_US_INKNOTE']],
    zh: [[path.join(localeRoot, 'zh-CN-inknote.ts'), 'ZH_CN_INKNOTE']],
};
const developmentCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-development-database.ts'), 'EN_US_DEVELOPMENT_DATABASE'],
        [path.join(localeRoot, 'en-US-development-database-notify.ts'), 'EN_US_DEVELOPMENT_DATABASE_NOTIFY'],
        [path.join(localeRoot, 'en-US-development-apitester.ts'), 'EN_US_DEVELOPMENT_APITESTER'],
        [path.join(localeRoot, 'en-US-development-github.ts'), 'EN_US_DEVELOPMENT_GITHUB'],
        [path.join(localeRoot, 'en-US-development-certhub.ts'), 'EN_US_DEVELOPMENT_CERTHUB'],
        [path.join(localeRoot, 'en-US-development-icons.ts'), 'EN_US_DEVELOPMENT_ICONS'],
        [path.join(localeRoot, 'en-US-development-xget-shell.ts'), 'EN_US_DEVELOPMENT_XGET_SHELL'],
        [path.join(localeRoot, 'en-US-development-xget-core.ts'), 'EN_US_DEVELOPMENT_XGET_CORE'],
        [path.join(localeRoot, 'en-US-development-xget-platforms.ts'), 'EN_US_DEVELOPMENT_XGET_PLATFORMS'],
        [path.join(localeRoot, 'en-US-development-xget-guides.ts'), 'EN_US_DEVELOPMENT_XGET_GUIDES'],
        [path.join(localeRoot, 'en-US-development-xget-settings.ts'), 'EN_US_DEVELOPMENT_XGET_SETTINGS'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-development-database.ts'), 'ZH_CN_DEVELOPMENT_DATABASE'],
        [path.join(localeRoot, 'zh-CN-development-database-notify.ts'), 'ZH_CN_DEVELOPMENT_DATABASE_NOTIFY'],
        [path.join(localeRoot, 'zh-CN-development-apitester.ts'), 'ZH_CN_DEVELOPMENT_APITESTER'],
        [path.join(localeRoot, 'zh-CN-development-github.ts'), 'ZH_CN_DEVELOPMENT_GITHUB'],
        [path.join(localeRoot, 'zh-CN-development-certhub.ts'), 'ZH_CN_DEVELOPMENT_CERTHUB'],
        [path.join(localeRoot, 'zh-CN-development-icons.ts'), 'ZH_CN_DEVELOPMENT_ICONS'],
        [path.join(localeRoot, 'zh-CN-development-xget-shell.ts'), 'ZH_CN_DEVELOPMENT_XGET_SHELL'],
        [path.join(localeRoot, 'zh-CN-development-xget-core.ts'), 'ZH_CN_DEVELOPMENT_XGET_CORE'],
        [path.join(localeRoot, 'zh-CN-development-xget-platforms.ts'), 'ZH_CN_DEVELOPMENT_XGET_PLATFORMS'],
        [path.join(localeRoot, 'zh-CN-development-xget-guides.ts'), 'ZH_CN_DEVELOPMENT_XGET_GUIDES'],
        [path.join(localeRoot, 'zh-CN-development-xget-settings.ts'), 'ZH_CN_DEVELOPMENT_XGET_SETTINGS'],
    ],
};
const blogAdminCatalogFiles = {
    en: [
        [path.join(localeRoot, 'en-US-blog-admin.ts'), 'EN_US_BLOG_ADMIN'],
    ],
    zh: [
        [path.join(localeRoot, 'zh-CN-blog-admin.ts'), 'ZH_CN_BLOG_ADMIN'],
    ],
};
const catalogFragments = {
    // The English catalog is split in two so neither object literal's inferred type exceeds the
    // declaration-emit serialization limit (TS7056); both halves are read as one catalog here.
    en: [[path.join(localeRoot, 'en-US.ts'), 'CORE_MESSAGES_TAIL_A'], [path.join(localeRoot, 'en-US.ts'), 'CORE_MESSAGES_TAIL_B'], noteTemplateBodyFiles.en, ...memoCatalogFiles.en, ...emailCatalogFiles.en, ...musicCatalogFiles.en, ...clouddriveCatalogFiles.en, ...websshCatalogFiles.en, ...imgbedCatalogFiles.en, ...navCatalogFiles.en, ...toolsCatalogFiles.en, ...scriptshubCatalogFiles.en, ...youtubeCatalogFiles.en, ...calendarCatalogFiles.en, ...cloudflareCatalogFiles.en, ...inkCatalogFiles.en, ...inknoteCatalogFiles.en, ...blogAdminCatalogFiles.en, ...developmentCatalogFiles.en, ...projectCatalogFiles.en],
    zh: [noteTemplateBodyFiles.zh, ...memoCatalogFiles.zh, ...emailCatalogFiles.zh, ...musicCatalogFiles.zh, ...clouddriveCatalogFiles.zh, ...websshCatalogFiles.zh, ...imgbedCatalogFiles.zh, ...navCatalogFiles.zh, ...toolsCatalogFiles.zh, ...scriptshubCatalogFiles.zh, ...youtubeCatalogFiles.zh, ...calendarCatalogFiles.zh, ...cloudflareCatalogFiles.zh, ...inkCatalogFiles.zh, ...inknoteCatalogFiles.zh, ...blogAdminCatalogFiles.zh, ...developmentCatalogFiles.zh, ...projectCatalogFiles.zh],
};
// Chinese is legal in a zh locale catalog and nowhere else; every other file is held to English.
// The subscription notifications are a catalog of their own because the worker writes them and must
// not carry the interface's seven thousand keys to reach twenty sentences.
// The API Tester's mock pools are sample data a user generates, not interface copy: a Chinese
// mock record is what the zh generator is asked to produce.
const hanAllowedCatalogs = [path.join(localeRoot, 'zh-CN.ts'), ...catalogFragments.zh.map(([file]) => file), assistantPromptBodyFiles.zh[0], path.join(localeRoot, 'zh-CN-subscriptions-notify.ts'), path.join(localeRoot, 'zh-CN-todo-notify.ts'), path.join(localeRoot, 'zh-CN-note-notify.ts'), path.join(localeRoot, 'zh-CN-calendar-notify.ts'), path.join(localeRoot, 'zh-CN-project-notify.ts'), path.join(localeRoot, 'zh-CN-development-database-notify.ts'), path.join(localeRoot, 'zh-CN-certhub-notify.ts'), path.join(localeRoot, 'zh-CN-quick-add-keywords.ts'), path.join(localeRoot, 'zh-CN-calendar-csv.ts'), path.join(localeRoot, 'zh-CN-calendar-booking.ts'), path.join(localeRoot, 'zh-CN-shortlinks-public.ts'), path.join(localeRoot, 'zh-CN-scriptshub-public.ts'), path.join(localeRoot, '..', 'development/api-tester/mock-data.ts')];
// Emoji keyword tables carry localized `zh` search terms next to each emoji's English name. They are
// picker data rather than interface copy and stay in one fixed directory so this exemption stays narrow.
const isEmojiKeywordDataFile = (file) => path.dirname(file) === path.resolve('src/client/lib') && path.basename(file).startsWith('emoji-unicode-data-');
function readCatalog(variableFile, variableName, fragments) {
    const messages = readMessages(variableFile, variableName);
    for (const [file, name] of fragments) {
        for (const [key, value] of readMessages(file, name)) {
            if (messages.has(key))
                failures.push(`duplicate message across catalog files: ${key}`);
            messages.set(key, value);
        }
    }
    return messages;
}
const english = readCatalog(path.join(localeRoot, 'en-US.ts'), 'CORE_MESSAGES', catalogFragments.en);
const chinese = readCatalog(path.join(localeRoot, 'zh-CN.ts'), 'ZH_CORE_MESSAGES', catalogFragments.zh);
{
    const instructions = readMessages(assistantPromptBodyFiles.en[0], assistantPromptBodyFiles.en[1]);
    const translated = readMessages(assistantPromptBodyFiles.zh[0], assistantPromptBodyFiles.zh[1]);
    for (const [key, value] of instructions) {
        if (!translated.has(key))
            failures.push(`missing zh-CN assistant prompt: ${key}`);
        else if (placeholders(value) !== placeholders(translated.get(key)))
            failures.push(`assistant prompt placeholder mismatch: ${key}`);
        if (forbiddenCjk.test(value))
            failures.push(`untranslated en-US assistant prompt: ${key}`);
    }
    for (const key of translated.keys()) {
        if (!instructions.has(key))
            failures.push(`missing en-US assistant prompt: ${key}`);
    }
}
for (const key of english.keys()) {
    if (!chinese.has(key))
        failures.push(`missing zh-CN message: ${key}`);
    if (!/^[a-z][a-z0-9]*(?:\.[a-z0-9_]+)+$/.test(key))
        failures.push(`invalid English message key: ${key}`);
    if (forbiddenCjk.test(key))
        failures.push(`Chinese text used as a message key: ${key}`);
}
for (const key of chinese.keys()) {
    if (!english.has(key))
        failures.push(`missing en-US message: ${key}`);
}
for (const [key, value] of english) {
    if (forbiddenCjk.test(value))
        failures.push(`untranslated en-US message: ${key}`);
    if (placeholders(value) !== placeholders(chinese.get(key) ?? ''))
        failures.push(`placeholder mismatch: ${key}`);
}
// Chinese interface copy uses its own word for an entry and keeps "Memos" only as the product name.
for (const [key, value] of chinese) {
    if (key.startsWith('memos.') && /(?<![A-Za-z])memo(?!s(?![A-Za-z]))/i.test(value))
        failures.push(`untranslated memo term in zh-CN message: ${key}`);
}
const englishOnlyPaths = [
    path.resolve('src'),
    path.resolve('scripts'),
    path.resolve('tests'),
    path.resolve('public'),
    path.resolve('.github'),
];
for (const file of englishOnlyPaths.flatMap((target) => fs.existsSync(target) ? [...walkSource(target)] : [])) {
    // A test file holds note text and expected output, never interface copy, which is the same
    // exemption the scan below gives it.
    if (hanAllowedCatalogs.includes(file) || !isTextSource(file) || file.includes(".test."))
        continue;
    // Ported prompt-template data: the Chinese editions are model input, not interface copy. They live
    // under their own directory so this exemption cannot widen to application code.
    if (file.startsWith(path.resolve('src/shared/tools/prompt-optimizer/builtin') + path.sep))
        continue;
    // Emoji keyword tables are picker data; their single exemption lives beside `hanAllowedCatalogs`.
    if (isEmojiKeywordDataFile(file))
        continue;
    // Address place-name data and its self-contained public share page are content surfaces, not
    // React interface copy: the data files hold localized city/region names, and the share page
    // ships its own bilingual HTML shell for anonymous readers.
    if (file.startsWith(path.resolve('src/shared/tools/address/data') + path.sep))
        continue;
    if (file === path.resolve('src/shared/tools/address/engine/format.ts') ||
        file === path.resolve('src/shared/tools/address/engine/translation.ts') ||
        file === path.resolve('src/shared/tools/address/engine/transliteration.ts'))
        continue;
    if (file === path.resolve('src/worker/routes/tools-address-public.ts'))
        continue;
    // public/vendor is written by @file-viewer/vite-plugin on every build: bundled third-party
    // workers and wasm loaders whose own strings are not this app's interface copy. It is generated
    // output, gitignored like dist, so scanning it would gate us on somebody else's source.
    if (file.startsWith(path.resolve('public') + path.sep + 'vendor' + path.sep))
        continue;
    // Emoji search metadata indexes Chinese keywords alongside English names so the picker can match
    // what users type; these tables are lookup data, not rendered interface copy.
    if (isEmojiDataFile(file))
        continue;
    rejectHan(file);
}
for (const file of [
    'index.html',
    'package.json',
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'vite.config.ts',
    'vitest.config.ts',
    'wrangler.toml',
    ...fs.readdirSync(process.cwd()).filter((name) => /^tsconfig.*\.json$/.test(name)),
]) {
    const target = path.resolve(file);
    if (fs.existsSync(target))
        rejectHan(target);
}
for (const file of walkSource(root)) {
    if (!/\.tsx?$/.test(file) || file.includes(`${path.sep}locales${path.sep}`) || file.endsWith(`${path.sep}i18n.ts`) || isEmojiDataFile(file))
        continue;
    const sourceText = fs.readFileSync(file, 'utf8');
    const isTestFile = file.includes('.test.');
    const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    visit(source);
    function visit(node) {
        if (ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === 't' &&
            node.arguments[0]) {
            if (!insideFunction(node))
                report(node, 'module-scope t() freezes the initial locale');
            const argument = node.arguments[0];
            if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
                if (!english.has(argument.text))
                    report(argument, `unknown message key ${JSON.stringify(argument.text)}`);
                if (/\p{Script=Han}/u.test(argument.text))
                    report(argument, 'message keys must be English identifiers');
            }
        }
        if (!isTestFile && ts.isJsxText(node) && /[\p{L}\p{N}]/u.test(node.text) && node.text.trim())
            report(node, `unlocalized JSX text ${JSON.stringify(node.text.trim())}`);
        if (!isTestFile && ts.isJsxAttribute(node) && visibleAttributes.has(node.name.text) && node.initializer && ts.isStringLiteral(node.initializer)) {
            const value = node.initializer.text.trim();
            if (value && !isTechnicalPlaceholder(node.name.text, value))
                report(node, `unlocalized ${node.name.text} attribute ${JSON.stringify(value)}`);
        }
        // The same copy arrives through a template literal, where the substitution hides it from the rule
        // above: `Select ${hex}` and `Copy ${label} value ${value}` are as unlocalized as a plain string,
        // and both were in the colour tool until this check existed.
        if (!isTestFile && ts.isJsxAttribute(node) && visibleAttributes.has(node.name.text) && node.initializer && ts.isJsxExpression(node.initializer))
            rejectSentenceCopy(node.initializer.expression, `${node.name.text} attribute`);
        if (!isTestFile &&
            ts.isJsxExpression(node) &&
            (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)))
            rejectSentenceCopy(node.expression, 'JSX text');
        if (!isTestFile &&
            (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) &&
            /\p{Script=Han}/u.test(node.text) &&
            !insideTranslationCall(node) &&
            !insideInputVocabulary(node) && !insideRuleExample(node)) {
            report(node, JSON.stringify(node.text));
        }
        ts.forEachChild(node, visit);
    }
    function report(node, message) {
        const position = source.getLineAndCharacterOfPosition(node.getStart(source));
        failures.push(`${path.relative(process.cwd(), file)}:${position.line + 1}:${position.character + 1} ${message}`);
    }
    /**
     * A template that speaks to a reader in English instead of speaking to the machine.
     *
     * Two space-separated words is the shape of a sentence, while a lone token is an identifier, a unit or
     * a file name. Syntax a translator must not touch — function calls, lengths, custom properties, hex
     * colours — is left alone, and so is a template that names a message family.
     */
    function rejectSentenceCopy(expression, where) {
        if (!expression)
            return;
        const parts = ts.isTemplateExpression(expression)
            ? [expression.head.text, ...expression.templateSpans.map((span) => span.literal.text)]
            : ts.isNoSubstitutionTemplateLiteral(expression)
                ? [expression.text]
                : [];
        if (!parts.length)
            return;
        const joined = parts.join(' ').trim();
        if (!joined || /[()]|\bpx\b|\bem\b|var\(--|--|\d+(?:\.\d+)?%|#[0-9a-f]{3,8}/i.test(joined))
            return;
        const words = joined.split(/\s+/).filter((word) => /^[A-Za-z]{3,}$/.test(word));
        if (words.length < 2)
            return;
        if (insideTranslationCall(expression) || insideInputVocabulary(expression) || insideRuleExample(expression))
            return;
        report(expression, `unlocalized ${where} template ${JSON.stringify(joined)}`);
    }
}
// The catalog is only worth shipping while every entry is reachable, so the keys are matched against
// their references from the other side too: a key nobody names is copy no reader will ever be shown.
// A reference is any string with the shape of a key, not only the first argument of a `t()` call,
// because a label reaches `t()` out of a table, a conditional branch or a `labelKey` field as often
// as it is written inline.
const keyShaped = /['"`]([a-z][a-z0-9]*(?:\.[a-z0-9_]+)+)['"`]/g;
// `t(`preview.kanban_op_${operator}`)` names a family rather than one key, so the whole family counts
// as referenced. The head has to stop where a key segment stops, which is what keeps an ordinary
// template (`preview${instanceScope}`) from exempting every key that starts with those letters.
const keyFamily = /['"`]([a-z][a-z0-9_]*(?:\.[a-z0-9_]*)*[._])\$\{|(['"])([a-z][a-z0-9_]*(?:\.[a-z0-9_]*)*[._])\2\s*\+/g;
const referenced = new Set();
const families = new Set();
for (const file of englishOnlyPaths.flatMap((target) => fs.existsSync(target) ? [...walkSource(target)] : [])) {
    // The catalogs define the keys; only the code that asks for them counts as a reference.
    if (!isTextSource(file) || file.startsWith(localeRoot + path.sep))
        continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(keyShaped))
        referenced.add(match[1]);
    for (const match of text.matchAll(keyFamily))
        families.add(match[1] ?? match[3]);
    // `tCount` builds its key from a base plus the plural arm, so the base it is handed has to register
    // both arms — otherwise the gate reads a pluralised message as two unreferenced keys and the honest
    // fix would be to stop pluralising.
    for (const match of text.matchAll(/\btCount\(\s*['"`]([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)['"`]/g)) {
        referenced.add(`${match[1]}_one`);
        referenced.add(`${match[1]}_other`);
    }
}
// A backup error is thrown as English text by the code that talks to the storage service, and
// `translateServiceMessage` answers a reader's language by finding that text's key in the catalog by
// its value: such a key is in use without ever being named. Only the code that raises those messages
// is read for them, because the same word written as interface copy in a component proves nothing.
const serviceMessagePaths = [path.resolve('src/worker'), path.resolve('src/shared'), path.resolve('src/client/demo')];
const quotedText = /'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g;
const serviceMessages = new Set();
for (const file of serviceMessagePaths.flatMap((target) => fs.existsSync(target) ? [...walkSource(target)] : [])) {
    if (!isTextSource(file) || file.startsWith(localeRoot + path.sep))
        continue;
    for (const match of fs.readFileSync(file, 'utf8').matchAll(quotedText))
        serviceMessages.add((match[1] ?? match[2] ?? match[3]).trim());
}
const unreferenced = [...english.keys()]
    .filter((key) => !referenced.has(key)
    && ![...families].some((head) => key.startsWith(head))
    && !serviceMessages.has((english.get(key) ?? '').trim()))
    .sort();
for (const key of unreferenced)
    failures.push(`unreferenced message key: ${key}`);
if (failures.length) {
    console.error(`i18n validation failed (${failures.length}):`);
    failures.forEach((failure) => console.error(`  ${failure}`));
    process.exit(1);
}
console.log(`i18n check passed: ${english.size} English keys with complete en-US and zh-CN resources, every one referenced`);
function placeholders(value) {
    return [...value.matchAll(/\{[A-Za-z0-9_]+\}/g)].map((match) => match[0]).sort().join('|');
}
function isTechnicalPlaceholder(name, value) {
    return name === 'placeholder' && (/^(?:https?:\/\/|[a-z0-9_.-]+\/?$)/i.test(value) || value === '…' || value === '#rrggbb');
}
function isTextSource(file) {
    return /\.(?:css|html|js|jsx|json|md|mjs|svg|toml|ts|tsx)$/.test(file);
}
function isEmojiDataFile(file) {
    return file.startsWith(path.resolve('src/client/lib') + path.sep) &&
        /^emoji-unicode-data-[a-z]+\.ts$/.test(path.basename(file));
}
function rejectHan(file) {
    const source = blankRuleExampleFixtures(file, blankInputVocabulary(file, fs.readFileSync(file, 'utf8')));
    const checked = (allowedHanFragments.get(file) ?? []).reduce((text, fragment) => text.replace(fragment, ' '.repeat(fragment.length)), source);
    const match = forbiddenCjk.exec(checked);
    if (!match)
        return;
    const before = checked.slice(0, match.index);
    const line = before.split(/\r?\n/).length;
    const column = match.index - Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r'));
    failures.push(`${path.relative(process.cwd(), file)}:${line}:${column} Chinese text is allowed only in src/shared/locales/zh-CN.ts`);
}
/**
 * A lint rule's examples are markdown a note is written *with*, not copy a page renders: the
 * Japanese-spaced heading that shows what `space-between-…` does is the input and the expected
 * output of the rule, and translating it would test a document no reader has. Only the `before`,
 * `after`, and `description` template literals of an `ExampleBuilder` are exempt, so a rule file
 * still cannot smuggle unlocalized interface text past the gate.
 */
function ruleExampleSpans(sourceFile) {
    if (!isLinterRuleFile(sourceFile.fileName))
        return null;
    const cached = ruleExampleCache.get(sourceFile);
    if (cached)
        return cached;
    // inside the ported test corpus the same fixtures arrive as plain object literals, so the two
    // property names that hold a document are recognized wherever they appear
    const spans = [];
    const walk = (node) => {
        if (ts.isObjectLiteralExpression(node) &&
            node.parent &&
            ts.isNewExpression(node.parent) &&
            node.parent.expression.getText() === 'ExampleBuilder') {
            for (const property of node.properties) {
                if (!ts.isPropertyAssignment(property) || !['after', 'before', 'description'].includes(property.name.getText()))
                    continue;
                if (ts.isTemplateExpression(property.initializer) ||
                    ts.isNoSubstitutionTemplateLiteral(property.initializer) ||
                    ts.isTaggedTemplateExpression(property.initializer))
                    spans.push([property.initializer.getStart(sourceFile), property.initializer.getEnd()]);
            }
        }
        ts.forEachChild(node, walk);
    };
    walk(sourceFile);
    ruleExampleCache.set(sourceFile, spans);
    return spans;
}
function blankRuleExampleFixtures(file, source) {
    const spans = ruleExampleSpans(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
    if (!spans || !spans.length)
        return source;
    let text = source;
    for (const [from, to] of spans.toSorted((a, b) => b[0] - a[0]))
        text = text.slice(0, from) + text.slice(from, to).replace(/[^\n]/g, ' ') + text.slice(to);
    return text;
}
function isLinterRuleFile(fileName) {
    const dir = path.resolve(fileName).replace(/[\\/][^\\/]*$/, '');

    return [path.join(process.cwd(), 'src', 'client', 'lib', 'linter', 'rules'),
        path.join(process.cwd(), 'src', 'client', 'lib', 'linter', '__tests__')]
        .some((root) => dir === root || dir.startsWith(root + path.sep));
}
function insideRuleExample(node) {
    const spans = ruleExampleSpans(node.getSourceFile());
    if (!spans)
        return false;
    return spans.some(([from, to]) => node.pos >= from && node.end <= to);
}
function blankInputVocabulary(file, source) {
    if (![...inputVocabularyConstants].some((name) => source.includes('const ' + name)))
        return source;
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const spans = [];
    const walk = (node) => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && inputVocabularyConstants.has(node.name.text) && node.initializer)
            spans.push([node.initializer.getStart(sourceFile), node.initializer.getEnd()]);
        ts.forEachChild(node, walk);
    };
    walk(sourceFile);
    let text = source;
    for (const [from, to] of spans.sort((a, b) => b[0] - a[0]))
        text = text.slice(0, from) + text.slice(from, to).replace(/[^\n]/g, ' ') + text.slice(to);
    return text;
}
function insideInputVocabulary(node) {
    let current = node.parent;
    while (current && !ts.isSourceFile(current)) {
        if (ts.isVariableDeclaration(current) &&
            ts.isIdentifier(current.name) &&
            inputVocabularyConstants.has(current.name.text))
            return true;
        current = current.parent;
    }
    return false;
}
function insideTranslationCall(node) {
    let current = node;
    while (current.parent && !ts.isStatement(current.parent) && !ts.isJsxElement(current.parent)) {
        const parent = current.parent;
        if (ts.isCallExpression(parent) &&
            ts.isIdentifier(parent.expression) &&
            parent.expression.text === 't' &&
            parent.arguments[0] &&
            contains(parent.arguments[0], node))
            return true;
        current = parent;
    }
    return false;
}
function contains(parent, child) {
    return child.pos >= parent.pos && child.end <= parent.end;
}
function insideFunction(node) {
    let current = node.parent;
    while (current) {
        if (ts.isFunctionLike(current))
            return true;
        if (ts.isSourceFile(current))
            return false;
        current = current.parent;
    }
    return false;
}
function readMessages(file, variableName) {
    const messages = new Map();
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    visit(source);
    return messages;
    function visit(node) {
        if (ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.name.text === variableName &&
            node.initializer) {
            const initializer = unwrap(node.initializer);
            if (!ts.isObjectLiteralExpression(initializer))
                return;
            for (const property of initializer.properties) {
                if (ts.isPropertyAssignment(property) &&
                    (ts.isStringLiteral(property.name) || ts.isIdentifier(property.name)) &&
                    ts.isStringLiteralLike(property.initializer))
                    messages.set(property.name.text, property.initializer.text);
            }
        }
        ts.forEachChild(node, visit);
    }
}
function unwrap(node) {
    while (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node))
        node = node.expression;
    return node;
}
