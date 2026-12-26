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

test('群聊 @点名功能 + 中途拉人/换模型/移出成员', async (t) => {
  const { store, runner, orchestrator } = await tempHarness(t, { delayMs: 10 });
  const created = await orchestrator.createRoom({
    idea: '群聊 @ 与中途换阵容测试',
    presetId: 'group-chat',
    chatRounds: 1,
    models: ['deepseek-v4.1-flash', 'kimi-k3-1'],
    participants: [
      { agentId: 'p1', model: 'deepseek-v4.1-flash', label: '林舟', chatAlias: '林舟', badge: '研发', persona: '关注交付' },
      { agentId: 'p2', model: 'kimi-k3-1', label: '苏禾', chatAlias: '苏禾', badge: '产品', persona: '关注体验' },
    ],
  });
  await waitForStatus(store, created.id, 'chat_paused');

  // 1. 中途拉入新成员 + 切换成员底层模型 + 切换纪要模型
  const afterAdd = await orchestrator.updateRoster(created.id, {
    addParticipant: { model: 'hy4std', label: '陈默', badge: '反共识', persona: '挑刺' },
    updateParticipant: { agentId: 'p1', model: 'glm-5.4' },
    arbiterModel: 'hy4std',
  });
  assert.equal(afterAdd.participants.length, 3);
  assert.equal(afterAdd.participants[0].model, 'glm-5.4');
  assert.equal(afterAdd.arbiterModel, 'hy4std');
  assert.ok(afterAdd.chat.messages.some((m) => m.role === 'system' && m.content.includes('加入讨论')));

  // 2. 暂停状态下 @苏禾，应自动唤醒苏禾立即回应且 prompt 带点名提醒
  const callsBeforeMention = runner.stats.calls.length;
  const afterMention = await orchestrator.postChatMessage(created.id, {
    content: '@苏禾 请从用户体验角度再评估一下切换成本',
  });
  assert.equal(afterMention.chat.messages.at(-1).mentions.length, 1);
  assert.equal(afterMention.chat.messages.at(-1).mentions[0].agentId, 'p2');

  const afterWake = await waitForStatus(store, created.id, 'chat_paused');
  assert.equal(runner.stats.calls.length, callsBeforeMention + 1, '应自动唤醒被 @ 的成员回应 1 轮');
  const wakeCall = runner.stats.calls[callsBeforeMention];
  assert.equal(wakeCall.model, 'kimi-k3-1');
  assert.ok(wakeCall.prompt.includes('点名提醒') && wakeCall.prompt.includes('苏禾'));
  assert.equal(afterWake.chat.messages.at(-1).agentId, 'p2');

  // 3. 移出一名成员
  const afterRemove = await orchestrator.updateRoster(created.id, { removeAgentId: 'p1' });
  assert.equal(afterRemove.participants.length, 2);
});

test('深度碰撞中途调整二轮模型池、裁决模型，并追加模型补答第 1 轮', async (t) => {
  const { store, orchestrator } = await tempHarness(t, { delayMs: 10 });
  const created = await orchestrator.createRoom({
    idea: '深度碰撞中途换阵容与补答第 1 轮',
    presetId: 'scheme-b',
    dualBlindHost: false,
    models: ['deepseek-v4.1-flash', 'hy4std'],
  });
  await waitForStatus(store, created.id, 'awaiting_prune');

  const updated = await orchestrator.updateRoster(created.id, {
    crossModels: ['deepseek-v4.1-flash', 'hy4std', 'kimi-k3-1'],
    arbiterModel: 'glm-5.4',
  });
  assert.deepEqual(updated.crossModels.sort(), ['deepseek-v4.1-flash', 'hy4std', 'kimi-k3-1'].sort());
  assert.equal(updated.arbiterModel, 'glm-5.4');

  await orchestrator.appendRound1Model(created.id, { model: 'kimi-k3-1' });
  const reSummarized = await waitForStatus(store, created.id, 'awaiting_prune');
  assert.ok(reSummarized.round1.nodes['kimi-k3-1'], '追加的新模型应写入第 1 轮节点');
  assert.equal(reSummarized.round1.nodes['kimi-k3-1'].status, 'done');

  // 中途更换主持人并触发重新汇总
  await orchestrator.updateRoster(created.id, { hostModel: 'glm-5.4' });
  await orchestrator.resummarizeRound1(created.id);
  const afterResum = await waitForStatus(store, created.id, 'awaiting_prune');
  assert.equal(afterResum.hostModel, 'glm-5.4');
});

