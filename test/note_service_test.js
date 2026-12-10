'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { run } = require('../src/cli/main');

async function workspace(t) {
    const base = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(base, 'svtools-note-struct-'));
    t.after(async () => {
        if (path.dirname(await fs.realpath(root)) === base) await fs.rm(root, { recursive: true, force: true });
    });
    const write = async (name, text) => fs.writeFile(path.join(root, name), text);
    const cli = (...args) => run([...args, '--workspace', root]);
    async function ok(...args) {
        const { output, exitCode } = await cli(...args);
        assert.equal(exitCode, 0, JSON.stringify(output));
        return output.data;
    }
    return { root, write, cli, ok };
}

test('Note CLI 用 etag 防止写覆盖，具名块改名和搬移后仍能重定位，重复锚点阻止定版', async t => {
    const { root, write, cli, ok } = await workspace(t);
    const hdl = 'module top; initial begin : reset_path a = 1; end endmodule\n';
    await write('top.sv', hdl);
    const initial = await ok('note', 'add', '--note', 'nt_reset', '--topic', 'FIFO', '--title', '复位规则', '--file', 'top.sv',
        '--symbol', '--offset', String(hdl.indexOf('reset_path')));
    const changed = await ok('note', 'update', '--note', initial.id, '--expect', initial.etag, '--topic', 'FIFO 复位');
    assert.notEqual(changed.etag, initial.etag);
    const conflict = await cli('note', 'update', '--note', initial.id, '--expect', initial.etag, '--topic', '错误覆盖');
    assert.equal(conflict.output.diagnostics[0].code, 'NOTE_CONFLICT');
    await fs.rename(path.join(root, 'top.sv'), path.join(root, 'moved.sv'));
    const moved = '\nmodule top;\ninitial begin : renamed_path\n a = 1;\nend\nendmodule\n';
    await write('moved.sv', moved);
    const located = await ok('note', 'get', '--note', initial.id);
    assert.equal(located.location.path, 'moved.sv');
    assert.equal(located.location.name, 'renamed_path');
    assert.equal(located.location.line, 3);
    await write('duplicate.sv', moved);
    const check = await cli('note', 'check', '--note', initial.id);
    assert.equal(check.exitCode, 1);
    assert.equal(check.output.data.notes[0].status, 'ambiguous');
    const refused = await cli('note', 'export', '--note', initial.id, '--out', 'rejected', '--final');
    assert.equal(refused.output.diagnostics[0].code, 'EVIDENCE_STALE');
});

test('Note CLI 接受并校验 --end 选区终点', async t => {
    const { write, cli, ok } = await workspace(t);
    const hdl = 'module top; logic ready; logic valid; endmodule\n';
    await write('top.sv', hdl);
    const start = hdl.indexOf('logic ready');
    const end = hdl.indexOf('logic valid') + 'logic valid'.length;
    const note = await ok('note', 'add', '--note', 'nt_range', '--file', 'top.sv', '--offset', String(start), '--end', String(end));
    assert.ok(note.anchor.body.includes('ready'));
    assert.ok(note.anchor.body.includes('valid'));
    const narrowed = await ok('note', 'reanchor', '--note', note.id, '--expect', note.etag,
        '--file', 'top.sv', '--offset', String(start), '--end', String(start + 'logic ready'.length));
    assert.ok(narrowed.anchor.body.includes('ready'));
    assert.equal(narrowed.anchor.body.includes('valid'), false);
    const invalid = await cli('note', 'reanchor', '--note', note.id, '--expect', narrowed.etag,
        '--file', 'top.sv', '--offset', String(start), '--end', '-1');
    assert.equal(invalid.output.diagnostics[0].code, 'INVALID_ARGUMENT');
});

test('源码布局生成可读 ID，子目录正文、侧车、历史和定版导出保持同一身份', async t => {
    const { root, write, ok } = await workspace(t);
    const file = 'src/interface/axis_if.sv';
    const hdl = 'interface axis_if; logic valid; initial begin : drive valid = 0; end endinterface\n';
    await fs.mkdir(path.join(root, 'src/interface'), { recursive: true });
    await write(file, hdl);
    const created = await ok('note', 'add', '--file', file, '--symbol', '--offset', String(hdl.indexOf('drive')),
        '--note-layout', 'source', '--title', '接口使用', '--topic', '接口');
    assert.match(created.id, /^nt_axis_if_[a-f0-9]{12}$/);
    assert.equal(created.path, 'docs/design-notes/src/interface/' + created.id + '.svnote.md');
    const sidecar = created.path.replace(/\.md$/, '.anchor.json');
    assert.equal(JSON.parse(await fs.readFile(path.join(root, sidecar), 'utf8')).path, file);
    await write('usage.md', '# 接口使用\n\n先复位，再通过已声明的驱动沿提交事务。\n');
    const updated = await ok('note', 'update', '--note', created.id, '--expect', created.etag, '--body', 'usage.md');
    assert.equal(updated.path, created.path);
    const searched = await ok('note', 'search', '--query', 'axis_if 接口');
    assert.deepEqual(searched.notes.map(item => item.id), [created.id]);
    assert.equal((await ok('note', 'check', '--note', created.id)).notes[0].status, 'resolved');
    const exported = await ok('note', 'export', '--note', created.id, '--final', '--out', 'accepted');
    assert.equal(exported.notes[0].path, created.path);
    const history = require('../src/design/note-history-store');
    assert.equal((await history.readRevision(root, created.id, exported.notes[0].revision)).path, created.path);
    await require('../src/design/note-export').inspectExport(root, exported);
    const next = await ok('note', 'add', '--file', file, '--offset', '0', '--end', '9', '--note-layout', 'source');
    assert.notEqual(next.id, created.id, '同一文件的多篇笔记必须有不同 ID');
    assert.equal(path.posix.dirname(next.path), path.posix.dirname(created.path));
    assert.equal((await ok('note', 'search', '--query', 'docs/design-notes/src/interface')).notes.length, 2);
});

