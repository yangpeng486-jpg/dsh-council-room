import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.mjs';
import { createOrchestrator } from '../src/orchestrator.mjs';
import { summarizeRoomUsage } from '../src/usage.mjs';
import { waitForStatus, createMockRunner } from './helpers.mjs';

async function tempHarness(t, runnerOpts = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'council-v2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir });
  await store.init();
  const runner = createMockRunner(runnerOpts);
  const orchestrator = createOrchestrator({ runner, store, broadcast: () => {} });
  return { store, runner, orchestrator };
}

test('双盲议题提炼 + 独立裁决模型 + Token 统计', async (t) => {
  const { store, runner, orchestrator } = await tempHarness(t, { delayMs: 10 });
  const created = await orchestrator.createRoom({
    idea: '双盲与独立裁决测试议题',
    presetId: 'lite',
    dualBlindHost: true,
    hostModel: 'deepseek-v4.1-flash',
    hostModelB: 'glm-5.4',
    arbiterModel: 'hy4std',
  });
  const paused = await waitForStatus(store, created.id, 'awaiting_prune');
  assert.ok(paused.neutralVersions?.a?.text, '主持人 A 应生成提炼版');
  assert.ok(paused.neutralVersions?.b?.text, '主持人 B 应生成提炼版');
  assert.equal(paused.arbiterModel, 'hy4std');
  const usage = summarizeRoomUsage(paused);
  assert.ok(usage.totalTokens > 0);
  assert.ok(usage.calls >= 6); // 双盲 A/B + 首轮4 + 汇总1

  // 三态开关：降级为并列呈现
  const cards = paused.round1.summary.cards;
  await orchestrator.submitPrune(created.id, {
    decisions: { [cards[0].id]: { status: 'keep' } },
    constraints: '并列展示测试',
    action: 'parallel',
  });
  const parallelRoom = await waitForStatus(store, created.id, 'awaiting_decision');
  assert.equal(parallelRoom.mutationMode, 'parallel');
  assert.equal(parallelRoom.round2.mode, 'parallel');
  const r2Calls = runner.stats.calls.filter((c) => c.prompt.includes('【交叉变异轮】'));
  assert.equal(r2Calls.length, 0, '并列呈现不应发起二轮变异调用');
});

test('同模型隔离多 Agent 模式支持相同基座模型多槽位与身份特性', async (t) => {
  const { store, runner, orchestrator } = await tempHarness(t, { delayMs: 10 });
  const created = await orchestrator.createRoom({
    idea: '同模型隔离多 Agent 对比测试',
    presetId: 'lite',
    diversityMode: 'same_model_agents',
    dualBlindHost: false,
    models: ['deepseek-v4.1-flash'],
    participants: [
      { agentId: 'deepseek-v4.1-flash#1', model: 'deepseek-v4.1-flash', label: '红队挑刺者', badge: '红队', persona: '专找隐含前提' },
      { agentId: 'deepseek-v4.1-flash#2', model: 'deepseek-v4.1-flash', label: '一线建造者', badge: '落地', persona: '只关心 MVP' },
    ],
  });
  const paused = await waitForStatus(store, created.id, 'awaiting_prune');
  const nodeKeys = Object.keys(paused.round1.nodes);
  assert.equal(nodeKeys.length, 2);
  assert.equal(paused.round1.nodes['deepseek-v4.1-flash#1'].label, '红队挑刺者');
  assert.equal(paused.round1.nodes['deepseek-v4.1-flash#2'].label, '一线建造者');
  const r1Calls = runner.stats.calls.filter((c) => c.prompt.includes('盲写隔离轮'));
  assert.equal(r1Calls.length, 2);
  assert.ok(r1Calls.some((c) => c.prompt.includes('专找隐含前提')));
  assert.ok(r1Calls.some((c) => c.prompt.includes('只关心 MVP')));
});

test('多轮实时群聊：串行发言、隐藏 AI 模型身份、人类引导插入、终止与纪要', async (t) => {
  const { store, runner, orchestrator } = await tempHarness(t, { delayMs: 10 });
  const created = await orchestrator.createRoom({
    idea: '该不该把聊天室做成 DSH 插件',
    presetId: 'group-chat',
    chatRounds: 1,
    models: ['deepseek-v4.1-flash', 'kimi-k3-1'],
    participants: [
      { agentId: 'deepseek-v4.1-flash', model: 'deepseek-v4.1-flash', label: '极客', badge: '技术', persona: '偏好原生插件' },
      { agentId: 'kimi-k3-1', model: 'kimi-k3-1', label: 'DeepSeek V4.1 Flash', badge: '', persona: '' },
    ],
  });
  const paused = await waitForStatus(store, created.id, 'chat_paused');
  assert.ok(paused.chat.messages.length >= 2);
  // 校验第二条发言的 prompt 里绝不泄露模型 ID 或模型名称
  const secondPrompt = runner.stats.calls[1]?.prompt || '';
  assert.ok(!secondPrompt.includes('deepseek-v4.1-flash'), '群聊上下文不应泄露模型 id');
  assert.ok(!secondPrompt.includes('kimi-k3-1'), '群聊上下文不应泄露模型 id');

  const afterHuman = await orchestrator.postChatMessage(created.id, {
    content: '先收敛：我们重点比较侧边栏入口与独立 Web 的维护成本。',
  });
  assert.equal(afterHuman.chat.messages.at(-1).role, 'human');

  // 测试手动终止
  const stopped = await orchestrator.stopRoom(created.id);
  assert.equal(stopped.status, 'ended');
});

test('群聊成员发言期间人类随时插话：不被覆盖、不撞 ID、下一位成员立即看到', async (t) => {
  const { store, runner, orchestrator } = await tempHarness(t, { delayMs: 80 });
  const created = await orchestrator.createRoom({
    idea: '群聊中途插话并发测试',
    presetId: 'group-chat',
    chatRounds: 1,
    models: ['deepseek-v4.1-flash', 'kimi-k3-1'],
  });
  // 等第一位成员进入生成中（delayMs=80ms）时，人类连续发送两条插话
  await new Promise((r) => setTimeout(r, 25));
  await Promise.all([
    orchestrator.postChatMessage(created.id, { content: '中途插话一：请先聚焦落地成本' }),
    orchestrator.postChatMessage(created.id, { content: '中途插话二：补充一个时间约束' }),
  ]);

  const paused = await waitForStatus(store, created.id, 'chat_paused');
  const humanMsgs = paused.chat.messages.filter((m) => m.role === 'human');
  const agentMsgs = paused.chat.messages.filter((m) => m.role === 'agent');
  assert.equal(humanMsgs.length, 2, '两条中途插话都应完整保留，不能被旧内存覆盖');
  assert.equal(agentMsgs.length, 2, '两位 AI 成员都应完成发言');

  const ids = paused.chat.messages.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length, '所有消息 ID 不应冲突');

  const secondPrompt = runner.stats.calls[1]?.prompt || '';
  assert.ok(secondPrompt.includes('中途插话一：请先聚焦落地成本'), '下一位成员应立即看到人类中途插话');
});
