/* global acquireVsCodeApi */
'use strict';

(() => {
    const vscode = acquireVsCodeApi();
    const $ = id => document.getElementById(id);
    const set = (id, value) => { $(id).textContent = value; };
    const observations = new Map(), samples = new Map();
    let snapshot, currentRule, currentStep = 0, visible = false, revision = 0, interaction = 0, revealScroll;
    let followArchitecture = false;
    const saved = vscode.getState() || {};
    let quick = saved.mode !== 'derive', overview;
    const outcomes = new Map(), badges = new Map();
    const labels = { passed: '通过', reported_pass: '摘要通过', failed: '失败', conflict: '证据冲突', unavailable: '待复验',
        not_triggered: '未触发', inconclusive: '证据不足', pending_review: '待审阅', unobserved: '无观察' };
    const priority = ['failed', 'conflict', 'unavailable', 'not_triggered', 'inconclusive', 'unobserved', 'pending_review', 'reported_pass', 'passed'];
    const displayStatus = row => row.status === 'passed' && !row.samples?.length ? 'reported_pass' : row.status;
    const visited = new Map();
    const send = (type, token) => vscode.postMessage({ type, revision, token, interaction });
    const currentEvent = () => currentRule?.events[currentStep];
    const showArchitecture = reveal => vscode.postMessage({ type: 'architecture', revision,
        rule: currentRule?.id, event: currentEvent()?.id, reveal });

    function element(tag, text, className) {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (className) node.className = className;
        return node;
    }
    function button(label, action) {
        const node = element('button', label);
        node.type = 'button';
        node.onclick = action;
        return node;
    }
    function linkButtons(refs) {
        return refs.map(ref => button(ref.label, () => send('open', ref.token)));
    }
    function status(message) {
        set('status', message);
        $('status').hidden = !message;
    }
    const formats = { bits: '位串', unsigned: '无符号十进制', signed: '有符号十进制' };
    function expectedValue(item) {
        return item.value + '（' + formats[item.encoding] + '）';
    }
    function hideResults() {
        interaction++;
        visible = false;
        revealScroll = undefined;
        observations.clear();
        samples.clear();
        $('observed').replaceChildren();
        $('observed').hidden = true;
        if (!quick) $('expected-values').hidden = true;
        $('reveal').setAttribute('aria-expanded', 'false');
        set('reveal', '查看实际结果');
    }
    function renderInterfaces(event) {
        const interfaces = (event.interfaces || []).map(id => currentRule.interfaces.find(item => item.id === id));
        const labels = { compatible: '约定相容', mismatch: '约定不一致', unresolved: '约定待确认' };
        $('interface-review').hidden = interfaces.length === 0;
        $('interfaces').replaceChildren(...interfaces.map(item => {
            const section = element('details', undefined, 'interface-card');
            section.open = interfaces.length === 1;
            const summary = element('summary', item.title);
            const endpoints = element('div', undefined, 'interface-ends');
            for (const [heading, side] of [['上游保证', item.from], ['下游前提', item.to]]) {
                const endpoint = element('section');
                endpoint.append(element('h4', heading + ' · ' + side.module), element('p', side.expectation));
                const links = element('div', undefined, 'evidence-links');
                links.append(...linkButtons(side.refs));
                endpoint.append(links);
                endpoints.append(endpoint);
            }
            const assessment = element('details', undefined, 'interface-assessment');
            const badge = element('strong', labels[item.status], 'interface-status');
            badge.dataset.status = item.status;
            assessment.append(element('summary', '查看讲解判断'), badge, element('p', item.rationale, 'interface-reason'));
            section.append(summary, endpoints, assessment);
            return section;
        }));
    }
    function renderChanges(rule) {
        const changes = rule.changes || [];
        const kinds = { contract: '接口约定', implementation: '实现', verification: '验证' };
        $('change-review').hidden = changes.length === 0;
        $('changes').replaceChildren(...changes.map(change => {
            const card = element('details', undefined, 'change-card');
            const summary = element('summary', change.title);
            const comparison = element('dl');
            comparison.append(element('dt', change.from), element('dd', change.before),
                element('dt', change.to), element('dd', change.after));
            const impacts = element('ul', undefined, 'change-impacts');
            for (const impact of change.impacts) {
                const index = rule.events.findIndex(event => event.id === impact.event);
                const item = element('li');
                item.append(button(rule.events[index].title, () => selectStep(index, true)), element('p', impact.note));
                impacts.append(item);
            }
            const links = element('div', undefined, 'evidence-links');
            links.append(...change.sourceDiffs.map(diff => button(diff.label, () => send('diff', diff.token))));
            card.append(summary, element('p', kinds[change.kind], 'muted'), comparison, impacts, links);
            return card;
        }));
    }
    function renderBadges() {
        for (const [token, badge] of badges) {
            const status = outcomes.get(token);
            badge.dataset.status = status || 'loading';
            badge.textContent = labels[status] || '核对中';
        }
    }
    function preferredStep() {
        const rank = event => Math.min(...currentRule.variants.map(variant => {
            const entry = event.evidence.find(item => item.variant === variant.id);
            return priority.indexOf(entry ? outcomes.get(entry.token) : 'unobserved');
        }));
        const ranks = currentRule.events.map(rank);
        return ranks.indexOf(Math.min(...ranks));
    }
    function renderStep(focusStep = false, initialRows) {
        hideResults();
        const event = currentEvent();
        badges.clear();
        set('verification-title', quick ? event.title : '从用例推导结果');
        $('overview-status').hidden = !overview;
        $('reveal').hidden = quick;
        $('previous').hidden = $('next').hidden = quick && currentRule.events.length <= 2;
        $('previous').disabled = currentStep === 0;
        $('next').disabled = currentStep === currentRule.events.length - 1;
        const steps = currentRule.events.map((step, index) => {
            const node = button(step.title, () => selectStep(index, true));
            if (quick) {
                const variants = element('span', undefined, 'variants');
                for (const variant of currentRule.variants) {
                    const entry = step.evidence.find(item => item.variant === variant.id);
                    const column = element('span', undefined, 'variant');
                    const badge = element('strong', labels.unobserved, 'badge');
                    if (entry) badges.set(entry.token, badge);
                    column.append(element('span', variant.label), badge);
                    variants.append(column);
                }
                node.replaceChildren(element('span', step.title, 'event-name'), variants);
            }
            if (index === currentStep) node.setAttribute('aria-current', 'step');
            return node;
        });
        $('steps').replaceChildren(...steps);
        renderBadges();
        if (quick && initialRows) {
            const active = steps[currentStep], list = $('steps');
            if (active.offsetTop + active.offsetHeight > list.clientHeight) list.scrollTop = active.offsetTop;
        }
        $('flow').replaceChildren(...event.flow.map(item => {
            const node = element('li', undefined, item.active ? 'active' : '');
            if (item.active) node.setAttribute('aria-current', 'step');
            node.append(element('strong', item.label), element('span', item.detail));
            return node;
        }));
        set('expected', event.expected);
        const expectations = event.expectedValues || [];
        $('expected-values').hidden = !quick || !expectations.length;
        $('expected-values').replaceChildren(...expectations.map(item =>
            element('li', item.label + ' · ' + expectedValue(item))));
        const links = linkButtons(event.refs);
        if (event.architecture) links.push(button('在架构图定位', () => showArchitecture(true)));
        $('step-links').replaceChildren(...links);
        if (followArchitecture) showArchitecture(false);
        renderInterfaces(event);
        if (quick && !overview) showResults(false, initialRows);
        if (focusStep) steps[currentStep].focus();
    }
    function selectStep(index, focusStep) {
        if (!currentRule || index < 0 || index >= currentRule.events.length) return;
        if (overview) overview.preferred = currentRule.events[index].id;
        if (index === currentStep) return;
        currentStep = index;
        renderStep(focusStep);
        save();
    }
    function save() {
        saved.rule = currentRule.id;
        saved.event = currentEvent().id;
        visited.set(saved.rule, saved.event);
        vscode.setState(saved);
    }
    function selectRule(rule, eventId, restoreFocus = false) {
        if (overview) send('cancel-overview', currentRule.id);
        outcomes.clear();
        overview = quick ? { preferred: eventId } : undefined;
        currentRule = rule;
        currentStep = Math.max(0, rule.events.findIndex(item => item.id === eventId));
        $('rule-list').hidden = snapshot.rules.length === 1;
        $('content').dataset.single = String(snapshot.rules.length === 1);
        const items = snapshot.rules.map(item => {
            const node = button(item.title, () => selectRule(item, visited.get(item.id), true));
            if (item.id === rule.id) node.setAttribute('aria-current', 'true');
            return node;
        });
        const groups = new Map();
        snapshot.rules.forEach((item, index) => {
            const group = item.group || '';
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(items[index]);
        });
        $('rules').replaceChildren(...[...groups].flatMap(([group, buttons]) =>
            group ? [element('h3', group, 'rule-group'), ...buttons] : buttons));
        set('module', [rule.group, rule.module].filter(Boolean).join(' · '));
        set('rule-title', rule.title);
        $('frozen-note').hidden = !rule.note;
        $('frozen-note').replaceChildren(...(rule.note ? [
            button('打开定版 Note', () => send('note', rule.note.token)),
            element('span', rule.note.id, 'muted')
        ] : []));
        set('contract', rule.contract);
        set('mechanism', rule.mechanism);
        set('stimulus', rule.stimulus);
        set('checker', rule.checker);
        renderChanges(rule);
        $('review').dataset.mode = quick ? 'quick' : 'derive';
        $('method').open = !quick;
        $('quick').setAttribute('aria-pressed', String(quick));
        $('derive').setAttribute('aria-pressed', String(!quick));
        set('event-title', quick ? '检查结果' : '按事件查看');
        set('overview-status', '正在核对本条规则的输入、运行记录和绑定采样…');
        renderStep();
        if (overview) {
            overview.interaction = interaction;
            send('overview', rule.id);
        }
        if (restoreFocus) items[snapshot.rules.indexOf(rule)].focus();
        save();
    }
    function sampleTable(sample, token) {
        if (!sample) return element('p', '正在读取波形采样…', 'muted');
        if (sample.error) return element('p', '波形采样不可用：' + sample.error, 'muted');
        const table = element('table');
        const checks = new Map((sample.checks || []).map(item => [item.signal, item]));
        table.append(element('caption', sample.time + ' · 时间戳终值' + (checks.size ? '对照' : '')));
        if (checks.size) {
            table.className = 'sample-comparison';
            const headers = element('thead'), row = element('tr');
            for (const heading of ['信号', '预期', '实际', '对照']) {
                const col = element('th', heading);
                col.scope = 'col';
                row.append(col);
            }
            headers.append(row);
            table.append(headers);
        }
        const body = element('tbody');
        const names = Object.keys(sample.values).map(signal => signal.split('.').at(-1));
        for (const [signal, value] of Object.entries(sample.values)) {
            const check = checks.get(signal);
            const row = element('tr');
            const leaf = signal.split('.').at(-1);
            const name = element('th', names.filter(item => item === leaf).length === 1 ? leaf : signal);
            name.title = signal;
            name.scope = 'row';
            const shown = value?.value ?? value?.hex ?? value?.bits ?? '无记录';
            const actual = element('td', check?.actual ?? shown);
            if (check?.actual !== undefined) actual.title = '波形表示：' + shown;
            else if (value?.signed !== undefined) actual.title = '有符号十进制：' + value.signed;
            row.append(name);
            if (checks.size) {
                const labels = { match: '一致', mismatch: '不一致', unknown: '值含 X/Z',
                    missing: '无记录', invalid: '预期不符合位宽', unavailable: '不可比较' };
                const verdict = element('td', check ? labels[check.status] : '—', 'sample-check');
                if (check) verdict.dataset.status = check.status;
                if (check?.status === 'mismatch') {
                    const locate = button('不一致 ↗', () => vscode.postMessage({ type: 'open', token, signal, revision, interaction }));
                    locate.title = `在波形中定位 ${signal} · ${sample.time}`;
                    locate.setAttribute('aria-label', '不一致，' + locate.title);
                    locate.className = 'locate-mismatch';
                    verdict.replaceChildren(locate);
                }
                const expected = element('td', check?.expected.value ?? '—');
                if (check) expected.title = expectedValue(check.expected);
                row.append(expected, actual, verdict);
            } else row.append(actual);
            body.append(row);
        }
        table.append(body);
        return table;
    }
    function renderObservations() {
        if (!visible) return;
        const detailLabels = { ...labels, passed: '当前检查通过', reported_pass: '摘要通过 · 未绑定波形预期',
            failed: '当前检查失败', not_triggered: '目标场景未触发',
            unavailable: '待复验 · 证据不可用', conflict: '证据冲突 · 请核对采样与预期' };
        const before = document.activeElement?.dataset?.reviewLink;
        const sections = currentRule.variants.map(variant => {
            const section = element('section', undefined, 'run');
            section.append(element('h4', variant.label));
            const item = currentEvent().evidence.find(entry => entry.variant === variant.id);
            if (!item) {
                section.append(element('p', '此事件尚无该候选的观察。', 'muted'));
                return section;
            }
            const obs = observations.get(item.token);
            if (!obs) {
                section.append(element('p', '正在核对候选与证据…', 'muted'));
                return section;
            }
            const state = displayStatus(obs);
            const label = element('strong', detailLabels[state], 'result');
            label.dataset.status = state;
            section.append(label);
            if (obs.issues?.length) {
                const reasons = { changed: '内容已变更', missing: '文件缺失', unavailable: '无法核验', anchor: '源码锚点不匹配',
                    'run-input': '与仿真运行的输入不符', 'run-artifact': '与仿真运行的产物不符' };
                const issueList = element('ul', undefined, 'review-issues');
                for (const issue of obs.issues)
                    issueList.append(element('li', issue.label + ' · ' + reasons[issue.reason] + '（' + issue.path + '）'));
                section.append(issueList);
            } else {
                const report = element('div', undefined, 'report');
                report.append(element('small', '导入摘要', 'muted'), element('p', obs.text));
                if (obs.reported && obs.reported !== obs.status) {
                    const mismatch = obs.samples.flatMap(sample => sample.checks || []).find(check => check.status === 'mismatch');
                    section.append(element('p', mismatch
                        ? mismatch.signal + ' · 预期 ' + mismatch.expected.value + '，波形 ' + mismatch.actual
                        : '导入摘要为通过，绑定采样未能确认。'));
                }
                section.append(report);
            }
            const links = element('div', undefined, 'evidence-links');
            const buttons = linkButtons(obs.refs);
            buttons.forEach((node, index) => { node.dataset.reviewLink = obs.refs[index].token; });
            links.append(...buttons);
            section.append(links);
            for (const ref of obs.refs.filter(ref => ref.hasSample)) section.append(sampleTable(samples.get(ref.token), ref.token));
            return section;
        });
        $('observed').replaceChildren(...sections);
        if (before) [...$('observed').querySelectorAll('[data-review-link]')]
            .find(node => node.dataset.reviewLink === before)?.focus();
        if (revealScroll !== undefined && currentEvent().evidence.every(item =>
            observations.get(item.token)?.refs.every(ref => !ref.hasSample || samples.has(ref.token)))) {
            const beforeLoad = revealScroll;
            revealScroll = undefined;
            // 实际对照是异步加载的。如果读者已滚动，保留其当前阅读位置。
            if (document.scrollingElement?.scrollTop === beforeLoad)
                $('verification-title').scrollIntoView({ block: 'start' });
        }
    }
    $('previous').onclick = () => selectStep(currentStep - 1, true);
    $('next').onclick = () => selectStep(currentStep + 1, true);
    $('refresh').onclick = () => send('refresh');
    function acceptObservation(data) {
        observations.set(data.token, data);
        outcomes.set(data.token, displayStatus(data));
        for (const sample of data.samples || []) samples.set(sample.token, sample);
        for (const ref of data.refs) if (ref.hasSample && !samples.has(ref.token)) send('sample', ref.token);
    }
    function showResults(scroll, initialRows) {
        visible = true;
        $('expected-values').hidden = !currentEvent().expectedValues?.length;
        $('observed').hidden = false;
        $('reveal').setAttribute('aria-expanded', 'true');
        set('reveal', '收起实际结果');
        if (scroll) {
            $('verification-title').scrollIntoView({ block: 'start' });
            revealScroll = document.scrollingElement?.scrollTop;
        }
        for (const item of currentEvent().evidence) {
            const row = initialRows?.find(entry => entry.token === item.token);
            if (row) acceptObservation(row);
            else {
                outcomes.delete(item.token);
                send('observation', item.token);
            }
        }
        renderBadges();
        renderObservations();
    }
    $('reveal').onclick = () => {
        if (visible) hideResults();
        else showResults(true);
    };
    function setMode(mode) {
        if (quick === (mode === 'quick')) return;
        quick = mode === 'quick';
        saved.mode = mode;
        vscode.setState(saved);
        $('quick').setAttribute('aria-pressed', String(quick));
        $('derive').setAttribute('aria-pressed', String(!quick));
        if (currentRule) selectRule(currentRule, quick ? undefined : currentEvent().id);
    }
    $('quick').onclick = () => setMode('quick');
    $('derive').onclick = () => setMode('derive');
    window.addEventListener('message', ({ data }) => {
        if (!data || data.revision < revision) return;
        if (data.type === 'loading') {
            revision = data.revision;
            currentRule = overview = undefined;
            hideResults();
            $('content').hidden = true;
            status('正在读取设计讲解…');
        } else if (data.type === 'load-error') {
            status(data.text);
        } else if (data.type === 'review') {
            snapshot = data;
            revision = data.revision;
            quick = (saved.mode || data.initialMode) !== 'derive';
            set('title', data.title);
            status(data.message || '');
            $('content').hidden = false;
            const rule = data.rules.find(item => item.id === (data.focusRule || saved.rule)) || data.rules[0];
            selectRule(rule, data.focusEvent || (quick ? undefined : visited.get(rule.id)));
        } else if (data.revision === revision && data.type === 'overview' && overview &&
            data.interaction === overview.interaction && data.token === currentRule.id) {
            for (const row of data.rows) outcomes.set(row.token, displayStatus(row));
            if (!overview.preferred) currentStep = preferredStep();
            overview = undefined;
            renderStep(false, data.rows);
            save();
        } else if (data.revision === revision && data.type === 'architecture-ready') {
            followArchitecture = true;
            showArchitecture(false);
        } else if (data.revision === revision && data.interaction === interaction && data.type === 'observation' && visible &&
            currentEvent()?.evidence.some(item => item.token === data.token)) {
            acceptObservation(data);
            renderBadges();
            renderObservations();
        } else if (data.revision === revision && data.interaction === interaction && data.type === 'sample' && visible &&
            [...observations.values()].some(obs => obs.refs.some(ref => ref.token === data.token))) {
            samples.set(data.token, data);
            renderObservations();
        } else if (data.revision === revision && data.type === 'link-error') {
            status('无法打开证据：' + data.error);
        }
    });
    send('ready');
})();
