/* global acquireVsCodeApi, SVToolsProjectIcons */
'use strict';
(() => {
    const vscode = acquireVsCodeApi(), saved = vscode.getState() || {}, tree = document.getElementById('tree'), menu = document.getElementById('menu');
    const english = document.documentElement?.lang === 'en';
    const fileIcons = { v: 'verilog', vh: 'verilog', sv: 'systemverilog', svh: 'systemverilog', xdc: 'constraint', tcl: 'tcl' };
    let snapshot = { nodes: [], revision: 0 }, state = saved, focusId, menuAnchor, lastSnapshotRevision = -1;
    const pendingImpacts = new Set();
    const send = (action, extra = {}) => vscode.postMessage({ action, revision: snapshot.revision, ...extra });
    const currentState = () => state[snapshot.project?.id] || (state[snapshot.project?.id] = { expanded: (snapshot.nodes || []).filter(node => !node.collapsedByDefault).map(node => node.id), projection: 'files' });
    const remember = () => vscode.setState(state);
    const text = (id, value) => {
        document.getElementById(id).textContent = value || '';
    };
    const icon = name => SVToolsProjectIcons.icon(document, name);
    for (const element of document.querySelectorAll('[data-icon]')) {
        element.append(icon(element.dataset.icon));
    }
    function renderTools(local) {
        const isVivado = snapshot.project?.kind === 'vivado';
        document.getElementById('add').hidden = isVivado;
        document.getElementById('ipManager').hidden = !isVivado;
        document.getElementById('vivadoTools').hidden = !isVivado;
        document.getElementById('tools').hidden = !isVivado;
        const expanded = local.toolsExpanded !== false;
        document.getElementById('toggleTools').setAttribute('aria-expanded', String(expanded));
        document.getElementById('toolBody').hidden = !expanded;
        const slots = new Map([
            ['overview', document.getElementById('toolOverview')],
            ['build', document.getElementById('toolActions')],
            ['assets', document.getElementById('assetActions')]
        ]);
        for (const slot of slots.values()) slot.replaceChildren();
        if (!isVivado) return;
        for (const action of snapshot.toolActions || []) {
            const slot = slots.get(action.group);
            if (!slot) continue;
            const button = document.createElement('button'), label = document.createElement('span');
            button.type = 'button';
            button.dataset.command = action.id;
            label.textContent = action.label;
            button.append(icon(action.icon), label);
            button.addEventListener('click', () => send('command', { command: action.id }));
            slot.append(button);
        }
    }
    function renderProgress() {
        const progress=snapshot.progress,local=currentState();
        local.progressExpanded||=[];
        local.progressBaseline||={};
        local.progressRequirement||={};
        const impactKey=(moduleId,baseline,requirement)=>JSON.stringify([moduleId,baseline||null,requirement||null]);
        const unknownLabels={baseline_missing:'无基线快照，不能判定无变化',plan_missing:'缺少架构计划',case_mapping_missing:'缺少用例映射',module_unresolved:'模块未解析',requirement_unresolved:'需求未解析',unmapped_source:'变更文件未映射到模块',verification_plan_missing:'缺少验证计划',baseline_plan_mismatch:'基线计划与当前计划不一致',requirement_not_affected:'所选需求不影响当前模块'};
        const unknownText=value=>unknownLabels[value]||value||'未知';
        function drawImpact(container,module,baseline,requirement){
            const key=impactKey(module.id,baseline,requirement);
            const impact=(progress.impacts||[]).find(item=>item.moduleId===module.id&&(item.request?.baseline||null)===(baseline||null)&&(item.request?.requirement||null)===(requirement||null));
            const reqRow=document.createElement('div');reqRow.className='progress-requirements';
            const reqLabel=document.createElement('span');reqLabel.textContent='受影响需求筛选：';reqRow.append(reqLabel);
            for(const req of module.requirements||[]){
                const chip=document.createElement('button');chip.type='button';chip.className='progress-chip';chip.textContent=req;chip.setAttribute('aria-pressed',String(requirement===req));
                chip.addEventListener('click',()=>{if(requirement===req)delete local.progressRequirement[module.id];else local.progressRequirement[module.id]=req;remember();render();});
                reqRow.append(chip);
            }
            const copy=document.createElement('button');copy.type='button';copy.className='progress-link';copy.textContent='复制 Agent 命令';
            copy.addEventListener('click',()=>send('copyImpactCommand',{moduleId:module.id,baseline,requirement}));
            reqRow.append(copy);container.append(reqRow);
            if(!impact){
                if(!pendingImpacts.has(key)){pendingImpacts.add(key);send('progressImpact',{moduleId:module.id,baseline,requirement});}
                const loading=document.createElement('div');loading.textContent='正在分析变更影响…';container.append(loading);return;
            }
            pendingImpacts.delete(key);
            if(!impact.available){
                const message=document.createElement('div');message.className='progress-warning';message.textContent='影响分析不可用：'+impact.message;container.append(message);return;
            }
            const data=impact.data||{};
            const add=(value,className)=>{const row=document.createElement('div');if(className)row.className=className;row.textContent=value;container.append(row);};
            add(data.baseline?'基线：'+data.baseline.name+' · 候选 '+String(data.baseline.candidateId||'').slice(0,28):'基线：无（无基线快照，不能判定无变化）');
            add(data.baseline?'变更文件：'+((data.changedFiles||[]).length?data.changedFiles.join(', '):'未检测到'):'变更文件：无基线，未判定');
            add('受影响实例：'+((data.instances||[]).length?data.instances.join(', '):'—'));
            add('受影响需求：'+((data.requirements||[]).length?data.requirements.join(', '):'—'));
            if((data.requiredRuns||[]).length){
                add('必跑运行：'+data.requiredRuns.length+' 轮');
                for(const run of data.requiredRuns)add([run.module,run.configuration,'seed '+run.seed,(run.cases||[]).join(', ')].filter(Boolean).join(' · '),'progress-impact-run');
            }else add('必跑运行：—');
            if((data.reasons||[]).length)add('关联原因：'+data.reasons.map(item=>item.path+' → '+item.module+' ('+item.source+')').join('；'));
            if((data.unknowns||[]).length)add('未知项：'+data.unknowns.map(item=>[unknownText(item.reason),item.path,item.module,item.requirement].filter(Boolean).join(' ')).join('；'),'progress-warning');
        }
        if (snapshot.project) {
            const review = document.createElement('button');
            review.type = 'button';
            review.className = 'progress-link';
            review.textContent = '打开设计讲解';
            review.addEventListener('click', () => send('designReview'));
            tree.append(review);
        }
        const note=document.createElement('div');note.className='progress-note';
        if(!progress?.available){note.textContent=progress?.message||'正在读取设计进展…';tree.append(note);return;}
        const summary=progress.summary;
        note.textContent=progress.title+' · top '+progress.top+' · 任务版本 '+progress.revision;
        tree.append(note);
        const totals=document.createElement('div');totals.className='progress-totals';
        for(const [label,value] of [['模块',summary.total],['设计已提交',summary.designSubmitted],['核验通过',summary.accepted],['待复验',summary.stale]]){
            const item=document.createElement('span');item.textContent=label+' '+value;totals.append(item);
        }
        tree.append(totals);
        if(progress.acceptance){const scope=document.createElement('div');scope.className='progress-note';const levels={module:'模块',subsystem:'子系统',system:'工程'};scope.textContent='验收范围：'+levels[progress.acceptance.level]+' · '+(progress.acceptance.ready?'当前证据已核验':'仍有任务待完成');tree.append(scope);}
        const stages={planned:'待开始',designing:'设计中','design-submitted':'设计已提交',verifying:'验证中','verification-submitted':'待核验','verification-failed':'验证失败',returned:'已退回',accepted:'已核验'};
        const verification={not_run:'尚未验证',submitted:'证据待核验',failed:'验证失败',stale:'证据待复验',accepted:'证据核验通过'};
        const reasons = { contract: '接口或需求已变更', design_input: '设计输入已变更或缺失',
            design_report: '设计说明已变更或缺失', note_export: '笔记定版需重新核对',
            dependency: '依赖模块的设计需更新', dependency_review: '依赖模块需重新核验',
            validation_version: '核验规则已更新', verification_input: '验证输入已变更或缺失',
            artifact: '验证产物已变更或缺失', preparation: '验证准备需更新' };
        for(const module of progress.modules){
            const card=document.createElement('details');card.className='progress-module';card.open=local.progressExpanded.includes(module.id);
            card.addEventListener('toggle',()=>{local.progressExpanded=card.open?[...new Set([...local.progressExpanded,module.id])]:local.progressExpanded.filter(id=>id!==module.id);remember();if(card.open)render();});
            const stale = module.verification === 'stale' || module.candidateId && !module.designCurrent;
            const staleLabel = module.verification === 'not_run' ? '待验证'
                : module.stage === 'verification-failed' ? '验证失败 · 待复验' : '待复验';
            const heading = document.createElement('summary');
            heading.textContent = module.name + ' · ' + (stale ? staleLabel : stages[module.stage] || module.stage);
            heading.className=stale?'progress-stale':module.verification==='failed'?'progress-failed':module.verification==='accepted'?'progress-accepted':'';
            if (stale && module.staleReason) {
                const { kind, path, module: dependency } = module.staleReason;
                const reason = document.createElement('span');
                reason.className = 'progress-reason';
                reason.textContent = [reasons[kind] || '需核对输入与证据', path || dependency].filter(Boolean).join(' · ');
                heading.append(reason);
            }
            card.append(heading);
            const content=document.createElement('div');content.className='progress-detail';
            const fields=[['职责',module.responsibility],['模块 ID',module.id],['设计',module.designCurrent?'候选输入当前':module.candidateId?'候选已过期':'尚未提交'],['验证',verification[module.verification]||module.verification],
                ['负责人',module.owner?module.owner.actor+' / '+module.owner.role:'未领取'],['设计 / 验证',String(module.designActor||'—')+' / '+String(module.verificationActor||'—')],
                ['需求',module.requirements.join(', ')],['依赖',module.blockedBy.length?'等待 '+module.blockedBy.join(', '):'开工条件满足'],['说明',module.reason||'—']];
            if(module.verificationPlan)fields.push(['验证准备',({not_run:'尚未提交',claimed:'准备中',submitted:'准备输入当前',stale:'准备输入已过期'})[module.preparation]||'尚未提交'],['准备负责人',module.preparationOwner||module.preparationActor||'—']);
            const details = document.createElement('details'), summary = document.createElement('summary');
            summary.textContent = '任务与交接详情';
            details.append(summary);
            for(const [label,value] of fields){
                const row=document.createElement('div');row.textContent=label+'：'+value;
                (label === '职责' || label === '说明' && !stale && module.reason ? content : details).append(row);
            }
            if(card.open){
                if(module.baselines?.length){
                    const row=document.createElement('div');row.className='progress-baseline';
                    if(module.baselines.length===1)row.textContent='基线快照：'+module.baselines[0].name;
                    else{
                        const label=document.createElement('label');label.textContent='基线快照：';
                        const select=document.createElement('select');
                        const auto=document.createElement('option');auto.value='';auto.textContent='最新（'+module.baselines[0].name+'）';select.append(auto);
                        for(const item of module.baselines){const option=document.createElement('option');option.value=item.name;option.textContent=item.name+(item.createdAt?' · '+String(item.createdAt).slice(0,19).replace('T',' '):'');select.append(option);}
                        select.value=local.progressBaseline[module.id]||'';
                        select.addEventListener('change',()=>{if(select.value)local.progressBaseline[module.id]=select.value;else delete local.progressBaseline[module.id];remember();render();});
                        label.append(select);row.append(label);
                    }
                    content.append(row);
                }
                const impactHolder=document.createElement('div');impactHolder.className='progress-impact';
                drawImpact(impactHolder,module,local.progressBaseline[module.id]||null,local.progressRequirement[module.id]||null);
                content.append(impactHolder);
            }
            for(const reference of module.references||[]){const button=document.createElement('button');button.className='progress-link';button.textContent=reference.label;button.addEventListener('click',()=>send('openProgress',{linkId:reference.id}));content.append(button);}
            content.append(details);
            card.append(content);tree.append(card);
        }
        const boundary=document.createElement('div');boundary.className='progress-note';boundary.textContent='只读 · 当前工作区候选 · 核验检查本地产物及输入身份；功能结论见独立验证报告。';tree.append(boundary);
    }

    function render() {
        closeMenu();
        const focusedId = document.activeElement?.dataset?.nodeId;
        const project = snapshot.project, local = currentState();
        tree.replaceChildren();
        tree.setAttribute('role',snapshot.projection==='progress'?'region':'tree');
        tree.setAttribute('aria-label',snapshot.projection==='progress'?'设计进展':'工程文件和实例');
        if (snapshot.tracing && local.traceId !== snapshot.traceId) {
            function reveal(nodes) {
                let related = false;
                for (const node of nodes) {
                    const child = reveal(node.children);
                    if (child || node.flags.length) {
                        related = true;
                        if (node.children.length && !local.expanded.includes(node.id)) {
                            local.expanded.push(node.id);
                        }
                    }
                }
                return related;
            }
            reveal(snapshot.nodes || []);
            local.traceId = snapshot.traceId;
            remember();
        }
        text('projectName', project?.name || (english ? 'Select or create a project' : '选择或创建工程'));
        text('projectLocation', project?.location);
        document.getElementById('projectLocation').hidden = !project?.location;
        document.getElementById('choose').title = project?.path || '';
        text('projectKind', project?.kind === 'vivado' ? 'Vivado' : project ? 'SV Tools' : '');
        document.getElementById('trace').hidden = !snapshot.tracing;
        text('traceRoot', snapshot.traceRoot || '追踪编辑器所选信号');
        document.getElementById('traceRoot').title = snapshot.traceRoot || '';
        document.getElementById('pin').setAttribute('aria-pressed', String(!!snapshot.pinned));
        text('pin', snapshot.pinned ? '已固定' : '固定');
        text('message', snapshot.message);
        text('issues', (snapshot.issues || []).join('\n'));
        document.getElementById('diagnostics').hidden = !local.diagnostics || !snapshot.issues?.length;
        renderTools(local);
        for (const mode of ['files', 'instances', 'progress'])
            document.getElementById(mode)?.setAttribute('aria-pressed', String(snapshot.projection === mode));
        if(snapshot.projection==='progress') {
            document.getElementById('trace').hidden=true;document.getElementById('tools').hidden=true;
            document.getElementById('add').hidden=true;document.getElementById('vivadoTools').hidden=true;
            renderProgress();return;
        }
        document.getElementById('add').hidden=snapshot.project?.kind==='vivado';
        let count = 0;
        function append(nodes, depth) {
            for (const node of nodes) {
                if (++count > 1500) {
                    const note = document.createElement('div');
                    note.className = 'empty';
                    note.textContent = '可见节点达到1500项，请收起部分目录';
                    tree.append(note);
                    return;
                }
                const row = document.createElement('button');
                row.type = 'button';
                row.className = 'row';
                row.dataset.nodeId = node.id;
                row.dataset.kind = node.kind;
                row.setAttribute('role', 'treeitem');
                row.setAttribute('aria-level', String(depth + 1));
                row.setAttribute('aria-selected', String(focusId === node.id));
                const expanded = local.expanded.includes(node.id), chevron = document.createElement('span');
                chevron.className = 'chevron';
                if (node.children.length) chevron.append(icon('chevron'));
                const padding = document.createElement('span');
                padding.className = 'indent';
                padding.style.width = Math.min(depth, 32) * 14 + 'px';
                const symbol = document.createElement('span');
                symbol.className = 'symbol';
                const extension = node.file?.match(/\.([A-Za-z]+)$/)?.[1].toLowerCase();
                const iconName = node.icon || (node.kind === 'set' ? 'fileset' : node.kind === 'folder' ? (expanded ? 'folderOpen' : 'folder')
                    : node.kind === 'instance' ? 'instance' : Object.hasOwn(fileIcons, extension) ? fileIcons[extension] : 'file');
                symbol.dataset.icon = iconName;
                symbol.append(icon(iconName));
                const label = document.createElement('span');
                label.className = 'label';
                label.textContent = node.label;
                const flags = document.createElement('span');
                flags.className = 'flags';
                for (const flag of node.flags) {
                    const item = document.createElement('span');
                    item.className = 'flag';
                    item.append(icon(flag.role));
                    item.setAttribute('aria-label', ({ internal: '内部声明', input: '输入', output: '输出', inout: '双向', unknown: '未知' })[flag.role]);
                    item.title = item.getAttribute('aria-label');
                    flags.append(item);
                }
                row.title = [node.file, node.tooltip].filter(Boolean).join('\n');
                row.append(padding, chevron, symbol, label, flags);
                if (node.isTop || node.isConstraintTarget) {
                    const isTop = node.isTop;
                    const status = document.createElement('span');
                    row.dataset.mark = isTop ? 'top' : 'target';
                    status.className = 'file-mark';
                    status.textContent = isTop ? 'Top' : english ? 'Target' : '目标';
                    status.title = isTop ? (english ? 'Top module' : '顶层模块') : (english ? 'Target constraints file' : '目标约束文件');
                    row.title = [row.title, status.title].filter(Boolean).join('\n');
                    row.append(status);
                }
                if (node.children.length) {
                    row.setAttribute('aria-expanded', String(expanded));
                }
                row.addEventListener('click', event => {
                    focusId = node.id;
                    if (node.children.length && (node.kind === 'folder' || node.kind === 'set' || !node.file || chevron.contains(event.target))) {
                        local.expanded = expanded ? local.expanded.filter(id => id !== node.id) : [...local.expanded, node.id];
                        remember();
                        render();
                    }
                    else {
                        send('open', { nodeId: node.id });
                        render();
                    }
                });
                row.addEventListener('contextmenu', event => {
                    event.preventDefault();
                    showMenu(node, row);
                });
                row.addEventListener('keydown', event => {
                    if (event.key === 'ArrowRight' && node.children.length && !expanded) {
                        local.expanded.push(node.id);
                        remember();
                        render();
                    }
                    if (event.key === 'ArrowLeft' && expanded) {
                        local.expanded = local.expanded.filter(id => id !== node.id);
                        remember();
                        render();
                    }
                });
                tree.append(row);
                if (expanded) {
                    append(node.children, depth + 1);
                }
                if (count > 1500) {
                    return;
                }
            }
        }
        append(snapshot.nodes || [], 0);
        if (focusedId && tree.querySelectorAll) {
            for (const row of tree.querySelectorAll('.row')) if (row.dataset.nodeId === focusedId) {row.focus();break;}
        }
        if (!project) {
            const empty = document.createElement('div');
            empty.className = 'empty';
            empty.textContent = '创建 SV Tools 工程，或打开已有 Vivado 工程。\n文件和文件夹可从资源管理器右键加入。';
            tree.append(empty);
        }
    }
    function closeMenu(restoreFocus = false) {
        const anchor = menuAnchor;
        menu.hidden = true;
        menuAnchor = undefined;
        if (anchor?.getAttribute('aria-haspopup') === 'menu') anchor.setAttribute('aria-expanded', 'false');
        if (restoreFocus) anchor?.focus?.();
    }
    function toggleMenu() {
        const anchor = document.getElementById('actions');
        if (!menu.hidden && menuAnchor === anchor) closeMenu(true);
        else showMenu();
    }
    function showMenu(node, anchor = document.getElementById('actions')) {
        closeMenu();
        menuAnchor = anchor;
        menu.replaceChildren();
        const commands = node ? node.actions : [...(snapshot.actions || []), ...(snapshot.issues?.length ? [{ id: 'diagnostics', label: currentState().diagnostics ? '收起分析提示' : '查看分析提示' }] : [])];
        for (const action of commands || []) {
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('role', 'menuitem');
            button.textContent = action.label;
            button.addEventListener('click', () => {
                closeMenu(true);
                if (action.id === 'diagnostics') {
                    currentState().diagnostics = !currentState().diagnostics;
                    document.getElementById('diagnostics').open = true;
                    remember();
                    render();
                    return;
                }
                send('command', { command: action.id, nodeId: node?.id });
            });
            menu.append(button);
        }
        menu.hidden = !menu.childElementCount;
        if (menu.hidden) { closeMenu(); return; }
        if (anchor.getAttribute('aria-haspopup') === 'menu') anchor.setAttribute('aria-expanded', 'true');
        if (!menu.hidden && menu.getBoundingClientRect) {
            const bounds = menu.getBoundingClientRect(), origin = anchor.getBoundingClientRect();
            const top = origin.bottom + 4 + bounds.height <= window.innerHeight - 8 ? origin.bottom + 4 : origin.top - bounds.height - 4;
            menu.style.left = Math.max(8, Math.min(origin.left, window.innerWidth - bounds.width - 8)) + 'px';
            menu.style.top = Math.max(8, top) + 'px';
            menu.children[0]?.focus();
        }
    }
    for (const id of ['choose', 'add', 'refresh', 'pin', 'clear'])
        document.getElementById(id).addEventListener('click', () => send(id));
    document.getElementById('actions').addEventListener('click', () => toggleMenu());
    document.getElementById('addVivado').addEventListener('click', () => send('add'));
    document.getElementById('ipManager').addEventListener('click', () => send('command', { command: 'ipManager' }));
    document.getElementById('toggleTools').addEventListener('click', () => {
        currentState().toolsExpanded = currentState().toolsExpanded === false;
        remember();
        render();
    });
    document.getElementById('vivadoTools').addEventListener('click', () => {
        currentState().toolsExpanded = true;
        remember();
        render();
    });
    for (const projection of ['files', 'instances', 'progress'])
        document.getElementById(projection)?.addEventListener('click', () => {
            currentState().projection = projection;
            remember();
            send('projection', { projection });
        });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !menu.hidden) closeMenu(true);
    });
    document.addEventListener('pointerdown', event => {
        // 按钮的click负责切换；不能在先到达的pointerdown里关闭后，又被click重新打开。
        const onTrigger = menuAnchor?.getAttribute('aria-haspopup') === 'menu' && menuAnchor.contains(event.target);
        if (!menu.hidden && !menu.contains(event.target) && !onTrigger) closeMenu();
    });
    menu.addEventListener('keydown', event => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const items = [...menu.children], current = items.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
    });
    window.addEventListener('message', event => {
        if (event.data?.type === 'expansion') {
            const local = currentState(), expanded = [];
            function collect(nodes) { for (const node of nodes) { if (node.children.length && expanded.length < 1500) {expanded.push(node.id); collect(node.children);} } }
            if (event.data.expand) collect(snapshot.nodes || []);
            local.expanded = expanded; remember(); render(); return;
        }
        if (event.data?.type !== 'snapshot') {
            return;
        }
        snapshot = event.data;
        if (snapshot.revision !== lastSnapshotRevision) {lastSnapshotRevision = snapshot.revision;pendingImpacts.clear();}
        render();
    });
    send('ready', { state });
})();
