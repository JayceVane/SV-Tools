'use strict';
// CLI 索引与各专题保存不同领域的参数和诊断；核对链接、锚点、命令面与错误码。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SKILLS = path.join(ROOT, 'skills');
const INDEX = path.join(SKILLS, 'svtools-agent', 'references', 'cli.md');
// 错误码来自 JS 与 Rust；设计、波形与私有工具链同样产出码，必须一并核对。
const SOURCES = ['src/agent', 'src/toolchains', 'src/vivado', 'src/design', 'src/waveform', 'src/circuit', 'src/native/src'];
const EXTENSIONS = ['.js', '.rs'];

async function walkFiles(directory, filter, found = []) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) await walkFiles(full, filter, found);
        else if (filter(entry.name)) found.push(full);
    }
    return found;
}

async function markdownFiles(directory) {
    return walkFiles(directory, name => name.endsWith('.md'));
}

async function readSources() {
    const chunks = [];
    for (const dir of SOURCES) {
        for (const file of await walkFiles(path.join(ROOT, dir), name => EXTENSIONS.some(extension => name.endsWith(extension)))) {
            chunks.push(await fs.readFile(file, 'utf8'));
        }
    }
    return chunks.join('\n');
}

function relativeLinks(file, doc) {
    return [...doc.matchAll(/\]\(([^\s)]+)\)/gu)].map(([, link]) => link.split('#')[0])
        .filter(link => link && !/^[\w+.-]+:/u.test(link)).map(link => path.resolve(path.dirname(file), link));
}

