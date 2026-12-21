import { describe, expect, it } from 'vitest';
import { EditorState, Text } from '@codemirror/state';
import {
    renderMarkdownSectionsIncremental,
    splitMarkdownSections,
    type SectionCacheEntry,
} from './live-preview-sections';

function docOf(source: string): Text {
    return EditorState.create({ doc: source }).doc;
}

function buildLargeDocument(): string {
    const sentence = '这是一段用于大文档渲染基准的中文内容，包含加粗 **重点**、行内代码 `value` 与普通文字。';
    const paragraph = sentence.repeat(32);
    const parts: string[] = [];
    for (let index = 0; parts.join('').length < 500_000; index++) {
        const marked = index === 20 ? `【可编辑段落】${paragraph}` : paragraph;
        parts.push(`# 章节 ${index}\n\n${marked}\n\n${paragraph}\n\n${paragraph}\n\n${paragraph}\n\n---\n\n`);
    }
    return parts.join('');
}

describe('live preview incremental sections', () => {
    it('splits ranges contiguously on headings without cutting protected blocks', () => {
        const source = [
            '---',
            'title: Demo',
            '---',
            '# One',
            '',
            'open a container',
            '',
            '::: tabs',
            '# inside container',
            ':::',
            '',
            '```md',
            '# inside fence',
            '```',
            '',
            '%%',
            '# inside comment',
            '%%',
            '',
            '## Two',
            '',
            'tail',
        ].join('\n');
        const doc = docOf(source);
        const ranges = splitMarkdownSections(doc);
        expect(ranges[0]!.fromLine).toBe(0);
        expect(ranges[ranges.length - 1]!.toLine).toBe(doc.lines);
        for (let index = 1; index < ranges.length; index++) {
            expect(ranges[index]!.fromLine).toBe(ranges[index - 1]!.toLine);
            expect(ranges[index]!.toLine).toBeGreaterThan(ranges[index]!.fromLine);
        }
        const lines = source.split('\n');
        const starts = ranges.map((range) => lines[range.fromLine]);
        expect(starts).toContain('# One');
        expect(starts).toContain('## Two');
        expect(starts).not.toContain('# inside container');
        expect(starts).not.toContain('# inside fence');
        expect(starts).not.toContain('# inside comment');
    });

    it('reuses untouched sections, reparses one section and keeps line metadata aligned', () => {
        const cache = new Map<string, SectionCacheEntry>();
        const source = [
            '# First',
            'intro',
            '',
            '# Second',
            '- [ ] task',
            '',
            'tail',
        ].join('\n');
        const firstDoc = docOf(source);
        const first = renderMarkdownSectionsIncremental(firstDoc, undefined, cache);
        expect(first).not.toBeNull();
        expect(first!.parsedSections).toBe(2);
        expect(first!.reusedSections).toBe(0);
        expect(first!.blocks.some((block) => block.html.includes('data-task-line="4"'))).toBe(true);

        const introEnd = source.indexOf('intro') + 'intro'.length;
        const edited = EditorState.create({ doc: source }).update({
            changes: { from: introEnd, insert: '\nmore' },
        }).state.doc;
        expect(edited.lines).toBe(firstDoc.lines + 1);
        const second = renderMarkdownSectionsIncremental(edited, undefined, cache);
        expect(second).not.toBeNull();
        expect(second!.sectionCount).toBe(2);
        expect(second!.parsedSections).toBe(1);
        expect(second!.reusedSections).toBe(1);
        const expectedHeading = edited.toString().split('\n').indexOf('# Second');
        expect(second!.headings.find((heading) => heading.text === 'Second')?.line).toBe(expectedHeading);
        expect(second!.blocks.some((block) => block.html.includes('data-task-line="5"'))).toBe(true);
        expect(second!.blocks.some((block) => block.html.includes('data-task-line="4"'))).toBe(false);
        expect(second!.blocks.every((block) => block.fences !== undefined)).toBe(true);
    });

    it('returns null for documents that depend on document-wide markdown state', () => {
        const cases = [
            '# A\n\n[ref][x]\n\n# B\n\n[x]: https://example.com',
            '# A\n\nfootnote[^1]\n\n# B\n\n[^1]: note',
            '# A\n\n@fig:chart\n\n# B\n\ntext',
        ];
        for (const source of cases) {
            expect(renderMarkdownSectionsIncremental(docOf(source), undefined, new Map())).toBeNull();
        }
    });

    it('keeps a 500k-character edit within the incremental budget', () => {
        const source = buildLargeDocument();
        expect(source.length).toBeGreaterThanOrEqual(500_000);
        const cache = new Map<string, SectionCacheEntry>();
        const doc = docOf(source);
        const initialStarted = performance.now();
        const initial = renderMarkdownSectionsIncremental(doc, undefined, cache);
        const initialMs = performance.now() - initialStarted;
        expect(initial).not.toBeNull();
        expect(initial!.sectionCount).toBeGreaterThan(50);
        expect(initial!.parsedSections).toBe(initial!.sectionCount);
        expect(initialMs).toBeLessThan(15_000);

        const sectionPos = source.indexOf('# 章节 20');
        const editPos = source.indexOf('【可编辑段落】', sectionPos) + 2;
        const edited = EditorState.create({ doc: source }).update({
            changes: { from: editPos, insert: '（已编辑）' },
        }).state.doc;
        const started = performance.now();
        const next = renderMarkdownSectionsIncremental(edited, undefined, cache);
        const elapsed = performance.now() - started;
        expect(next).not.toBeNull();
        expect(next!.sectionCount).toBe(initial!.sectionCount);
        expect(next!.parsedSections).toBe(1);
        expect(next!.reusedSections).toBe(next!.sectionCount - 1);
        expect(elapsed).toBeLessThan(600);
        expect(next!.blocks.length).toBeGreaterThan(initial!.blocks.length - 5);
        const lines = edited.toString().split('\n');
        for (const heading of next!.headings) {
            expect(lines[heading.line]).toMatch(/^# /);
        }
        const lastLine = lines.length - 1;
        expect(next!.blocks.every((block) => block.startLine >= 0 && block.endLine <= lastLine + 1)).toBe(true);
    }, 30_000);
});