test('v0.4 架构优化：ctx.llm 进程内流式直调 + 群聊滑动窗口 + Prefix Cache 前缀排序', async () => {
  const { createDshRunner } = await import('../src/dsh-runner.mjs');
  const { formatChatHistory, buildChatTurnPrompt } = await import('../src/prompts.mjs');
  const { builtinPreset } = await import('../src/presets.mjs');

  // 1. 进程内 ctx.llm 流式直调（零子进程冷启动）
  const deltas = [];
  const mockCtx = {
    get(key) {
      if (key !== 'llm') return null;
      return {
        async prepareCall({ provider, model }) {
          return {
            config: { provider, model },
            async *stream() {
              yield { type: 'reasoning-delta', text: '思考中' };
              yield { type: 'text-delta', text: '{"replyTo":null,' };
              yield { type: 'text-delta', text: '"stance":"新视角","content":"直调成功"}' };
              yield { type: 'finish', usage: { inputTokens: 120, outputTokens: 35, totalTokens: 155 } };
            },
          };
        },
      };
    },
  };
  const runner = createDshRunner({ ctx: mockCtx });
  const res = await runner.run({
    model: 'deepseek-v4.1-flash',
    prompt: '测试进程内直调',
    onEvent: (ev) => { if (ev.type === 'text') deltas.push(ev.text); },
  });
  assert.equal(res.inProcess, true);
  assert.equal(deltas.length, 2);
  assert.ok(res.text.includes('直调成功'));
  assert.equal(res.usage.totalTokens, 155);

  // 2. 群聊滑动窗口：保留全部人类发言 + 最近 N 条完整原文，早期 AI 发言折叠
  const msgs = [
    { id: 'm1', role: 'agent', chatAlias: '林舟', stance: '观点', content: '第一条很长的早期发言内容'.repeat(8) },
    { id: 'm2', role: 'human', stance: '定性引导', content: '人类群主的早期关键约束必须完整保留！' },
    ...Array.from({ length: 11 }, (_, idx) => ({
      id: `m${idx + 3}`, role: 'agent', chatAlias: '苏禾', stance: '补充', content: `第 ${idx + 3} 条讨论内容`,
    })),
  ];
  const history = formatChatHistory(msgs, { windowSize: 10 });
  assert.ok(history.includes('早期讨论要点折叠'), '超过窗口应折叠早期发言');
  assert.ok(history.includes('人类群主的早期关键约束必须完整保留！'), '早期人类群主引导必须完整保留');
  assert.ok(history.includes('[m13]'), '近期发言应完整保留');

  // 3. Prefix Cache 顺序：讨论议题与历史记录必须位于动态 personaBlock 之前
  const prompt = buildChatTurnPrompt(builtinPreset('group-chat'), {
    topic: '测试缓存前缀',
    messages: msgs.slice(-2),
    participant: { chatAlias: '林舟', label: '林舟', badge: '研发', persona: '关注性能' },
    isFirst: false,
  });
  assert.ok(prompt.indexOf('关注性能') > 0, '动态人设应出现在 prompt 中');
  assert.ok(prompt.indexOf('<讨论议题>') < prompt.indexOf('关注性能'), '共享议题前缀应位于动态人设之前');
  assert.ok(prompt.indexOf('<目前群聊记录') < prompt.indexOf('关注性能'), '共享聊天记录前缀应位于动态人设之前');

  // 4. 深度碰撞 Round1/Round2 Prefix Cache 顺序 + 空 <此前公开输出> 自动剔除
  const { buildNodePrompt } = await import('../src/prompts.mjs');
  const schemeB = builtinPreset('scheme-b');
  const r1Prompt = buildNodePrompt({
    preset: schemeB, roundKey: 'round1', topic: '硬件 PM 转型决策',
    participant: { label: '挑刺者', badge: '风控', persona: '专找隐性风险' },
  });
  assert.ok(r1Prompt.indexOf('<原始议题>') < r1Prompt.indexOf('专找隐性风险'), 'Round1 共享议题应位于动态人设之前');
  const r2Prompt = buildNodePrompt({
    preset: schemeB, roundKey: 'round2', topic: '硬件 PM 转型决策', constraints: '时间 3 个月',
    seeds: [{ id: 'G1', statement: '保留核心优势', coreLogic: '影像壁垒', premise: '有业务承接' }],
    participant: { label: '挑刺者', badge: '风控', persona: '专找隐性风险' },
    prior: '',
  });
  assert.ok(r2Prompt.indexOf('<剪枝后保留的种子') < r2Prompt.indexOf('专找隐性风险'), 'Round2 共享种子应位于动态人设之前');
  assert.ok(!r2Prompt.includes('<此前公开输出'), '并行模式下空的 <此前公开输出> 块应自动剔除');
});

