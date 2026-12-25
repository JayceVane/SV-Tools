'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { createNativeLoader } = require('../src/native-loader');
const native = createNativeLoader({ rootDir: path.join(__dirname, '..') }).load();

/** 完整原生管线：首轮格式化和幂等验证使用同一组选项。 */
function formatStable(source, options = {}) {
    const formatted = native.formatText(source, options);
    assert.equal(native.formatText(formatted, options), formatted, '二次格式化应保持不变');
    return formatted;
}

/** 只统计文件内部空行，首尾换行由输出合同约束。 */
function blankLineCount(source) {
    return source.trim().split('\n').filter(line => /^\s*$/.test(line)).length;
}

for (const inlineCompact of [true, false]) {
    test(`UTF-8 字符串与注释保真，inlineCompact=${inlineCompact}`, () => {
        const literal = '"中文 🚀, (if begin)  a=b"';
        const comment = '// 中文注释：end, begin';
        const source = `module demo;\ninitial $display(${literal}); ${comment}\nendmodule\n`;
        const formatted = formatStable(source, { inlineCompact });
        assert.ok(formatted.includes(literal), formatted);
        assert.ok(formatted.includes(comment), formatted);
    });
}

for (const indentStyle of ['1tbs', 'gnu']) {
    test(`注释中的控制关键字不能吞掉 begin，indentStyle=${indentStyle}`, () => {
        const source = 'module demo;\ninitial\n// if example\nbegin\n$display("ok");\nend\nendmodule\n';
        const formatted = formatStable(source, { indentStyle });
        assert.match(formatted, /\/\/ if example\n\s*begin\b/);
        assert.equal(formatted.match(/\bbegin\b/g)?.length, 1);
        assert.match(formatted, /\$display\("ok"\);/);
    });
}

test('转义引号、反斜杠、括号及逗号在字符串内原样保留', () => {
    const literal = String.raw`"中文, (a,b); \"end\" \\ // if"`;
    const source = `module demo;\ninitial $display(${literal}, mix(a, b));\nendmodule\n`;
    const formatted = formatStable(source);
    assert.ok(formatted.includes(literal), formatted);
    assert.equal(formatted.match(/mix\(a,\s*b\)/g)?.length, 1);
});

test('块注释的缩进、空行和伪语法原样保留', () => {
    const comment = '/* 中文 begin (x,y)\n  if fake\n\n    end */';
    const source = `module demo;\n${comment}\nlogic flag;\nendmodule\n`;
    const formatted = formatStable(source, { maxConsecutiveEmptyLines: 0 });
    assert.ok(formatted.includes(comment), formatted);
});

test('宏定义续行体和其行内空白原样保留', () => {
    const macro = '`define PAIR(a,b) { \\\n  a, b \\\n}\n';
    const source = `${macro}module demo;\nlogic [1:0] pair = \`PAIR(1,0);\nendmodule\n`;
    const formatted = formatStable(source);
    assert.ok(formatted.startsWith(macro), formatted);
    assert.match(formatted, /`PAIR\(1,\s*0\)/);
});

test('属性中的字符串保真，属性仍附着于声明', () => {
    const literal = '"中文, (x)  a=b"';
    const source = `module demo;\n(* keep = "true", note = ${literal} *) logic [1:0] data;\nendmodule\n`;
    const formatted = formatStable(source);
    assert.ok(formatted.includes(literal), formatted);
    assert.match(formatted, /\*\)\s+logic\s+\[1:0\]\s+data\s*;/);
});

test('pragma protect 加密区逐行原样透传，并统一输入行尾', () => {
    const protectedRegion = [
        '`pragma protect begin_protected',
        '`pragma protect key_keyowner = "中文 owner"',
        '`pragma protect data_block',
        '  AbCd+/0123456789==  ',
        '',
        '`pragma protect end_protected',
        ''
    ].join('\n');
    const source = `module before; endmodule\n${protectedRegion}module after; endmodule\n`;
    const formatted = formatStable(source.replace(/\n/g, '\r\n'));
    assert.ok(formatted.includes(protectedRegion), formatted);
    assert.equal(formatted.includes('\r'), false);
    assert.match(formatted, /module before;[\s\S]*endmodule/);
    assert.match(formatted, /module after;[\s\S]*endmodule/);
});

