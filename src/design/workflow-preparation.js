'use strict';
const files = require('./workflow-files');
const contract = require('./workflow-contract');
const { fail } = require('../agent/protocol');
const revision = (ctx, module) => contract.hash({ plan: module.verificationPlan, requirements: ctx.plan.requirements.filter(item => module.requirements.includes(item.id)), interfaces: ctx.plan.interfaces, clocks: ctx.plan.clocks, resets: ctx.plan.resets, interfaceVersion: module.interfaceVersion });
async function current(ctx, module, item) {
    return Boolean(item.preparation && item.preparation.revision === revision(ctx, module) && await files.unchanged(ctx.root, item.preparation.inputs) && await files.artifactCurrent(ctx.root, item.preparation.report));
}
async function mutate(action, input, ctx, module, item, actor) {
    if (!module.verificationPlan) fail('INVALID_ARGUMENT', '验证准备需要 verificationPlan');
    if (action === 'claim') {
        if (item.preparationClaim) fail('TASK_CLAIMED', '验证准备已被领取', { owner: item.preparationClaim.actor });
        if (!module.verificationPlan.sources.length) fail('INVALID_ARGUMENT', '验证准备需要 sources');
        const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
        const designSources = new Set(ctx.plan.modules.flatMap(item => item.sources).map(key));
        if (module.verificationPlan.sources.some(file => designSources.has(key(file)))) fail('INVALID_ARGUMENT', '验证准备输入不能与 DUT 源码重叠');
        item.preparationClaim = { actor, role: 'verification-plan', token: files.randomUUID() };
    } else if (action === 'submit') {
        if (!item.preparationClaim || item.preparationClaim.actor !== actor || item.preparationClaim.token !== input.token) fail('CLAIM_INVALID', '验证准备领取令牌或负责人不匹配');
        item.preparation = { revision: revision(ctx, module), inputs: await files.snapshot(ctx.root, module.verificationPlan.sources), report: await files.fingerprint(ctx.root, contract.relative(input.evidence, '验证计划说明')) };
        item.preparationActor = actor; delete item.preparationClaim;
    } else if (action === 'return') {
        contract.text(input.reason, '--reason'); delete item.preparationClaim; delete item.preparation;
    } else fail('INVALID_ARGUMENT', '验证准备支持 claim/submit/return');
}
module.exports = { current, mutate };
