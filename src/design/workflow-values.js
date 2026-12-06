'use strict';
const { fail } = require('../agent/protocol');
const text = (value, label, max = 4096) => { if (typeof value !== 'string' || !value.trim() || value.length > max) fail('INVALID_ARGUMENT', label + ' 必须是非空文本（≤' + max + '字符）'); return value.trim(); };
const id = (value, label) => { if (typeof value !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(value) || !/^[-A-Za-z0-9_.:]{1,128}$/.test(value)) fail('INVALID_ARGUMENT', label + ' 不是有效稳定标识'); return value; };
function list(value, label, max = 256) { if (!Array.isArray(value) || value.length > max) fail('INVALID_ARGUMENT', label + ' 必须为数组（≤' + max + '）'); return value; }
function relative(value, label) { text(value, label, 1024); if (value.includes('\\') || value.includes('\0') || value.startsWith('/') || value.includes(':') || value.split('/').some(part => !part || part === '.' || part === '..') || value.split('/').some(part => part.toLowerCase() === '.git' || /[. ]$/.test(part))) fail('INVALID_PATH', label + ' 必须是工作区内的相对文件路径'); return value; }
module.exports = { text, id, list, relative };