for (const escapedName of [String.raw`\data.if[0]`, String.raw`\data.if(0){end}`]) {
    test(`escaped identifier 标点和关键字保持单个标识符：${escapedName}`, () => {
        const source = `module demo;\nwire ${escapedName} ;\nassign ${escapedName} = 1'b0;\nendmodule\n`;
        const formatted = formatStable(source);
        assert.equal(formatted.split(escapedName).length - 1, 2);
        for (const followingText of formatted.split(escapedName).slice(1)) {
            assert.match(followingText, /^\s/, 'escaped identifier 的每次出现都必须有终止空白');
        }
        assert.equal(formatted.replace(/\s/g, ''), source.replace(/\s/g, ''), formatted);
        assert.ok(formatted.endsWith('endmodule\n'), formatted);
    });
}

for (const maxConsecutiveEmptyLines of [-1, 0, 1]) {
    test(`跨行赋值遵守空行上限，blankCompact=false，max=${maxConsecutiveEmptyLines}`, () => {
        const source = 'module demo;\nassign x = a +\n\n\n    b;\nendmodule\n';
        const formatted = formatStable(source, { blankCompact: false, maxConsecutiveEmptyLines });
        const expectedCount = maxConsecutiveEmptyLines < 0 ? 2 : maxConsecutiveEmptyLines;
        assert.equal(blankLineCount(formatted), expectedCount, formatted);
        assert.match(formatted, /a\s*\+[\s\S]*b\s*;/);
    });
}

test('max=-1 禁用全部空行处理，即使 blankCompact=true', () => {
    const source = 'module demo;\ninitial begin\n$display("a");\n\n\n$display("b");\nend\nendmodule\n';
    const formatted = formatStable(source, { blankCompact: true, maxConsecutiveEmptyLines: -1 });
    assert.equal(blankLineCount(formatted), 2, formatted);
});

test('blankCompact=false 不给无空行输入增加空行', () => {
    const source = 'module demo;\nlogic a;\ninitial begin\na = 0;\nend\nalways @(a) begin\na = !a;\nend\nendmodule\n';
    const formatted = formatStable(source, { blankCompact: false, maxConsecutiveEmptyLines: 1 });
    assert.equal(blankLineCount(formatted), 0, formatted);
});

test('inlineCompact=false 保留语句内部的水平空白', () => {
    const source = 'module demo;\ninitial $display(" a=b  c ",    value);\nendmodule\n';
    const formatted = formatStable(source, { inlineCompact: false });
    assert.ok(formatted.includes('$display(" a=b  c ",    value);'), formatted);
});

const structuralSource = [
    'module demo(input logic clk, input logic rst, output logic q);',
    'logic [3:0] count;',
    'always @(posedge clk) begin',
    'if (rst) begin',
    'count <= 0;',
    'q <= 0;',
    'end else begin',
    'count <= count + 1;',
    'q <= count[0];',
    'end',
    'end',
    'endmodule',
    ''
].join('\n');

for (const indentStyle of ['1tbs', 'gnu']) {
    for (const useTab of [false, true]) {
        test(`结构 token 保真和幂等，style=${indentStyle}，tabs=${useTab}`, () => {
            const formatted = formatStable(structuralSource, { indentStyle, useTab, blankCompact: false });
            assert.equal(formatted.replace(/\s/g, ''), structuralSource.replace(/\s/g, ''));
            if (useTab) assert.match(formatted, /^\t+logic\b/m);
            assert.ok(formatted.endsWith('\n'));
            assert.equal(formatted.endsWith('\n\n'), false);
        });
    }
}

for (const [name, source, literal] of [
    ['module 参数表', 'module demo #(parameter string LABEL = "中文, (x)", parameter int SIZE = calc(2, 3)) (input logic a, output logic z);\nendmodule\n', '"中文, (x)"'],
    ['task 参数表', 'module demo;\ntask automatic run(input string message = "中文, (x)", input int size = pick(1, 2));\n$display(message, size);\nendtask\nendmodule\n', '"中文, (x)"'],
    ['实例参数和端口绑定', 'module demo;\nchild #(.NAME("中文, (a,b)"), .WIDTH(calc(1, 2))) u_child(\n.data({a, fnc(b,c)}),\n.valid(gate(a,b))\n);\nendmodule\n', '"中文, (a,b)"']
]) {
    test(`${name}中的嵌套括号和字符串逗号不分裂字段`, () => {
        const formatted = formatStable(source);
        assert.ok(formatted.includes(literal), formatted);
        assert.equal(formatted.replace(/\s/g, ''), source.replace(/\s/g, ''), formatted);
    });
}


