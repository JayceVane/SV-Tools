'use strict';

// 只依赖端口采样与激励约定。触发次数、实际比较次数和首次不一致分别保留。
function evaluate(log, scenario, { latency, capacity }) {
    const edges = log.split(/\r?\n/).filter(line => line.startsWith('EDGE '));
    if (edges.length !== 28) throw new Error('采样记录不完整');
    const checks = {}, segments = [];
    let queue = [], held, upstream, release, firstViolation, firstDelivery, lastDelivery, afterReset = false;
    let stalled = 0, peak = 0, idle = 0, acceptedAt8, deliveredAt8;
    function segment() {
        const part = { accepted: 0, delivered: 0, discarded: 0 };
        segments.push(part);
        return part;
    }
    let part = segment();
    for (const [index, line] of edges.entries()) {
        const [, number, time, rst, iv, ir, data, ov, ready, out] = line.split(' ');
        const cycle = index + 1;
        if (+number !== cycle || +time !== (cycle * 10 + 15) * 1000) throw new Error('采样周期不连续');
        const check = (name, ok, detail) => {
            const item = checks[name] ||= { triggers: 0, comparisons: 0, failures: 0 };
            item.triggers++;
            if (ok !== undefined) item.comparisons++;
            if (!ok) {
                item.failures++;
                firstViolation ||= { name, cycle, timePs: time, detail };
            }
        };
        if (rst === '0') {
            check('resetInFlight', queue.length > 0);
            part.discarded = queue.length;
            queue = []; held = upstream = undefined; part = segment(); afterReset = true;
            continue;
        }
        const take = iv === '1' && ir === '1', give = ov === '1' && ready === '1';
        const validWord = bits => /^[01]{8}$/.test(bits);
        check('known', [rst, iv, ir, ov, ready].every(bit => /^[01]$/.test(bit))
            && (iv !== '1' || validWord(data)) && (ov !== '1' || validWord(out)));
        if (afterReset) { check('flushed', ov === '0'); afterReset = false; }
        if (held !== undefined) {
            check('hold', ov === '1' && out === held, { expected: held, actual: out });
            if (ready === '1') {
                check('release', give && out === held);
                release = cycle;
            }
        }
        if (upstream !== undefined) check('sourceHold', iv === '1' && data === upstream);
        held = ov === '1' && ready === '0' ? out : undefined;
        upstream = iv === '1' && !take ? data : undefined;
        if (held !== undefined) stalled++;
        if (scenario === 'gaps' && iv === '0' && part.accepted < 8) idle++;
        if (scenario === 'burst') {
            if (cycle <= 8) check('acceptEveryCycle', take);
            check('deliverOnSchedule', give === (cycle > latency && cycle <= latency + 8));
        }
        if (release && cycle === release + 1) check('resume', take);
        if (give) {
            firstDelivery ??= cycle; lastDelivery = cycle;
            check('order', queue.length > 0 && out === queue[0], { expected: queue[0], actual: out });
            queue.shift(); part.delivered++;
        }
        if (take) {
            const base = scenario === 'reset' && segments.length > 1 ? 128 : 64;
            const expected = (base + (scenario === 'gaps' ? part.accepted >> 1 : part.accepted)).toString(2).padStart(8, '0');
            check('stimulus', data === expected);
            queue.push(expected); part.accepted++;
        }
        peak = Math.max(peak, queue.length);
        check('capacity', queue.length <= capacity);
        if (cycle === 8) { acceptedAt8 = part.accepted; deliveredAt8 = part.delivered; }
        if (cycle >= 25) check('drained', ov === '0' && !queue.length);
        if (cycle === 28) {
            check('count', part.accepted === 8 && part.delivered === 8);
            if (scenario === 'gaps') check('idle', idle === 2);
            if (scenario === 'stall') check('full', peak === capacity && stalled >= 2 && !!release);
            if (scenario === 'reset') check('reset', segments.length === 2 && checks.flushed?.comparisons === 1);
        }
    }
    return { scenario, status: firstViolation ? 'failed' : 'passed', firstViolation, segments, checks,
        firstDelivery, lastDelivery, acceptedAt8, deliveredAt8, peak, stalled, release };
}

// 只追踪本夹具的标量 ready 反向锥。未知单元、黑盒和无法映射的驱动不能证明路径不存在。
function readyPath(modules, top) {
    function trace(name, port, stack) {
        const unit = modules[name];
        if (!unit || unit.attributes?.blackbox || stack.includes(name)) return null;
        const inputs = new Map(), drivers = new Map();
        for (const [key, p] of Object.entries(unit.ports)) if (p.direction === 'input')
            for (const bit of p.bits) inputs.set(bit, key);
        for (const cell of Object.values(unit.cells)) {
            for (const [key, dir] of Object.entries(cell.port_directions || {})) if (dir === 'output')
                for (const bit of cell.connections[key]) drivers.set(bit, drivers.has(bit) ? null : { cell, key });
        }
        const seen = new Set(), sources = new Set();
        function visit(bit) {
            if (typeof bit === 'string') return bit === '0' || bit === '1';
            if (inputs.has(bit)) { sources.add(inputs.get(bit)); return true; }
            const driver = drivers.get(bit);
            if (!driver || seen.has(bit)) return false;
            seen.add(bit);
            const { cell, key } = driver;
            if (/^\$(?:s|a)?dff(?:e)?$/.test(cell.type)) return true;
            const ports = modules[cell.type] ? trace(cell.type, key, [...stack, name])
                : /^\$(logic_not|logic_or|logic_and|not|or|and|ne|eq|reduce_bool|reduce_or|mux)$/.test(cell.type)
                    ? Object.keys(cell.connections).filter(k => cell.port_directions[k] === 'input') : null;
            const known = ports && [...ports].every(p => cell.connections[p]?.every(visit));
            seen.delete(bit);
            return known;
        }
        return unit.ports[port]?.bits.every(visit) ? sources : null;
    }
    const inputs = trace(top, 'in_ready', []);
    return !inputs ? 'unknown' : inputs.has('out_ready') ? 'present' : 'absent';
}

module.exports = { evaluate, readyPath };