test('v0.4.2 回归：群聊运行中随时秒暂停 + JSON 尾随逗号容错', async (t) => {
  const { extractJson } = await import('../src/parse.mjs');
  const trailingComma = `{\n  "replyTo": "m6",\n  "stance": "补充",\n  "content": "信息位置是弹药，外部出价才是枪。",\n}`;
  const parsed = extractJson(trailingComma);
  assert.equal(parsed?.replyTo, 'm6');
  assert.equal(parsed?.stance, '补充');
  assert.equal(parsed?.content, '信息位置是弹药，外部出价才是枪。');

  const { store, orchestrator } = await tempHarness(t, { delayMs: 250 });
  const created = await orchestrator.createRoom({
    idea: '群聊运行中立即暂停回归测试',
    presetId: 'group-chat',
    chatRounds: 2,
    models: ['deepseek-v4.1-flash', 'kimi-k3-1'],
  });
  await new Promise((r) => setTimeout(r, 30));
  // 正在运行中立即暂停，绝不能报 409 锁冲突，也不应写入“发言失败”错误消息
  const paused = await orchestrator.controlChat(created.id, { action: 'pause' });
  assert.equal(paused.status, 'chat_paused');
  assert.equal(paused.chat.paused, true);
  await new Promise((r) => setTimeout(r, 80));
  const latest = await store.loadRoom(created.id);
  const sysErrs = (latest.chat?.messages || []).filter((m) => m.role === 'system' && String(m.content || '').includes('发言失败'));
  assert.equal(sysErrs.length, 0, '主动暂停不应写入发言失败报错');
});

test('v0.4.3 深度碰撞推进策略：免确认直通 / 倒计时自动推进 / 取消倒计时与运行中切换', async (t) => {
  // 1. 免确认直通 (auto)：第 1 轮汇总完直接跑完第 2 轮并停在 awaiting_decision
  const { store, orchestrator } = await tempHarness(t, { delayMs: 5 });
  const autoRoom = await orchestrator.createRoom({
    idea: '免确认直通自动跑完两轮测试',
    presetId: 'scheme-b',
    dualBlindHost: false,
    pruneGateMode: 'auto',
    models: ['deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'],
  });
  const doneAuto = await waitForStatus(store, autoRoom.id, 'awaiting_decision', 5000);
  assert.equal(doneAuto.status, 'awaiting_decision', 'auto 模式应免确认自动推进到最终审阅包');
  assert.equal(doneAuto.round2.status, 'complete');

  // 2. 倒计时自动推进 (countdown)：先停在 awaiting_prune 并带 autoAdvanceAt，1s 后自动进入第 2 轮
  const cdRoom = await orchestrator.createRoom({
    idea: '倒计时自动推进测试',
    presetId: 'scheme-b',
    dualBlindHost: false,
    pruneGateMode: 'countdown',
    pruneCountdownSec: 1,
    models: ['deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'],
  });
  const atPrune = await waitForStatus(store, cdRoom.id, 'awaiting_prune', 5000);
  assert.ok(atPrune.autoAdvanceAt > Date.now() - 500, '倒计时模式应设置 autoAdvanceAt');
  const doneCd = await waitForStatus(store, cdRoom.id, 'awaiting_decision', 5000);
  assert.equal(doneCd.status, 'awaiting_decision', '倒计时到期后应自动推进到最终审阅包');

  // 3. 倒计时取消 (cancel) + 立即推进 (now)
  const cancelRoom = await orchestrator.createRoom({
    idea: '倒计时取消与立即推进测试',
    presetId: 'scheme-b',
    dualBlindHost: false,
    pruneGateMode: 'countdown',
    pruneCountdownSec: 5,
    models: ['deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'],
  });
  const waiting = await waitForStatus(store, cancelRoom.id, 'awaiting_prune', 5000);
  assert.ok(waiting.autoAdvanceAt, '进入审阅点 1 时应启动倒计时');
  const canceled = await orchestrator.controlAutoAdvance(cancelRoom.id, { action: 'cancel' });
  assert.equal(canceled.autoAdvanceAt, null);
  assert.equal(canceled.autoAdvancePaused, true);
  assert.equal(canceled.status, 'awaiting_prune');

  // 立即推进
  await orchestrator.controlAutoAdvance(cancelRoom.id, { action: 'now' });
  const doneNow = await waitForStatus(store, cancelRoom.id, 'awaiting_decision', 5000);
  assert.equal(doneNow.status, 'awaiting_decision', '点击立即推进应直接完成第 2 轮并生成审阅包');
});
