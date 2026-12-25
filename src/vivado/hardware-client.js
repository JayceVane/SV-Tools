/* global acquireVsCodeApi */
'use strict';
(() => {
    const vscode = acquireVsCodeApi(), $ = id => document.getElementById(id);
    let info = {}, devices = [], ilas = [], vios = [], pulseChoices = [], waveUrl, waveLoaded = false;
    const selected = () => ilas[Number($('ila').value)];
    const selectedVio = () => vios[Number($('vio').value)];
    const selectedOutput = () => selectedVio()?.probes.find(p => p.direction === 'OUT' && p.name === $('vioOutput').value);
    const waveFrame = () => $('waveFrame');
    function clearWave() {
        if (waveUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(waveUrl);
        waveUrl = undefined; waveLoaded = false;
        waveFrame().hidden = true;
        $('waveLoading').hidden = true;
        $('waveStart').hidden = false;
    }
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
    function activeTriggers() {
        const rows = [];
        if ($('probe').value) rows.push({ probe:$('probe').value, compare:$('compare') });
        for (const index of ['2','3','4']) {
            if ($('triggerRow'+index).hidden !== false) continue;
            if ($('probe'+index).value) rows.push({ probe:$('probe'+index).value, compare:$('compare'+index) });
        }
        return rows;
    }
    function clearExtraTriggers() {
        for (const index of ['2','3','4']) {
            $('triggerRow'+index).hidden = true;
            $('probe'+index).value = '';
            $('compare'+index).value = '1';
        }
    }
    function addTrigger() {
        if (!selected()?.probes.length || !$('probe').value) return;
        const index = ['2','3','4'].find(i => $('triggerRow'+i).hidden !== false);
        if (!index) return;
        const used = new Set(activeTriggers().map(trigger => trigger.probe));
        choices('probe'+index, selected().probes.map(p => [p.name, p.name + '  ·  ' + p.width + ' bit', used.has(p.name)]));
        if (!$('probe'+index).value) return;
        $('compare'+index).value = '1';
        $('triggerRow'+index).hidden = false;
        update();
    }
    function removeTrigger(index) {
        $('triggerRow'+index).hidden = true;
        $('probe'+index).value = '';
        $('compare'+index).value = '1';
        update();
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
        const triggers = activeTriggers();
        $('triggerMode').disabled = !$('probe').value;
        $('addTrigger').disabled = !selected() || !$('probe').value || !selected().probes.length ||
            !['2','3','4'].some(index => $('triggerRow'+index).hidden !== false);
        const probe = selected()?.probes.find(p => p.name === $('probe').value);
        $('hint').textContent = probe
            ? triggers.length > 1
                ? '当前 ' + triggers.length + ' 个条件，按 ' + ($('triggerMode').value || 'AND') + ' 组合；比较串长度需等于各位宽，X 表示忽略该位。'
                : '输入 ' + probe.width + ' 位比较值。0 / 1 为电平，R / F 为上升沿 / 下降沿，X 忽略该位。'
            : '立即触发。位置按采样点编号，从 0 开始。';
        $('vioDebug').hidden = !selectedVio();
        $('vioEmpty').hidden = !!selectedVio();
        const vio = selectedVio(), output = selectedOutput();
        $('vioRead').disabled = !valid || !vio;
        $('vioWrite').disabled = !valid || !vio || !output || !$('vioValue').value.trim();
        $('vioPulse').disabled = !valid || !vio || !output || output.width !== 1 || output.value !== '0';
        $('vioDuration').disabled = !vio;
        $('vioHint').textContent = !vio ? '' : !output ? '当前 VIO 没有可写输出。' :
            output.width === 1 ? '单比特输出可写 0 / 1；仅在当前回读为低时可发脉冲。' :
            '写入支持十进制，或 0x 十六进制、0b 二进制与负数。';
        $('vioCount').textContent = vio ? vio.probes.length + ' 个探针 · ' + vio.probes.filter(p => p.direction === 'OUT').length + ' 个输出' : '';
    }
    function refreshPulseChoices() {
        pulseChoices = [];
        for (const core of vios) for (const probe of core.probes)
            if (probe.direction === 'OUT' && probe.width === 1 && probe.value === '0') pulseChoices.push({ vio:core, probe });
        choices('capturePulse', [['','不脉冲'], ...pulseChoices.map((choice, index) => [String(index + 1), choice.vio.name + ' / ' + choice.probe.name])]);
    }
    function changeIla() {
        const core = selected();
        if (core) {
            choices('probe', [['','立即触发'], ...core.probes.map(p => [p.name,p.name + '  ·  ' + p.width + ' bit'])]);
            clearExtraTriggers();
            $('triggerMode').value = 'AND';
            $('position').max = String(core.depth - 1);
            $('position').value = '0';
            $('count').textContent = core.probes.length + ' 个探针 · ' + core.depth + ' 点';
        }
        update();
    }
    function changeVio() {
        const core = selectedVio();
        if (!core) {
            choices('vioOutput', []);
            $('vioProbes').textContent = '';
        } else {
            choices('vioOutput', core.probes.filter(p => p.direction === 'OUT').map(p => [p.name, p.name + '  ·  ' + p.width + ' bit']));
            $('vioProbes').textContent = core.probes.map(p => (p.direction === 'OUT' ? 'OUT' : 'IN ')+ '  ' + p.name + ' [' + p.width + '] = 0x' + (p.value || '0')).join('\n');
        }
        refreshPulseChoices();
        update();
    }
    function reset() {
        ilas = []; vios = []; pulseChoices = [];
        choices('ila', []); choices('vio', []); choices('vioOutput', []); choices('capturePulse', [['','不脉冲']]);
        clearExtraTriggers(); $('triggerMode').value = 'AND';
        $('vioProbes').textContent = '';
        $('artifacts').hidden = true;
        clearWave();
        update();
    }
    function send(action) {
        if ($('controls').disabled) return;
        const message = {action, device:$('device').value};
        if (action === 'capture') {
            const triggers = activeTriggers();
            if (!triggers.every(trigger => trigger.compare.value.trim() && trigger.compare.reportValidity())) return;
            if (!['position','wait'].every(id => $(id).reportValidity())) return;
            message.ila = selected().name;
            if (triggers.length) {
                message.trigger = triggers[0].probe + '=' + triggers[0].compare.value.trim();
                message.triggers = triggers.map(trigger => trigger.probe + '=' + trigger.compare.value.trim());
                message.triggerMode = $('triggerMode').value || 'AND';
            }
            message.position = Number($('position').value);
            message.wait = Number($('wait').value);
            if ($('capturePulse').value) {
                if (!$('vioDuration').reportValidity()) return;
                const choice = pulseChoices[Number($('capturePulse').value) - 1];
                if (choice) Object.assign(message, { vio:choice.vio.name, pulse:choice.probe.name, duration:Number($('vioDuration').value) });
            }
        } else if (action === 'vioRead') {
            if (!selectedVio()) return;
            message.vio = selectedVio().name;
        } else if (action === 'vioWrite') {
            if (!selectedVio() || !selectedOutput()) return;
            if (!$('vioValue').reportValidity()) return;
            message.vio = selectedVio().name;
            message.set = [selectedOutput().name + '=' + $('vioValue').value.trim()];
        } else if (action === 'vioPulse') {
            if (!selectedVio() || !selectedOutput()) return;
            if (!$('vioDuration').reportValidity()) return;
            message.vio = selectedVio().name;
            message.pulse = selectedOutput().name;
            message.duration = Number($('vioDuration').value);
        }
        const progress = {scan:'正在枚举本机 JTAG 设备…',program:'正在核对位流与目标，下载期间请保持供电…',
            probes:'正在读取板上 ILA 与 VIO…',capture:'正在等待触发并读取采样…',
            vioRead:'正在读取 VIO…',vioWrite:'正在写入 VIO 并回读…',vioPulse:'正在发出 VIO 脉冲并恢复输出…'};
        if (progress[action]) {
            $('status').textContent = progress[action];
            $('status').className = 'busy';
        }
        $('controls').disabled = $('scan').disabled = $('log').disabled = true;
        vscode.postMessage(message);
    }
    window.addEventListener('message', event => {
        const m = event.data;
        if (!m) return;
        if (m.svtoolsWave !== undefined) {
            const frame = waveFrame();
            if (!event.source || event.source === frame.contentWindow) vscode.postMessage({ __wave: m.svtoolsWave });
            return;
        }
        if (m.wave !== undefined) {
            const frame = waveFrame();
            if (frame.contentWindow && typeof frame.contentWindow.postMessage === 'function')
                frame.contentWindow.postMessage({ svtoolsWave:m.wave }, '*');
            return;
        }
        if (m.waveHtml !== undefined) {
            const frame = waveFrame();
            if (waveUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(waveUrl);
            waveUrl = undefined; waveLoaded = false;
            if (m.waveHtml) {
                let html = m.waveHtml;
                const pageNonce = ($('cspNonce')?.textContent || '').trim();
                const childNonce = html.match(/script-src 'nonce-([^']+)'/)?.[1];
                if (pageNonce && childNonce && childNonce !== pageNonce) html = html.split(childNonce).join(pageNonce);
                if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function')
                    waveUrl = URL.createObjectURL(new Blob([html], { type:'text/html' }));
                if (waveUrl) frame.src = waveUrl;
                else frame.srcdoc = html;
                frame.hidden = false;
                waveLoaded = true;
                $('waveStart').hidden = true;
                $('waveLoading').hidden = true;
            } else {
                frame.hidden = true;
                $('waveLoading').hidden = true;
                $('waveStart').hidden = false;
            }
        }
        if (m.waveLoading !== undefined) {
            $('waveLoading').hidden = !m.waveLoading;
            if (m.waveLoading) { $('waveStart').hidden = true; waveFrame().hidden = true; waveLoaded = false; }
            else if (!waveLoaded && waveFrame().hidden) $('waveStart').hidden = false;
        }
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
        if (m.vios) {
            vios = m.vios.filter(v => v.probes.length);
            choices('vio', vios.map((v,index) => [String(index),v.name + '  ·  ' + v.probes.length + ' 个探针']));
            changeVio();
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
    for (const id of ['scan','pickBit','pickLtx','clear','program','probes','capture','vioRead','vioWrite','vioPulse','wave','csv','record','log'])
        $(id).addEventListener('click', () => send(id));
    $('toggleSidebar').addEventListener('click', () => {
        const collapsed = document.querySelector('.app').classList.toggle('sidebar-collapsed');
        $('toggleSidebar').textContent = collapsed ? '展开面板' : '折叠面板';
    });
    $('device').addEventListener('change', () => {
        reset();
        $('log').hidden = true;
        $('status').textContent = '目标已更改，请核对文件与器件。';
    });
    $('ila').addEventListener('change', changeIla);
    $('vio').addEventListener('change', changeVio);
    $('vioOutput').addEventListener('change', update);
    $('vioValue').addEventListener('input', update);
    $('probe').addEventListener('change', () => { if (!$('probe').value) clearExtraTriggers(); update(); });
    for (const index of ['2','3','4']) {
        $('probe'+index).addEventListener('change', update);
        $('removeTrigger'+index).addEventListener('click', () => removeTrigger(index));
    }
    $('addTrigger').addEventListener('click', addTrigger);
    $('triggerMode').addEventListener('change', update);
    choices('device', [['','请先扫描 JTAG']]);
    $('status').textContent = '请扫描本机 JTAG，选择与工程匹配的板卡。';
    send('ready');
})();