const realDeclarations = 'logic real_short;\nlogic [7:0] real_longer;\n';
const realAssignments = 'assign a=signal;\nassign longname=signal;\n';

test('具名 generate 分支中的连续赋值保持多维下标贴合信号名', () => {
    const source = [
        'module demo;',
        'wire [1:0][1:0] G;',
        'generate',
        'if (1) begin : gen_merge',
        "assign G[0][0] = 1'b1;",
        'end',
        'else begin : gen_keep',
        "assign G[0][0] = 1'b0;",
        "assign G[0][1] = 1'b1;",
        'end',
        'endgenerate',
        'endmodule',
        ''
    ].join('\n');

    const formatted = formatStable(source);
    assert.match(formatted, /else begin : gen_keep\n[ \t]+assign G\[0\]\[0\] = 1'b0;/u);
    assert.equal(formatStable(source.replace("assign G[0][0] = 1'b0;", "assign G [0][0] = 1'b0;")), formatted);
});

/** 验证真实声明仍排齐名称列，保护词法区域不能使整个声明组跳过布局。 */
function assertRealDeclarationAlignment(formatted) {
    const lines = formatted.split('\n');
    const shorter = lines.find(line => /^\s*logic\b/.test(line) && line.includes('real_short'));
    const longer = lines.find(line => /^\s*logic\b/.test(line) && line.includes('real_longer'));
    assert.ok(shorter && longer, formatted);
    assert.equal(shorter.indexOf('real_short'), longer.indexOf('real_longer'), formatted);
}

/** 验证真实赋值仍排齐等号列，原文保护只作用于非代码区域。 */
function assertRealAssignmentAlignment(formatted) {
    const lines = formatted.split('\n');
    const shorter = lines.find(line => /^\s*assign\s+a\s*=/.test(line));
    const longer = lines.find(line => /^\s*assign\s+longname\s*=/.test(line));
    assert.ok(shorter && longer, formatted);
    assert.equal(shorter.indexOf('='), longer.indexOf('='), formatted);
}

for (const literal of ['"a;b"', '"a,b"', '"a  b"']) {
    test(`声明字符串${literal}保持原文，相邻声明正常对齐`, () => {
        const source = `module demo;\nstring s=${literal};\nstring longname="tail";\n${realDeclarations}endmodule\n`;
        const formatted = formatStable(source);
        assert.ok(formatted.includes(literal), formatted);
        assert.equal(formatted.replace(/\s/g, ''), source.replace(/\s/g, ''), formatted);
        const lines = formatted.split('\n');
        const shorter = lines.find(line => /^\s*string\s+s\s*=/.test(line));
        const longer = lines.find(line => /^\s*string\s+longname\s*=/.test(line));
        assert.ok(shorter && longer, formatted);
        assert.equal(shorter.indexOf('='), longer.indexOf('='), formatted);
        assertRealDeclarationAlignment(formatted);
    });
}

test('跨行赋值中的字符串双空格保真，相邻真实赋值正常对齐', () => {
    const source = `module demo;\nassign x = cond ?\n f("a  b") +\n c : d;\n${realAssignments}endmodule\n`;
    const formatted = formatStable(source);
    assert.ok(formatted.includes('"a  b"'), formatted);
    assert.equal(formatted.replace(/\s/g, ''), source.replace(/\s/g, ''), formatted);
    assertRealAssignmentAlignment(formatted);
});

test('块注释中的伪声明和赋值保持原文，邻接代码仍对齐', () => {
    const comment = '/* 中文原文\nwire a;\nwire [7:0] longname;\na=1;\nlongname=2;\n*/';
    const source = `module demo;\n${comment}\n${realDeclarations}${realAssignments}endmodule\n`;
    const formatted = formatStable(source);
    assert.ok(formatted.includes(comment), formatted);
    assertRealDeclarationAlignment(formatted);
    assertRealAssignmentAlignment(formatted);
});

test('宏定义续行中的赋值保持原文，宏后的代码仍对齐', () => {
    const macro = '`define APPLY(x) \\\n  a=x; \\\n  longname=x;\n';
    const source = `${macro}module demo;\n${realDeclarations}${realAssignments}endmodule\n`;
    const formatted = formatStable(source);
    assert.ok(formatted.startsWith(macro), formatted);
    assertRealDeclarationAlignment(formatted);
    assertRealAssignmentAlignment(formatted);
});



test('宏续行的 begin 不影响真实声明间空行，宏保真且声明仍对齐', () => {
    const macro = '`define OPEN \\\n begin \\\n a=1;\n';
    const source = `${macro}module demo;\nlogic [3:0] low;\nlogic a;\n\nlogic wider;\nlogic [7:0] high;\nendmodule\n`;
    const formatted = formatStable(source);
    assert.ok(formatted.startsWith(macro), formatted);
    assert.match(formatted, /logic\s+a[^\n]*;\n\n[ \t]*logic\s+wider/);
    const lines = formatted.split('\n');
    const a = lines.find(line => /^\s*logic\s+a\s*;$/.test(line));
    const low = lines.find(line => /^\s*logic\s+\[3:0\]\s+low\s*;$/.test(line));
    const wider = lines.find(line => /^\s*logic\s+wider\s*;$/.test(line));
    const high = lines.find(line => /^\s*logic\s+\[7:0\]\s+high\s*;$/.test(line));
    assert.ok(a && low && wider && high, formatted);
    assert.equal(a.indexOf('a'), low.indexOf('low'), formatted);
    assert.equal(a.indexOf(';'), low.indexOf(';'), formatted);
    assert.equal(wider.indexOf('wider'), high.indexOf('high'), formatted);
    assert.equal(wider.indexOf(';'), high.indexOf(';'), formatted);
});

const alwaysEventHeaders = [
    ['用户 always 时钟块', 'always @(posedge   i_clk)', 'always @(posedge i_clk)'],
    ['always_ff 双边沿 or 列表', 'always_ff @(posedge   i_clk or  negedge   rst_n)', 'always_ff @(posedge i_clk or negedge rst_n)'],
    ['always 逗号事件列表', 'always @(posedge   i_clk ,   negedge   rst_n)', 'always @(posedge i_clk, negedge rst_n)'],
    ['always_ff 多层函数括号与 iff', 'always_ff @(posedge   get_clk(  select(i_clk , mux(a, b)) ) iff   enabled )', 'always_ff @(posedge get_clk(select(i_clk, mux(a, b))) iff enabled)'],
];
for (const [label, original, expected] of alwaysEventHeaders) {
    for (const inlineCompact of [true, false]) {
        test(label + '：inlineCompact=' + inlineCompact, () => {
            const source = 'module demo;\n' + original + ' begin\nq <= d;\nend\nendmodule\n';
            const formatted = formatStable(source, { inlineCompact });
            assert.ok(formatted.includes(inlineCompact ? expected : original), formatted);
        });
    }
}

test('always 事件头只紧凑代码，保护字符串、注释和转义标识符', () => {
    const literal = '"中文  (a,b); \\"保留\\""';
    const comment = '/* posedge  保留  (,) */';
    const escaped = '\\clk.name[0] ';
    const original = 'always_ff @(posedge   get_clk( ' + literal + ' ,  ' + escaped + ') ' + comment + ' or   negedge  rst_n)';
    const source = 'module demo;\n' + original + ' begin\nq <= d;\nend\nendmodule\n';
    const formatted = formatStable(source);
    assert.ok(formatted.includes('always_ff @(posedge get_clk('), formatted);
    assert.ok(formatted.includes(literal), formatted);
    assert.ok(formatted.includes(comment), formatted);
    assert.ok(formatted.includes(escaped), formatted);
    assert.ok(formatted.includes('or negedge rst_n)'), formatted);
    assert.ok(formatStable(source, { inlineCompact: false }).includes(original));
});

test('always 多行事件列表保留行形态并在各代码行紧凑', () => {
    const source = 'module demo;\nalways_ff @(\nposedge   get_clk(i_clk , nested(a, b)) or\nnegedge   rst_n\n) begin\nq <= d;\nend\nendmodule\n';
    const formatted = formatStable(source);
    assert.match(formatted, /always_ff @\(\n\s*posedge get_clk\(i_clk, nested\(a, b\)\) or\n\s*negedge rst_n\n\s*\)/);
});

test('注释与宏中的伪 always 头原样保留', () => {
    const comment = '// always @(posedge   i_clk) begin';
    const macro = '`define CLOCKED \\\n  always @(posedge   i_clk) begin \\\n    q <= d; end\n';
    const source = macro + 'module demo;\n' + comment + '\nlogic flag;\nendmodule\n';
    const formatted = formatStable(source);
    assert.ok(formatted.startsWith(macro), formatted);
    assert.ok(formatted.includes(comment), formatted);
});

const ifConditionHeader = "if (grant != ({{(WIDTH-1){1'b0}}  ,   1'b1}    << i))";
const compactIfConditionHeader = "if (grant != ({{(WIDTH-1){1'b0}}, 1'b1} << i))";
for (const inlineCompact of [true, false]) {
    for (const indentStyle of ['1tbs', 'gnu']) test(`if嵌套拼接条件紧凑：inline=${inlineCompact}，style=${indentStyle}`, () => {
        const original = 'task automatic check(input logic [WIDTH-1:0] req, input logic [WIDTH-1:0] grant);\n'
            + 'int i = 0;\nfor(i = 0; i < WIDTH; i = i + 1) begin\nif (req[i]) break;\nend\n'
            + ifConditionHeader + ' begin\nerr_cnt = err_cnt + 1;\n'
            + '$error("Test failed at req = %b, grant = %b expected %b", req, grant, ({{(WIDTH-1){1\'b0}},1\'b1} << i));\nend\nendtask\n';
        // GNU配置直接提供其块布局；本合同独立验证条件紧凑和开关，不混入块样式转换。
        const source = indentStyle === 'gnu' ? original.replace(/ begin\n/g, '\nbegin\n') : original;
        const formatted = formatStable(source, { inlineCompact, indentStyle });
        assert.ok(formatted.includes(inlineCompact ? compactIfConditionHeader : ifConditionHeader), formatted);
        assert.equal(formatted.replace(/[ \t\r\n]/g, ''), source.replace(/[ \t\r\n]/g, ''));
    });
}

test('if条件中的字符串、块注释、转义标识符与宏体保持原文', () => {
    const literal = String.raw`"中文  if(a , b); \"保留\""`, comment = '/* if  保留  (,) */', escaped = '\\req.if[0] ';
    const macro = '`define READY \\\n  if (check( a  ,   b )) begin \\\n    q=1; end\n';
    const source = macro + 'module demo;\ninitial begin\nif (match( ' + literal + ' ,  ' + escaped + ') '
        + comment + ' &&   ready ) begin\nq=1;\nend\nend\nendmodule\n';
    const formatted = formatStable(source);
    assert.ok(formatted.includes('if (match('), formatted);
    assert.ok(formatted.includes('&& ready)'), formatted);
    for (const protectedText of [literal, comment, escaped, macro]) assert.ok(formatted.includes(protectedText), formatted);
    assert.equal(formatted.replace(/[ \t\r\n]/g, ''), source.replace(/[ \t\r\n]/g, ''));
});

test('多行if条件逐行紧凑且保留用户换行', () => {
    const source = 'module demo;\ninitial begin\nif (grant != (\n{{(WIDTH-1){1\'b0}}  ,   1\'b1}    << i\n)) begin\nq=1;\nend\nend\nendmodule\n';
    const formatted = formatStable(source);
    assert.match(formatted, /if \(grant != \(\n\s*\{\{\(WIDTH-1\)\{1'b0\}\}, 1'b1\} << i\n\s*\)\)/);
});

test('同一行的多个if和else if都能紧凑条件且不改重复拼接字符', () => {
    const source = 'module demo;\ninitial begin if (f( a  ,   b )) begin\nq=1;\nend else if (f( c  ,   d )) begin\nq=0;\nend\nend\nendmodule\n';
    const formatted = formatStable(source);
    assert.ok(formatted.includes('if (f(a, b))'), formatted);
    assert.ok(formatted.includes('else if (f(c, d))'), formatted);
    assert.equal(formatted.replace(/[ \t\r\n]/g, ''), source.replace(/[ \t\r\n]/g, ''));
});


const generatedProcessPrefix = 'generate\nalways @(posedge clk) begin\nq<=d;\nend\nassign delay=q;\n'
    + 'always @(posedge clk) begin\nq1<=q;\nif (!a && b) x<=1;\nelse if (x) x<=0;\nif(x) cnt<=cnt+1;\nend\nendgenerate\n';
const groupedInstance = '// ports group\nchild u_child (\n.a( short_sig ), // comment (ignored),\n.long_port( longer_sig )\n);\n';
const significant = source => source.replace(/[ \t\r\n]/g, '');
function bindingColumns(source) {
    return source.split(/\r?\n/).filter(line => /^\s*\.\w+\s*\(/.test(line)).map(line => line.indexOf('('));
}

test('generate 内多个过程结束后恢复例化布局，兼容换行、TAB及仅缩进开关', () => {
    for (const options of [{}, { useTab: true }, { indentStyle: 'gnu' }, { ignoreTick: false }, { reindentOnly: true }, { instAlignPort: false }]) {
        for (const newline of ['\n', '\r\n']) {
            const original = 'module demo;\n' + generatedProcessPrefix + groupedInstance + 'endmodule\n';
            const source = (options.indentStyle === 'gnu' ? original.replace(/ begin\n/g, '\nbegin\n') : original).replace(/\n/g, newline);
            const output = formatStable(source, options), columns = bindingColumns(output);
            assert.equal(significant(output), significant(source));
            assert.equal(columns.length, 2);
            assert.equal(columns[0] === columns[1], !options.reindentOnly && options.instAlignPort !== false, output);
            assert.ok(output.includes('// comment (ignored),'));
        }
    }
});

test('完整例化选区复用正文布局，参数字符串和分组注释保持原文', () => {
    const source = '// group\nchild #(.NAME("text, (value)"), .W(calc(1, 2))) u_child (\n.a( x ),\n.long_port( f(y, z) )\n);\n';
    for (const tabSize of [2, 4, 8]) {
        const output = native.alignCode(source, tabSize), columns = bindingColumns(output);
        assert.equal(significant(output), significant(source));
        assert.equal(native.alignCode(output, tabSize), output);
        assert.equal(columns.length, 2);
        assert.equal(columns[0], columns[1], output);
        assert.ok(output.startsWith('// group\n'));
        assert.ok(output.includes('"text, (value)"'));
    }
});

test('端口选区忽略分组注释识别类型，嵌套表达式与行尾括号保持', () => {
    const source = '// group (not code)\n/* .fake(value) */\n    .a( f(x, y) ), // comment (ignored),\n    .long_port( {a, b} )\n';
    const output = native.alignCode(source, 4), columns = bindingColumns(output);
    assert.equal(columns[0], columns[1], output);
    assert.equal(significant(output), significant(source));
    assert.equal(native.alignCode(output, 4), output);
    assert.ok(output.startsWith('// group (not code)\n/* .fake(value) */\n'));
    assert.ok(output.includes('// comment (ignored),'));
});

test('选区赋值对齐不使用不支持的前瞻，注释字符串中的等号不参与计算', () => {
    const source = 'a=1;\nlong_name += 2;\n// fake = preserved\n$display("a = b");\n';
    const output = native.alignCode(source, 4), lines = output.split('\n');
    assert.equal(lines[0].indexOf('='), lines[1].indexOf('+'), output);
    assert.equal(significant(output), significant(source));
    assert.equal(native.alignCode(output, 4), output);
    assert.ok(output.includes('// fake = preserved'));
    assert.ok(output.includes('$display("a = b");'));
});

const splitParameterInstance = `    cdc_1bit #(          .CDC_LEVEL (CDC_LEVEL)
        ) u_cdc_req2b_a (
        .i_clk   (i_clk  ), // input   i_clk
        .i_rst_n (i_rst_n), // input   i_rst_n
        .i_bit   (i_bit  ), // input   i_bit
        .o_bit   (o_bit  )  // output  o_bit
        );
`;

test('注释后的跨行参数实例复用完整头部定位，端口与结束括号正确对齐', () => {
    for (const options of [{}, { useTab: true }, { instAlignPort: false }, { paramOneLine: false }, { inlineCompact: false }]) {
        for (const newline of ['\n', '\r\n']) {
            for (const comment of ['// Signal declarations', '/* 参数实例 (ignored); */']) {
                const source = (`module demo;\nreg req;\n\n${comment}\n\n`
                    + splitParameterInstance + 'endmodule\n').replace(/\n/g, newline);
                const output = formatStable(source, options);
                const columns = bindingColumns(output.slice(output.indexOf('u_cdc_req2b_a')));
                assert.equal(significant(output), significant(source));
                assert.equal(columns.length, 4, output);
                assert.equal(columns[0] === columns[1], options.instAlignPort !== false, output);
                const indent = options.useTab ? '\t' : '    ';
                assert.ok(output.includes(`\n${indent});\nendmodule`), output);
                assert.ok(output.includes(comment), output);
            }
        }
    }
});

test('带分组注释的跨行参数实例选区与正文保持同样布局', () => {
    const source = '    // Signal declarations\n\n' + splitParameterInstance;
    const output = native.alignCode(source, 4), columns = bindingColumns(output);
    assert.equal(significant(output), significant(source));
    assert.equal(columns[0], columns[1], output);
    assert.equal(native.alignCode(output, 4), output);
    assert.match(output, /\n    \);\n$/);
});


test('模块头混合普通端口和接口端口时，尾逗号共享同一列', () => {
    const source = `module axis_afifo #(
    parameter DATA_WIDTH = 8  ,
    parameter DEPTH      = 128,
    parameter CDC_LEVEL  = 2  ,
    parameter HAS_TLAST  = 0
) (
    input  clk_m  ,
    input  rst_n_m,
    input  clk_s  ,
    input  rst_n_s,
    axis_if.master m      , // master port
    axis_if.slave s
);
endmodule
`;
    for (const alignComma of [true, false]) {
        const output = formatStable(source, { alignComma });
        const ports = output.split('\n').filter(line => /^\s+(?:input\b|axis_if\.)/.test(line));
        const commas = ports.slice(0, -1).map(line => line.indexOf(','));
        assert.equal(ports.length, 6, output);
        assert.ok(commas.every(column => column >= 0), output);
        assert.equal(new Set(commas).size === 1, alignComma, output);
        if (!alignComma) {
            assert.ok(ports.slice(0, -1).every(line => /\w,/.test(line)), output);
        }
        assert.match(ports[4], /\bm\s*, \/\/ master port$/);
        assert.match(ports[5], /axis_if\.slave s$/);
        assert.equal(significant(output), significant(source), output);
    }
});

const taskDefaultArguments = require('node:fs').readFileSync(path.join(__dirname, '../example/ex20_task_argument_defaults.sv'), 'utf8');

for (const options of [{}, { inlineCompact: false }, { alignComma: false }, { useTab: true }, { portNameGap: 1 }, { portNameGap: 4 }]) {
    test(`task形参默认值等号按列对齐并保持字符与幂等：${JSON.stringify(options)}`, () => {
        const output = formatStable(taskDefaultArguments, options);
        for (const task of output.split('endtask').slice(0, 2)) {
            const lines = task.split('\n').filter(line => /\b(?:tkeep|tstrb|tid|tdest|tuser|twakeup)\s*=/.test(line));
            assert.ok(lines.length >= 5, task);
            assert.equal(new Set(lines.map(line => line.indexOf('='))).size, 1, task);
        }
        assert.equal(significant(output), significant(taskDefaultArguments));
    });
}

test('function默认值对齐忽略注释字符串及括号内等号，未初始化长名称也参与列宽', () => {
    const source = `function automatic int sample (
input int required_argument,
input int x = (1 == 1) ? choose(2, 3) : 0, // comment = preserved
input string label = "a = b, )", /* 默认值 = 原样 */
input logic [3:0] flags [2] = '{4'b0000, 4'b1111}
);
return x;
endfunction
`;
    const output = formatStable(source), lines = output.split('\n');
    const values = lines.filter(line => /\b(?:x|label|flags)\b.*=/.test(line));
    assert.equal(values.length, 3, output);
    assert.equal(new Set(values.map(line => line.indexOf('='))).size, 1, output);
    const required = lines.find(line => line.includes('required_argument'));
    assert.ok(values[0].indexOf('=') > required.indexOf('required_argument') + 'required_argument'.length);
    assert.ok(output.includes('"a = b, )"'), output);
    assert.ok(output.includes('// comment = preserved'), output);
    assert.ok(output.includes('/* 默认值 = 原样 */'), output);
    assert.equal(significant(output), significant(source));
});

test('单行task默认值保持单行，reindentOnly不新增默认值列对齐', () => {
    const inline = 'task automatic t(input int short = 1, input int longer_name = 2); endtask\n';
    const output = formatStable(inline);
    assert.match(output, /task automatic t\(input int short = 1, input int longer_name = 2\);/);
    const reindented = formatStable(taskDefaultArguments, { reindentOnly: true });
    assert.match(reindented, /\btid = \{TID_W\{1'b0\}\}/);
    assert.equal(significant(reindented), significant(taskDefaultArguments));
});


test('task无方向声明的标量与向量共享名称列，portNameGap对最长位宽也生效', () => {
    for (const portNameGap of [1, 2, 4]) {
        const output = formatStable(taskDefaultArguments, { portNameGap });
        const task = output.slice(output.indexOf('task automatic m_send_with_wakeup'));
        const lines = task.split('\n').filter(line => /^\s*logic\b/.test(line));
        const columns = lines.map(line => /\b(tdata|tkeep|tstrb|tid|tdest|tuser|twakeup)\b/.exec(line).index);
        assert.equal(lines.length, 7, task);
        assert.equal(new Set(columns).size, 1, task);
        const vector = lines.find(line => line.includes('tkeep'));
        assert.equal(vector.indexOf('tkeep') - vector.indexOf(']') - 1, portNameGap, vector);
    }
});


test('声明组在 task/function/generate/property 等结构关键字前正常收尾对齐', () => {
    for (const suffix of ['task automatic init();\nendtask\n', 'function int value();\nreturn 0;\nendfunction\n', 'generate\nendgenerate\n', 'property ready_p;\n1;\nendproperty\n']) {
        const source = 'module demo;\nreg [3:0] id;\nreg wakeup;\n' + suffix + 'endmodule\n';
        const output = formatStable(source);
        assert.ok(output.includes('reg [3:0] id    ;\n    reg       wakeup;'), output);
        assert.equal(significant(output), significant(source));
    }
});

test('task 命名参数调用逐项列对齐，结束括号回到调用缩进且不误改其他调用', () => {
    const source = 'module demo;\ninitial begin\n    s.m_burst(\n        .tdata(data),\n        .tlast(last),\n        .tkeep(keep),\n        .tstrb(strb),\n        .tid(id  ),\n        .tdest(dest),\n        .tuser(user)\n        );\n    obj.call(\n        .short(f(a, b)),\n        .long_name({x, y}), // keep, comment\n        .z()\n        );\n    s.m_burst(.tdata(data), .tid(id));\n    foo(\n        a,\n        b\n        );\nend\nendmodule\n';
    for (const options of [{}, { useTab: true }, { instAlignPort: false }, { reindentOnly: true }, { alignComma: false }]) {
        const output = formatStable(source, options);
        assert.equal(significant(output), significant(source));
        const lines = output.split('\n').filter(line => /^\s*\.\w+\s*\(/.test(line));
        const columns = lines.map(line => line.indexOf('('));
        const aligned = !options.reindentOnly && options.instAlignPort !== false;
        assert.equal(lines.length, 10, output);
        assert.equal(new Set(columns.slice(0, 7)).size === 1, aligned, output);
        assert.equal(new Set(columns.slice(7)).size === 1, aligned, output);
        if (aligned) {
            const indent = options.useTab ? '\t\t' : '        ';
            assert.ok(output.includes('.tid  (id  ),'), output);
            assert.ok(output.includes('.short    (f(a, b)),'), output);
            assert.ok(output.includes('.long_name({x, y} ), // keep, comment'), output);
            assert.ok(output.includes(indent + ');'), output);
            assert.ok(output.includes('s.m_burst(.tdata(data), .tid(id));'), output);
        }
    }
});