/** 与 GitHub 标题锚点同口径：去标点、空白转连字符、转小写。 */
function slug(heading) {
    return heading.trim().toLowerCase()
        .replace(/[：:，,。.、；;（）()【】\[\]"'“”‘’!?！？`~]/gu, '')
        .replace(/\s+/gu, '-');
}

async function anchorsOf(file) {
    const text = await fs.readFile(file, 'utf8');
    return new Set([...text.matchAll(/^#{1,6}\s+(.+)$/gmu)].map(match => slug(match[1])));
}


test('技能文档的链接与锚点全部可达', async () => {
    const files = await markdownFiles(SKILLS);
    assert(files.length >= 15, '技能文档数量异常');
    for (const file of files) {
        const doc = await fs.readFile(file, 'utf8');
        for (const match of doc.matchAll(/\]\(([^\s)]+)\)/gu)) {
            const link = match[1];
            if (/^[\w+.-]+:/u.test(link) || link.startsWith('#')) continue;
            const [relative, fragment] = link.split('#');
            const target = path.resolve(path.dirname(file), decodeURIComponent(relative));
            const stat = await fs.stat(target).catch(() => null);
            assert(stat && stat.isFile(), `${path.relative(ROOT, file)} 链接目标不存在：${link}`);
            if (!fragment) continue;
            assert((await anchorsOf(target)).has(decodeURIComponent(fragment).toLowerCase()),
                `${path.relative(ROOT, file)} 锚点不存在：${link}`);
        }
    }
});

test('每个 SKILL.md 的 name 与目录一致，description 非空且唯一', async () => {
    const skills = (await fs.readdir(SKILLS, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
    const descriptions = new Set();
    for (const directory of skills) {
        const file = path.join(SKILLS, directory, 'SKILL.md');
        const text = await fs.readFile(file, 'utf8').catch(() => null);
        assert(text, `缺少技能入口：${directory}/SKILL.md`);
        const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)?.[1] ?? '';
        assert.equal(/^name:\s*(.+)$/mu.exec(frontmatter)?.[1].trim(), directory, `${directory} 的 name 与目录不一致`);
        const description = /^description:\s*(.+)$/mu.exec(frontmatter)?.[1].trim() ?? '';
        assert(description.length >= 20 && description.length <= 400, `${directory} 的 description 长度不合适`);
        assert(!descriptions.has(description), `技能 description 重复：${directory}`);
        descriptions.add(description);
    }
});

test('入口技能的 description 与路由覆盖仿真、代码生成和设计报告', async () => {
    const agent = await fs.readFile(path.join(SKILLS, 'svtools-agent', 'SKILL.md'), 'utf8');
    for (const keyword of ['仿真', '测试台', '模块例化', '电路']) assert(agent.includes(keyword), '入口技能缺少领域关键词：' + keyword);
    for (const command of ['simulate', 'elaborate', 'rtl', 'circuit']) assert(agent.includes(command), '入口技能缺少命令：' + command);
    const waveform = await fs.readFile(path.join(SKILLS, 'svtools-waveform', 'SKILL.md'), 'utf8');
    assert(waveform.includes('仿真失败定位'), '波形技能 description 未覆盖仿真失败定位');
    const design = await fs.readFile(path.join(SKILLS, 'svtools-design', 'SKILL.md'), 'utf8');
    assert(design.includes('架构图'), '设计技能 description 未覆盖架构图');
});

test('CLI 命令索引和专题引用均指向随 Agent 分发的文件', async () => {
    const referenceFiles = relativeLinks(INDEX, await fs.readFile(INDEX, 'utf8'));
    assert(referenceFiles.length > 0, 'CLI 索引缺少专题链接');
    for (const file of referenceFiles) assert(path.relative(SKILLS, file) && !path.relative(SKILLS, file).startsWith('..'), '索引链接超出技能目录：' + file);
});

test('Agent 快速入门版本与发行一致，包内学习入口不依赖旧版在线文档',async()=>{
    const manifest=require('../package.json'),file=path.join(ROOT,'docs/AGENT_QUICKSTART.md'),doc=await fs.readFile(file,'utf8');
    assert.equal(doc.split(/\r?\n/u)[0],'# SV Tools Agent '+manifest.version);
    const links=relativeLinks(file,doc);assert(links.length>=4);
    for(const link of links){assert(link.startsWith(SKILLS+path.sep));assert((await fs.stat(link)).isFile());}
    assert(!/blob\/v4\.2\./u.test(doc));
});

test('doctor.capabilities 覆盖 --help 暴露的命令族', async () => {
    const help = execFileSync(process.execPath, [path.join(ROOT, 'src', 'cli', 'main.js'), '--help'], { cwd: ROOT, encoding: 'utf8' });
    const families = new Set([...help.matchAll(/^ {2}([a-z][a-z-]*)(?:[ .]|$)/gmu)].map(match => match[1]));
    for (const family of ['doctor', 'project', 'format', 'lint', 'simulate', 'elaborate', 'vivado', 'task', 'design', 'struct', 'note', 'wave', 'rtl', 'circuit']) {
        assert(families.has(family), '--help 缺少命令族：' + family);
    }
    const doctor = JSON.parse(execFileSync(process.execPath,
        [path.join(ROOT, 'src', 'cli', 'main.js'), 'doctor', '--workspace', ROOT], { cwd: ROOT, encoding: 'utf8' }));
    const capabilities = doctor.data.capabilities;
    for (const family of families) {
        assert(capabilities.some(item => item === family || item.startsWith(family + '.')),
            `doctor.capabilities 未声明命令族：${family}`);
    }
});

test('CLI 参考的错误码判定表与源码一致', async () => {
    const referenceFiles = relativeLinks(INDEX, await fs.readFile(INDEX, 'utf8'));
    const sections = (await Promise.all(referenceFiles.map(file => fs.readFile(file, 'utf8'))))
        .map(doc => doc.split('## 错误码与判定')[1]?.split('\n## ')[0]).filter(Boolean);
    const codes = [...new Set([...sections.join('\n').matchAll(/`([A-Z][A-Z0-9_]{2,})`/g)].map(match => match[1]))];
    assert(codes.length >= 10, '错误码表缺失或解析失败：' + codes.length);
    const source = await readSources();
    // Rust 侧用双引号、JS 侧用单引号写字符串字面量，两种都要认。
    const missing = codes.filter(code => !source.includes("'" + code + "'") && !source.includes('"' + code + '"'));
    assert.deepEqual(missing, [], '文档列出但源码不存在的错误码：' + missing.join(', '));
});
