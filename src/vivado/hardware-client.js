/* global acquireVsCodeApi */
'use strict';
(() => {
    const vscode = acquireVsCodeApi(), $ = id => document.getElementById(id);
    let info = {}, devices = [], ilas = [];
    const selected = () => ilas[Number($('ila').value)];
    function choices(id, entries) {
        const nodes = entries.map(([value, label, disabled]) => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            option.disabled = !!disabled;
            return option;
        });
        $(id).replaceChildren(...nodes);
        $(id).value = nodes.find(n => !n.disabled)?.value ?? '';
    }
    function update() {
        const valid = !!devices[$('device').value]?.compatible;
        $('program').disabled = !valid || !info.file;
        $('probes').disabled = !valid || !info.ltx;
        $('clear').hidden = !info.ltx;
        $('debug').hidden = !selected();
        $('empty').hidden = !!selected();
        $('compare').disabled = !$('probe').value;
        $('capture').disabled = !valid || !selected();
        const probe = selected()?.probes.find(p => p.name === $('probe').value);
        $('hint').textContent = probe ? '输入 ' + probe.width + ' 位比较值。0 / 1 为电平，R / F 为上升沿 / 下降沿，X 忽略该位。'
            : '立即触发。位置按采样点编号，从 0 开始。';
    }
    function changeIla() {
        const core = selected();
        if (core) {
            choices('probe', [['','立即触发'], ...core.probes.map(p => [p.name,p.name + '  ·  ' + p.width + ' bit'])]);
            $('position').max = String(core.depth - 1);
            $('position').value = '0';
            $('count').textContent = core.probes.length + ' 个探针 · ' + core.depth + ' 点';
        }
        update();
    }
    function reset() {
        ilas = [];
        choices('ila', []);
        $('artifacts').hidden = true;
        update();
    }
    function send(action) {
        if ($('controls').disabled) return;
        const message = {action, device:$('device').value};
        if (action === 'capture') {
            if (!['position','wait'].every(id => $(id).reportValidity())) return;
            message.ila = selected().name;
            if ($('probe').value) message.trigger = $('probe').value + '=' + $('compare').value.trim();
            message.position = Number($('position').value);
            message.wait = Number($('wait').value);
        }
        const progress = {scan:'正在枚举本机 JTAG 设备…',program:'正在核对位流与目标，下载期间请保持供电…',
            probes:'正在读取板上 ILA…',capture:'正在等待触发并读取采样…'};
        if (progress[action]) {
            $('status').textContent = progress[action];
            $('status').className = 'busy';
        }
        $('controls').disabled = $('scan').disabled = $('log').disabled = true;
        vscode.postMessage(message);
    }
    window.addEventListener('message', ({ data:m }) => {
        if (m.info) {
            info = m.info;
            $('project').textContent = info.project.split(/[\\/]/).pop() + '  ·  ' + (info.part || '器件未知') + '  ·  Vivado ' + (info.version || '版本未知');
            $('project').title = info.project;
            for (const field of ['file','ltx']) {
                $(field).textContent = info[field] || '未选择';
                $(field).title = info[field] || '';
            }
        }
        if (m.reset) { reset(); $('log').hidden = true; }
        if (m.clearCapture) $('artifacts').hidden = true;
        if (m.devices) {
            devices = m.devices;
            const options = devices.map((d,i) => [String(i),d.device + '  ·  ' + d.target + '  ·  ID ' + d.idcode +
                (d.compatible ? '' : '  ·  型号不符'), !d.compatible]);
            if (devices.filter(d => d.compatible).length !== 1) options.unshift(['',devices.length ? '请选择目标' : '请先扫描 JTAG']);
            choices('device', options);
        }
        if (m.ilas) {
            ilas = m.ilas.filter(i => i.probes.length);
            choices('ila', ilas.map((i,index) => [String(index),i.name]));
            changeIla();
        }
        if (m.samples) {
            $('artifacts').hidden = false;
            $('facts').textContent = selected().name + ' · ' + m.samples + ' 个采样点 · 触发点 ' + m.position +
                '。VCD 刻度为采样序号，1 tick 对应 1 个采样周期。';
        }
        if (m.log !== undefined) $('log').hidden = !m.log;
        if (m.status) {
            $('status').textContent = m.status;
            $('status').className = m.warn ? 'warning' : '';
        }
        if (m.idle) $('controls').disabled = $('scan').disabled = $('log').disabled = false;
        update();
    });
    for (const id of ['scan','pickBit','pickLtx','clear','program','probes','capture','wave','csv','record','log'])
        $(id).addEventListener('click', () => send(id));
    $('device').addEventListener('change', () => {
        reset();
        $('log').hidden = true;
        $('status').textContent = '目标已更改，请核对文件与器件。';
    });
    $('ila').addEventListener('change', changeIla);
    $('probe').addEventListener('change', update);
    choices('device', [['','请先扫描 JTAG']]);
    $('status').textContent = '请扫描本机 JTAG，选择与工程匹配的板卡。';
    send('ready');
})();
