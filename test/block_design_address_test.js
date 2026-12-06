'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function renderAddressTable() {
    const nodes = new Map(), listeners = {}, messages = [];
    class Element {
        constructor(tag) {
            this.tagName = tag; this.children = []; this.dataset = {}; this.value = ''; this.textContent = '';
            this.classList = { toggle() {} };
        }
        append(...children) { for (const child of children) { this.children.push(child); child.parent = this; } }
        replaceChildren(...children) { this.children = []; this.append(...children); }
        setAttribute(name, value) { this[name] = value; }
        querySelectorAll() { return []; }
        closest(tag) { return this.tagName === tag ? this : this.parent?.closest(tag); }
        querySelector(selector) {
            const field = /data-field=(\w+)/u.exec(selector)?.[1];
            for (const child of this.children) {
                if (field && child.dataset.field === field) return child;
                const found = child.querySelector(selector); if (found) return found;
            }
        }
    }
    const get = id => { if (!nodes.has(id)) nodes.set(id, new Element('div')); return nodes.get(id); };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/vivado/block-design-client.js'), 'utf8'), {
        document: { createElement: tag => new Element(tag), getElementById: get, querySelectorAll: () => [], addEventListener() {} },
        window: { addEventListener(name, listener) { listeners[name] = listener; } },
        acquireVsCodeApi: () => ({ postMessage: message => messages.push(message) }),
        SVToolsBlockDesignCanvas: { create: () => ({ clear() {}, highlight() {}, state() {} }) }
    });
    listeners.message({ data: { type: 'snapshot', revision: 1, file: 'design.bd', model: {
        name: 'design', cells: [], endpoints: [], nets: [], spaces: [
            { id: '/S_AXI', range: '0x100000000', owner: { kind: 'port' }, segments: [
                { id: '/S_AXI/SEG_gpio_Reg', name: 'SEG_gpio_Reg', offset: '0x40010000', range: '0x00010000' }
            ] },
            { id: '/gpio/S_AXI', owner: { kind: 'pin', mode: 'Slave' }, segments: [{ id: '/gpio/S_AXI/Reg', name: 'Reg', range: '0x10000' }] },
            { id: '/timer/S_AXI', owner: { kind: 'pin', mode: 'Slave' }, segments: [{ id: '/timer/S_AXI/Reg', name: 'Reg', range: '0x10000' }] }
        ]
    } } });
    return { rows: get('addresses').children, messages };
}

test('已映射和未映射地址行的数据与七列表头逐列对应，编辑仍提交正确的段', () => {
    const { rows, messages } = renderAddressTable();
    const header = fs.readFileSync(path.join(__dirname, '../src/vivado/block-design-view.js'), 'utf8').match(/<thead><tr>(.*?)<\/tr><\/thead>/u)[1];
    const headings = [...header.matchAll(/<th(?:\s[^>]*)?>(.*?)<\/th>/gu)].map(match => match[1]);
    assert.deepEqual(headings, ['Cell · 主地址空间', '从设备接口', '基地址名称', '偏移地址', '范围', '最高地址', '']);
    const mapped = rows[1], unmapped = rows[3];
    const values = row => row.children.map(cell => cell.children[0]?.value || cell.children[0]?.textContent || cell.textContent);
    assert.deepEqual(values(mapped), ['/gpio', '/gpio/S_AXI', 'SEG_gpio_Reg', '0x40010000', '0x00010000', '0x4001_FFFF', '']);
    assert.deepEqual(values(unmapped), ['/timer', '/timer/S_AXI', 'Reg', '—', '64K', '—', '映射…']);
    assert.equal(mapped.children.length, headings.length);
    assert.equal(unmapped.children.length, headings.length);
    const offset = mapped.children[3].children[0]; offset.value = '0x40020000'; offset.onchange();
    assert.equal(messages.at(-1).action, 'address-edit');
    assert.equal(messages.at(-1).offset, '0x40020000');
    assert.equal(messages.at(-1).range, '0x00010000');
    assert.equal(messages.at(-1).segment, '/S_AXI/SEG_gpio_Reg');
});
