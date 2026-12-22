import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStore } from '../src/store.mjs';
import { createOrchestrator } from '../src/orchestrator.mjs';
import { createMockRunner, waitForStatus } from './helpers.mjs';
import { buildMarkdown } from '../src/export.mjs';
import { normalizeCustomPreset } from '../src/rule-schema.mjs';
import { BUILTIN_PRESETS } from '../src/presets.mjs';

async function tempHarness(t, mockOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'council-room-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir });
  await store.init();
  const runner = createMockRunner(mockOptions);
  const statuses = [];
  const orchestrator = createOrchestrator({
    runner,
    store,
    broadcast: (room) => statuses.push(room.status),
  });
  return { store, runner, orchestrator, statuses, dir };
}

test('方案 B 完整流程：真并发、盲写隔离、非原作者校验、审阅包与导出', async (t) => {
  const { store, runner, orchestrator } = await tempHarness(t, { delayMs: 35 });
  const created = await orchestrator.createRoom({
    idea: '预算有限、团队 3 人，应该优先做哪条 AI 知识库产品线？',
    presetId: 'scheme-b',
  });
  assert.equal(created.status, 'neutralizing');

  const paused = await waitForStatus(store, created.id, 'awaiting_prune');
  assert.match(paused.neutralTopic, /原始议题/);
  assert.equal(Object.keys(paused.round1.nodes).length, 6);
  assert.ok(Object.values(paused.round1.nodes).every((n) => n.status === 'done' && n.output && n.thinking));
  assert.equal(paused.round1.status, 'complete');
  assert.equal(paused.round1.summary.cards.length, 3);
  assert.equal(paused.round1.summary.usedFallback, false);
  assert.equal(paused.round1.summary.cards.find((c) => c.id === 'C1').kind, 'consensus');
  assert.equal(paused.round1.summary.cards.find((c) => c.id === 'G1').kind, 'unique');

  // 首轮所有 blind-write prompt 完全一致，且并发到达峰值 6
  const round1Calls = runner.stats.calls.filter((c) => c.prompt.includes('盲写隔离轮'));
  assert.equal(round1Calls.length, 6);
  assert.equal(new Set(round1Calls.map((c) => c.prompt)).size, 1);
  assert.equal(runner.stats.maxActive, 6);
  const spread = Math.max(...round1Calls.map((c) => c.at)) - Math.min(...round1Calls.map((c) => c.at));
  assert.ok(spread < 200, `round 1 calls should start together, spread=${spread}ms`);

  const kept = ['C1', 'G1'];
  const decisions = Object.fromEntries(
    paused.round1.summary.cards.map((card) => [card.id, {
      status: kept.includes(card.id) ? 'keep' : 'drop',
      note: card.id === 'G1' ? '值得下注' : '',
    }]),
  );
  const afterPrune = await orchestrator.submitPrune(created.id, {
    decisions,
    constraints: '三个月内上线，预算不超过 20 万',
    action: 'mutate',
  });
  assert.equal(afterPrune.status, 'assigning');

  const decided = await waitForStatus(store, created.id, 'awaiting_decision');
  assert.ok(decided.round2.assignments.length >= 3 && decided.round2.assignments.length <= 4);
  const selected = decided.round1.summary.cards.filter((c) => c.status === 'keep');
  assert.deepEqual(selected.map((c) => c.id).sort(), ['C1', 'G1']);

  for (const assignment of decided.round2.assignments) {
    assert.ok(assignment.seedIds.length > 0);
    assert.ok(assignment.role && assignment.task);
    for (const seedId of assignment.seedIds) {
      const seed = selected.find((c) => c.id === seedId);
      assert.ok(seed, `assignment references selected seed ${seedId}`);
      assert.ok(!seed.sources.includes(assignment.model), `${assignment.model} must not receive seed ${seedId}`);
      assert.ok(!seed.sources.includes(assignment.model), '非原作者约束被破坏');
    }
  }
  const covered = new Set(decided.round2.assignments.flatMap((a) => a.seedIds));
  assert.ok(covered.has('C1') && covered.has('G1'));
  assert.ok(decided.round2.warnings.some((w) => w.includes('不得交回原作者')));
  assert.ok(Object.values(decided.round2.nodes).every((n) => n.status === 'done'));

  // 第二轮节点 prompt 携带用户约束，且每个节点只拿到自己的种子
  for (const assignment of decided.round2.assignments) {
    const calls = runner.stats.calls.filter((c) => c.model === assignment.model
      && c.prompt.includes('交叉变异轮') && c.prompt.includes('三个月内上线'));
    assert.ok(calls.length >= 1);
  }

  const review = decided.review;
  assert.equal(review.status, 'complete');
  assert.ok(review.structured.tradeoffs.length >= 1);
  assert.ok(review.structured.options[0].mvp);
  assert.ok(review.structured.hostView.counterexample);

  const finished = await orchestrator.recordDecision(created.id, {
    decision: '先做窄切口 MVP，两周后按真实反馈复盘。',
    note: '保留渠道方案作为备选。',
  });
  assert.equal(finished.status, 'done');
  assert.equal(finished.finalDecision.decision, '先做窄切口 MVP，两周后按真实反馈复盘。');

  const markdown = buildMarkdown(finished);
  assert.match(markdown, /## 阶段 1/);
  assert.match(markdown, /## 审阅点 1 · 人工剪枝记录/);
  assert.match(markdown, /## 阶段 2/);
  assert.match(markdown, /## 审阅点 2 · 决策审阅包/);
  assert.match(markdown, /## 人工最终拍板/);
  assert.match(markdown, /先做窄切口 MVP/);
  assert.match(markdown, /三个月内上线/);
  assert.match(markdown, /值得下注/);
  assert.match(markdown, /gemini-4-hydrogen/);
  assert.match(markdown, /C1/);
});

test('主持输出不可解析时：规则兜底剪枝、兜底分配、审阅包保留原文', async (t) => {
  const { store, orchestrator } = await tempHarness(t, {
    delayMs: 15, summaryBroken: true, assignBroken: true, reviewBroken: true,
  });
  const created = await orchestrator.createRoom({
    idea: '轻量测试：给一个小团队选方向。',
    presetId: 'lite',
  });
  const paused = await waitForStatus(store, created.id, 'awaiting_prune');
  assert.equal(paused.round1.summary.usedFallback, true);
  assert.ok(paused.round1.summary.cards.length >= 4);
  assert.ok(paused.round1.summary.error);

  const cards = paused.round1.summary.cards;
  const decisions = Object.fromEntries(cards.map((card, i) => [card.id, { status: i < 2 ? 'keep' : 'drop' }]));
  await orchestrator.submitPrune(created.id, { decisions, constraints: '', action: 'mutate' });

  const decided = await waitForStatus(store, created.id, 'awaiting_decision');
  assert.equal(decided.round2.assignmentSource, 'fallback');
  assert.ok(decided.round2.assignmentError);
  assert.ok(decided.round2.assignments.length >= 1);
  for (const a of decided.round2.assignments) {
    for (const id of a.seedIds) {
      const seed = cards.find((c) => c.id === id);
      assert.ok(seed);
      assert.ok(!seed.sources.includes(a.model));
    }
  }
  assert.equal(decided.review.status, 'raw_only');
  assert.match(decided.review.raw, /自然语言/);
  const md = buildMarkdown(decided);
  assert.match(md, /审阅点 2 · 决策审阅包（主持人原文）/);
  assert.match(md, /自然语言/);
});

test('自定义规则：无人工暂停时自动连续到审阅包；禁用模型会被过滤', async (t) => {
  const { store, orchestrator } = await tempHarness(t, { delayMs: 12 });
  const custom = normalizeCustomPreset({
    name: '自动连续规则',
    models: ['gemini-4-hydrogen', 'deepseek-v4-pro', 'deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'],
    hostModel: 'deepseek-v4.1-flash',
    round1: { pauseAfter: false, order: 'parallel', visibility: 'isolated' },
    round2: { enabled: true, assignmentCount: 3, order: 'parallel', useRoles: true },
  });
  assert.ok(!custom.models.includes('deepseek-v4-pro'));
  assert.equal(custom.models.length, 4);
  await store.saveCustomPreset(custom);

  const created = await orchestrator.createRoom({ idea: '自动连续测试', presetId: custom.id });
  const decided = await waitForStatus(store, created.id, 'awaiting_decision');
  assert.ok(decided.round1.summary.cards.every((c) => c.status === 'keep'));
  assert.equal(decided.round2.assignments.length, 3);
  assert.equal(decided.review.status, 'complete');
});

test('内置规则只读，自定义规则可保存、更新、删除', async (t) => {
  const { store } = await tempHarness(t);
  const builtin = BUILTIN_PRESETS.find((p) => p.id === 'scheme-b');
  assert.ok(builtin);
  await store.deleteCustomPreset('scheme-b');
  assert.ok(!(await store.listPresets()).some((p) => p.id === 'scheme-b'));
  await store.restoreBuiltinPresets();
  assert.ok((await store.listPresets()).some((p) => p.id === 'scheme-b'));

  const preset = normalizeCustomPreset({
    name: '我的规则',
    models: ['gemini-4-hydrogen', 'glm-5.4'],
    hostModel: 'glm-5.4',
    round1: { order: 'groups', groups: [['gemini-4-hydrogen', 'glm-5.4']], visibility: 'all' },
    round2: { order: 'relay', relayOrder: ['glm-5.4', 'gemini-4-hydrogen'], assignmentCount: 4 },
  });
  assert.match(preset.id, /^custom-/);
  await store.saveCustomPreset(preset);
  let list = await store.listPresets();
  assert.ok(list.some((p) => p.id === preset.id && p.builtin === false));
  preset.name = '改名后的规则';
  await store.saveCustomPreset(preset);
  list = await store.listPresets();
  assert.equal(list.find((p) => p.id === preset.id).name, '改名后的规则');
  await store.deleteCustomPreset(preset.id);
  list = await store.listPresets();
  assert.ok(!list.some((p) => p.id === preset.id));
});

test('prune 状态保护与空剪枝校验', async (t) => {
  const { store, orchestrator } = await tempHarness(t, { delayMs: 25 });
  const created = await orchestrator.createRoom({ idea: '状态机保护测试', presetId: 'scheme-b' });
  const paused = await waitForStatus(store, created.id, 'awaiting_prune');
  const decisions = Object.fromEntries(paused.round1.summary.cards.map((c) => [c.id, { status: 'drop' }]));
  await assert.rejects(
    () => orchestrator.submitPrune(created.id, { decisions, constraints: '', action: 'mutate' }),
    (err) => err.status === 400,
  );
  // 状态仍是 awaiting_prune，可重新提交
  const ended = await orchestrator.submitPrune(created.id, { decisions, constraints: '', action: 'end' });
  assert.equal(ended.status, 'ended');
  await assert.rejects(
    () => orchestrator.submitPrune(created.id, { decisions, constraints: '', action: 'mutate' }),
    (err) => err.status === 409,
  );
});

test('轻量模式：首轮 4 个模型，交叉候选池补齐 6 个；全员共识交给未参与首轮的非原作者', async (t) => {
  const { store, orchestrator } = await tempHarness(t, { delayMs: 15 });
  const lite = await store.getPreset('lite');
  assert.deepEqual(lite.models, ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4']);
  assert.deepEqual(lite.round2.pool, ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'hy4std', 'kimi-k3-1', 'minimax-m4', 'glm-5.4']);

  const summaryJson = JSON.stringify({
    consensus: [{ id: 'C1', statement: '全员共识', sources: ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'], coreLogic: 'x', premise: 'y' }],
    unique: [{ id: 'D1', statement: 'DeepSeek 的异见', sources: ['deepseek-v4.1-flash'], coreLogic: 'x', premise: 'y' }],
  });
  const runner = createMockRunner({ delayMs: 15, summaryJson });
  const orch = createOrchestrator({ runner, store, broadcast: () => {} });
  const created = await orch.createRoom({ idea: '轻量模式全员共识测试', presetId: 'lite' });
  const paused = await waitForStatus(store, created.id, 'awaiting_prune');
  assert.deepEqual(paused.crossModels, ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'hy4std', 'kimi-k3-1', 'minimax-m4', 'glm-5.4']);
  assert.equal(paused.round1.summary.cards.length, 2);

  const decisions = { C1: { status: 'keep' }, D1: { status: 'drop' } };
  await orch.submitPrune(created.id, { decisions, constraints: '8 周内上线', action: 'mutate' });
  const decided = await waitForStatus(store, created.id, 'awaiting_decision');
  assert.ok(decided.round2.assignments.length >= 2);
  for (const a of decided.round2.assignments) {
    assert.ok(['hy4std', 'minimax-m4'].includes(a.model), `${a.model} 是 C1 作者，不应领取 C1`);
    assert.deepEqual(a.seedIds, ['C1']);
  }
  const coveredModels = new Set(decided.round2.assignments.map((a) => a.model));
  assert.ok(coveredModels.has('hy4std') || coveredModels.has('minimax-m4'));
  assert.deepEqual(decided.round2.uncoveredSeedIds, []);
  // 交叉候选池中的替补节点收到了真实调用；首轮 4 个作者没有被要求变异 C1
  const r2Calls = runner.stats.calls.filter((c) => c.prompt.includes('你正在参加一场多 Agent 同台头脑风暴的【交叉变异轮】') && c.prompt.includes('8 周内上线'));
  assert.ok(r2Calls.some((c) => ['hy4std', 'minimax-m4'].includes(c.model)));
  assert.ok(!r2Calls.some((c) => ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'].includes(c.model)));
});

test('被全部交叉候选节点署名的种子会被剪枝接口拒绝', async (t) => {
  const { store, orchestrator } = await tempHarness(t, { delayMs: 15 });
  const custom = normalizeCustomPreset({
    name: '只有 4 个候选',
    models: ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'],
    hostModel: 'deepseek-v4.1-flash',
    round1: { pauseAfter: true },
    round2: { enabled: true, assignmentCount: 3 },
  });
  assert.deepEqual(custom.round2.pool, ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4']);
  await store.saveCustomPreset(custom);
  const runner = createMockRunner({
    delayMs: 10,
    summaryJson: JSON.stringify({
      consensus: [{ id: 'C1', statement: '四人全署名', sources: ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'] }],
      unique: [],
    }),
  });
  const orch = createOrchestrator({ runner, store, broadcast: () => {} });
  const created = await orch.createRoom({ idea: '不可能分配测试', presetId: custom.id });
  const paused = await waitForStatus(store, created.id, 'awaiting_prune');
  await assert.rejects(
    () => orch.submitPrune(created.id, { decisions: { C1: { status: 'keep' } }, constraints: '', action: 'mutate' }),
    (err) => err.status === 400 && /覆盖了全部交叉候选节点/.test(err.message),
  );
  const after = await store.loadRoom(created.id);
  assert.equal(after.status, 'awaiting_prune');
  const ended = await orchestratorEnd(after, orch);
  assert.equal(ended.status, 'ended');
  async function orchestratorEnd(room, o) {
    return o.submitPrune(room.id, { decisions: { C1: { status: 'drop' } }, constraints: '', action: 'end' });
  }
});