test('旧平铺笔记兼容，移动子目录不重写 ID，重复 ID 和路径越界明确拒绝', async t => {
    const { root, write, cli, ok } = await workspace(t);
    const history = require('../src/design/note-history-store');
    const hdl = 'module top; initial begin : work #1; end endmodule\n';
    await fs.mkdir(path.join(root, 'rtl'), { recursive: true });
    await write('rtl/top.sv', hdl);
    const old = await ok('note', 'add', '--note', 'nt_old', '--title', '旧笔记');
    assert.equal(old.path, 'docs/design-notes/nt_old.svnote.md');
    const note = await ok('note', 'add', '--file', 'rtl/top.sv', '--offset', String(hdl.indexOf('work')),
        '--symbol', '--note-layout', 'source', '--topic', '功能');
    const exported = await ok('note', 'export', '--note', note.id, '--final', '--out', 'before-move');
    const destination = path.join(root, 'docs/design-notes/organized');
    await fs.mkdir(destination);
    for (const suffix of ['.md', '.anchor.json', '.meta.json']) {
        await fs.rename(path.join(root, note.path.replace(/\.md$/, suffix)), path.join(destination, note.id + '.svnote' + suffix));
    }
    const found = await ok('note', 'get', '--note', note.id);
    assert.equal(found.id, note.id);
    assert.equal(found.path, 'docs/design-notes/organized/' + note.id + '.svnote.md');
    assert.equal(found.location.status, 'resolved');
    assert.equal(found.topic, '功能');
    assert.equal((await ok('note', 'get', '--note', old.id)).path, old.path);
    await assert.rejects(require('../src/design/note-export').inspectExport(root, exported), { code: 'EVIDENCE_STALE' });
    const revision = await history.record(root, note.id, found.content, 'save');
    assert.equal((await history.readRevision(root, note.id, revision)).path, found.path);
    await fs.copyFile(path.join(root, found.path), path.join(root, history.notePath(note.id)));
    const duplicate = await cli('note', 'get', '--note', note.id);
    assert.notEqual(duplicate.exitCode, 0);
    assert.match(duplicate.output.diagnostics[0].message, /ID 重复/);
    const outside = await cli('note', 'add', '--file', '../outside.sv', '--offset', '0', '--note-layout', 'source');
    assert.notEqual(outside.exitCode, 0);
});

test('子目录侧车笔记可绑定评审运行并定版，清单保留真实侧车路径', async t => {
    const { root, write, ok } = await workspace(t);
    const { createHash } = require('node:crypto');
    const { preparePin, savePin } = require('../src/design/review-pin');
    const { loadReview, verifiedNote } = require('../src/design/review-model');
    const source = 'src/interface/axis_if.sv';
    const hdl = 'interface axis_if; logic valid; initial begin : drive valid=0; end endinterface\n';
    await fs.mkdir(path.join(root, 'src/interface'), { recursive: true });
    await write(source, hdl);
    const note = await ok('note', 'add', '--file', source, '--offset', String(hdl.indexOf('drive')),
        '--symbol', '--note-layout', 'source', '--title', '模型用法');
    async function artifact(file, text) {
        await write(file, text);
        return { path: file, sha256: createHash('sha256').update(text).digest('hex') };
    }
    const rtl = await artifact(source, hdl);
    const tb = await artifact('tb.sv', 'module tb; initial check_bit(); endmodule\n');
    const log = await artifact('run.log', 'fixture evidence awaiting review\n');
    await artifact('run.json', JSON.stringify({ schemaVersion: 1, runId: 'fixture-run', entry: tb.path,
        inputs: [rtl, tb], artifacts: [log] }));
    const prepared = await preparePin(root, note.id, 'run.json');
    const sidecar = note.path.replace(/\.md$/, '.anchor.json');
    assert.equal(prepared.anchors[0].binding.path, sidecar);
    await savePin(root, note.id, prepared, { anchor: prepared.anchors[0], testbench: tb.path, line: 1, artifacts: prepared.run.artifacts });
    const review = await loadReview(root);
    assert.equal((await verifiedNote(root, review.notes.values().next().value)).content, '# 模型用法\n');
    const exported = await ok('note', 'export', '--note', note.id, '--final', '--out', 'reviewed');
    assert.equal(exported.notes[0].path, note.path);
    assert.equal(exported.notes[0].verification.status, 'pending_review');
    assert(exported.evidence.some(item => item.path === sidecar));
    await require('../src/design/note-export').inspectExport(root, exported);
});

test('源码布局拒绝沿笔记目录链接写入其它位置', async t => {
    const { root, write, cli } = await workspace(t);
    await fs.mkdir(path.join(root, 'src/interface'), { recursive: true });
    await fs.mkdir(path.join(root, 'docs/design-notes/src'), { recursive: true });
    await fs.mkdir(path.join(root, 'wrong-place'));
    await fs.symlink(path.join(root, 'wrong-place'), path.join(root, 'docs/design-notes/src/interface'),
        process.platform === 'win32' ? 'junction' : 'dir');
    await write('src/interface/axis_if.sv', 'interface axis_if; endinterface\n');
    const result = await cli('note', 'add', '--file', 'src/interface/axis_if.sv', '--offset', '0', '--end', '9', '--note-layout', 'source');
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.diagnostics[0].code, 'UNSAFE_PATH');
    assert.deepEqual(await fs.readdir(path.join(root, 'wrong-place')), []);
});
