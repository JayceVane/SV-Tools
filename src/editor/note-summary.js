'use strict';

const MAX_SUMMARY = 260;

function stripNumbering(heading) {
    return heading.replace(/^\d+(?:\.\d+)*[.、)]?\s*/u, '').trim();
}

/**
 * 从设计笔记 Markdown 中提取标题和简短摘要。
 * 优先取“摘要/概述/模块定位”等章节的首段，否则取首段；跳过表格、代码块和结构标记。
 */
function noteSummary(markdown, fallbackTitle = '') {
    const source = String(markdown ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
    const lines = source.split('\n');
    let title = '';
    let titleIndex = -1;
    let titleFence = '';
    for (let index = 0; index < lines.length; index++) {
        const trimmed = lines[index].trim();
        const fence = /^(`{3,}|~{3,})/u.exec(trimmed);
        if (fence) {
            if (!titleFence) titleFence = fence[1][0];
            else if (titleFence === fence[1][0]) titleFence = '';
            continue;
        }
        if (titleFence) continue;
        const match = /^[ \t]{0,3}#[ \t]+(.+?)[ \t]*#*[ \t]*$/u.exec(lines[index]);
        if (match) { title = match[1].trim(); titleIndex = index; break; }
    }
    if (!title) title = String(fallbackTitle ?? '').trim();

    const blocks = [];
    let section = '';
    let fence = '';
    let current = null;
    const flush = () => {
        if (current && current.lines.length) blocks.push({ section: current.section, lines: current.lines });
        current = null;
    };
    for (let index = 0; index < lines.length; index++) {
        const raw = lines[index];
        const trimmed = raw.trim();
        const fenceMatch = /^(`{3,}|~{3,})/u.exec(trimmed);
        if (fenceMatch) {
            flush();
            if (!fence) fence = fenceMatch[1][0];
            else if (fence === fenceMatch[1][0]) fence = '';
            continue;
        }
        if (fence) continue;
        if (index === titleIndex) { flush(); continue; }
        const heading = /^[ \t]{0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/u.exec(raw);
        if (heading) { flush(); section = heading[1].trim(); continue; }
        if (!trimmed) { flush(); continue; }
        if (/^\|/u.test(trimmed) || /^(?:-{3,}|\*{3,}|_{3,})$/u.test(trimmed)
            || /^<[^>]+>$/u.test(trimmed) || /^\[[^\]]+\]:\s/u.test(trimmed)
            || /^!\[[^\]]*\]\([^)]*\)$/u.test(trimmed)) {
            flush();
            continue;
        }
        if (!current) current = { section, lines: [] };
        current.lines.push(trimmed);
    }
    flush();

    const isList = block => /^(?:[-*+]|\d+[.)])\s+/u.test(block.lines[0]) || /^>/u.test(block.lines[0]);
    const textOf = block => block.lines.join(' ').replace(/\s+/gu, ' ').trim();
    const paragraphs = blocks.filter(block => !isList(block));
    const preferred = /^(?:摘要|概述|简介|模块定位|定位|用途|说明|Summary|Overview|Abstract|Description|Purpose)/iu;
    const preferredParagraph = paragraphs.find(block => preferred.test(stripNumbering(block.section)));
    let summary = preferredParagraph ? textOf(preferredParagraph) : (paragraphs[0] ? textOf(paragraphs[0]) : '');
    if (!summary) {
        const fallback = blocks.find(isList);
        if (fallback) {
            summary = fallback.lines.map(line => line.replace(/^(?:[-*+]|\d+[.)]|>)\s+/u, ''))
                .join(' ').replace(/\s+/gu, ' ').trim();
        }
    }
    summary = summary.replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1').trim();
    if (!summary) return { title, summary: undefined };

    const chars = Array.from(summary);
    if (chars.length <= MAX_SUMMARY) return { title, summary };
    const cut = chars.slice(0, MAX_SUMMARY).join('');
    const boundary = Math.max(...['。', '；', '. ', '; ', '！', '？', '!', '?'].map(mark => cut.lastIndexOf(mark)));
    const kept = boundary >= Math.floor(MAX_SUMMARY * 0.6) ? cut.slice(0, boundary + 1) : cut;
    return { title, summary: kept.trimEnd() + '…' };
}

module.exports = { noteSummary, MAX_SUMMARY };
