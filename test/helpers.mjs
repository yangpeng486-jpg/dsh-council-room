import { createOrchestrator } from '../src/orchestrator.mjs';

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SUMMARY_JSON = JSON.stringify({
  consensus: [
    { id: 'C1', statement: '先做最小可验证的窄切口，再扩线', sources: ['gemini-4-hydrogen', 'deepseek-v4.1-flash'], coreLogic: '资源有限时，验证速度比覆盖面重要', premise: '团队能在一个月内拿到真实用户反馈' },
  ],
  unique: [
    { id: 'G1', statement: '从最反常识的用户场景切入', sources: ['gemini-4-hydrogen'], coreLogic: '反常识场景暴露真实需求', premise: '存在愿意付钱的极端用户' },
    { id: 'K1', statement: '用渠道杠杆替代产品功能扩张', sources: ['kimi-k3-1'], coreLogic: '渠道优势可以弥补产品短板', premise: '有一个可复用的分发渠道' },
  ],
});

const ASSIGN_JSON = JSON.stringify({
  // 故意包含两处违规：G1 交回原作者 Gemini；K1 交回原作者 Kimi。
  assignments: [
    { model: 'gemini-4-hydrogen', role: '挑刺重构', seedIds: ['G1', 'C1'], task: '把共识拆到最脆弱的假设上', reason: '测试违规纠正' },
    { model: 'kimi-k3-1', role: '对手打击 / 极端约束', seedIds: ['K1'], task: '假设预算砍掉八成', reason: '测试违规纠正' },
    { model: 'deepseek-v4.1-flash', role: '跨界嫁接 / 放大', seedIds: ['C1'], task: '把两个方向嫁接成 MVP', reason: '覆盖共识' },
  ],
});

const REVIEW_JSON = JSON.stringify({
  tradeoffs: [
    { title: '窄切口 vs 全场景', sideA: '窄切口验证快', sideB: '全场景想象力大', implication: '在资源固定时，两者不可兼得' },
  ],
  options: [
    { name: '窄切口 MVP', summary: '聚焦单一场景两周验证', strengths: ['快'], assumptions: ['用户愿意试用'], mvp: '两周内访谈 5 个目标用户并上线落地页' },
  ],
  hostView: { preferred: '先做窄切口 MVP', reason: '验证成本最低', counterexample: '如果渠道优势确实存在，直接铺渠道可能更快' },
  decisions: ['是否接受两周窄切口验证？'],
});

/**
 * 可注入的 mock runner：
 * - 记录并发峰值，验证同一 stage 是真并发；
 * - 按 prompt 特征返回固定的主持人 JSON / 节点文本；
 * - 允许测试 fallback（options.summaryBroken / options.assignBroken）。
 */
export function createMockRunner(options = {}) {
  const stats = { active: 0, maxActive: 0, calls: [], round1Starts: [] };
  async function run({ model, prompt, onEvent }) {
    stats.active++;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    stats.calls.push({ model, prompt, at: Date.now() });
    if (prompt.includes('盲写隔离轮')) stats.round1Starts.push({ model, at: Date.now() });
    try {
      await delay(options.delayMs ?? 35);
      const thinking = `${model} 的思考过程：先抓住议题最脆弱的假设。`;
      onEvent?.({ type: 'thinking', text: thinking });
      let text;
      if (prompt.includes('主持汇总者')) {
        text = options.summaryBroken
          ? '这是一段无法解析的自然语言汇总，没有 JSON。'
          : (options.summaryJson || SUMMARY_JSON);
      } else if (prompt.includes('交叉变异轮已完成')) {
        text = options.reviewBroken ? '审阅包用自然语言写：先做窄切口。' : REVIEW_JSON;
      } else if (prompt.includes('正在安排【交叉变异轮】')) {
        text = options.assignBroken ? '我建议让 Gemini 和 Kimi 互搏，没有 JSON。' : ASSIGN_JSON;
      } else if (prompt.includes('盲写隔离轮')) {
        text = `1. ${model} 的第一个判断：先做窄切口。\n核心逻辑：验证速度优先。\n最大前提：能找到 5 个真实用户。\n2. ${model} 的第二个判断：渠道优先。\n核心逻辑：分发成本更低。\n最大前提：渠道可复用。`;
      } else if (prompt.includes('交叉变异轮')) {
        text = `1. ${model} 的变异产出：把种子的最脆弱假设拆掉，先做两周窄切口验证。\n核心逻辑：用最小实验换取真实反馈。\n最大前提：实验能在两周内完成。`;
      } else {
        text = '【原始议题】资源有限的团队，应该优先验证哪条产品线？\n背景与约束：预算有限，团队 3 人。\n待确认前提：目标用户的支付意愿。';
      }
      onEvent?.({ type: 'text', text });
      return { ok: true, model, text, thinking, durationMs: options.delayMs ?? 35 };
    } finally {
      stats.active--;
    }
  }
  return { run, stats };
}

export function wait(ms) { return delay(ms); }

export async function waitForStatus(store, id, status, timeout = 6000) {
  const started = Date.now();
  for (;;) {
    const room = await store.loadRoom(id);
    if (room?.status === status) return room;
    if (Date.now() - started > timeout) {
      throw new Error(`timed out waiting for ${status}; last status = ${room?.status}; warnings = ${JSON.stringify(room?.warnings)}`);
    }
    await delay(20);
  }
}

export function makeHarness({ mockOptions } = {}) {
  // 测试里用临时 data 目录，不触碰真实项目 data/
  return { mockOptions };
}
