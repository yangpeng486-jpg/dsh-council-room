/**
 * 众议厅编排器：阶段 0 中立化 → 阶段 1 盲写并发 → 主持人汇总 → 审阅点 1
 * → 非原作者交叉变异 → 阶段 3 决策审阅包 → 人工最终拍板。
 *
 * 设计要点：
 *  - 同一 stage 的 parallel batch 用 Promise.all 真并发；单个节点失败不冒泡。
 *  - 每个节点的 prompt 只含当前任务书；只有预设明确设为 all 且 order 为接力/分组时，
 *    后续节点才会拿到同 stage 先前节点的公开输出。
 *  - 非原作者约束在程序侧二次校验（主持人输出不可信）。
 */
import { randomUUID } from 'node:crypto';
import { getModel, isKnownModel, modelName, modelShort, sortModels } from './models.mjs';
import {
  buildAssignmentPrompt, buildChatSummaryPrompt, buildChatTurnPrompt,
  buildNeutralizePrompt, buildNodePrompt, buildReviewPrompt, buildSummaryPrompt,
} from './prompts.mjs';
import {
  extractJson, fallbackSummaryCards, normalizeAssignments, normalizeReview, normalizeSummary,
} from './parse.mjs';
import { FORBIDDEN_MODELS } from './rule-schema.mjs';
import { addUsageRecord, normalizeUsage, summarizeRoomUsage } from './usage.mjs';

const MAX_IDEA = 12_000;
const MAX_CONSTRAINTS = 4000;

function httpError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function isAvailableModel(id) {
  return Boolean(id) && !FORBIDDEN_MODELS.has(id) && isKnownModel(id);
}

function errText(error) {
  return String(error?.message || error || '未知错误');
}

function addWarning(room, text) {
  if (!text) return;
  room.warnings = Array.isArray(room.warnings) ? room.warnings : [];
  if (!room.warnings.includes(text)) room.warnings.push(text);
}

function makeNode(model, extra = {}) {
  const info = getModel(model);
  const agentId = extra.agentId || model;
  return {
    agentId,
    model,
    name: extra.label || info?.name || modelName(model),
    label: extra.label || info?.name || modelName(model),
    badge: extra.badge || '',
    persona: extra.persona || '',
    short: info?.short || modelShort(model),
    status: 'queued',
    startedAt: null,
    endedAt: null,
    durationMs: null,
    output: '',
    liveText: '',
    thinking: '',
    error: null,
    toolCalls: 0,
    sessionId: null,
    usage: null,
    role: extra.role || null,
    task: extra.task || '',
  };
}

function newSummary() {
  return {
    status: 'pending', startedAt: null, endedAt: null, durationMs: null,
    cards: [], raw: '', usedFallback: false, error: null,
  };
}

function newRound2() {
  return {
    status: 'pending', startedAt: null, endedAt: null, wallMs: null,
    nodes: {}, assignments: [], assignmentSource: null, assignmentError: null,
    warnings: [], uncoveredSeedIds: [], selectedSeedIds: [],
  };
}

function newReview() {
  return {
    status: 'pending', startedAt: null, endedAt: null, durationMs: null,
    raw: '', structured: null, error: null,
  };
}

function newHost(model) {
  return {
    model,
    name: modelName(model),
    status: 'idle',
    purpose: null,
    startedAt: null,
    durationMs: null,
    error: null,
    thinking: '',
  };
}

/** 构造 stage 的执行批次；groups / relay 未覆盖的模型追加在最后，保证不漏节点。 */
export function buildPlan(models, order, groups = [], relayOrder = []) {
  if (order === 'relay') {
    const seen = new Set();
    const seq = [];
    for (const id of [...relayOrder, ...models]) {
      if (models.includes(id) && !seen.has(id)) { seen.add(id); seq.push(id); }
    }
    return seq.map((id) => [id]);
  }
  if (order === 'groups') {
    const seen = new Set();
    const batches = [];
    const source = groups?.length ? groups : models.reduce((acc, id, i) => {
      if (i % 2 === 0) acc.push([id]);
      else acc[acc.length - 1].push(id);
      return acc;
    }, []);
    for (const group of source) {
      const g = (Array.isArray(group) ? group : [group]).filter((id) => models.includes(id) && !seen.has(id));
      if (g.length) { g.forEach((id) => seen.add(id)); batches.push(g); }
    }
    for (const id of models) if (!seen.has(id)) batches.push([id]);
    return batches;
  }
  return [models.slice()];
}

function newChat(rounds = 2) {
  return {
    status: 'pending',
    currentRound: 0,
    maxRounds: rounds,
    paused: false,
    speakingAgentId: null,
    nextSpeakerQueue: [],
    messages: [],
    startedAt: null,
    endedAt: null,
  };
}

function anonymousAlias(label, model, index) {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const fallback = `成员 ${letters[index % letters.length]}`;
  const clean = String(label || '').trim();
  if (!clean) return fallback;
  const mName = modelName(model).toLowerCase();
  const low = clean.toLowerCase();
  // 如果名称里包含模型名或模型 ID，则对外匿名化成“成员 A/B/C”，避免暴露对方是模型
  if (low === mName || low === String(model).toLowerCase() || low.includes(mName) || low.includes(String(model).toLowerCase())) {
    return fallback;
  }
  return clean;
}

function buildParticipants(input, models, diversityMode) {
  const raw = Array.isArray(input.participants) ? input.participants : [];
  if (raw.length) {
    const out = [];
    const seen = new Set();
    for (let i = 0; i < raw.length; i++) {
      const p = raw[i];
      if (!p || typeof p !== 'object') continue;
      const model = typeof p.model === 'string' && isKnownModel(p.model) && !FORBIDDEN_MODELS.has(p.model) ? p.model : models[0];
      if (!model) continue;
      let agentId = String(p.agentId || (diversityMode === 'same_model_agents' ? `${model}#${i + 1}` : model)).trim();
      if (!agentId || seen.has(agentId)) agentId = `${model}#${i + 1}`;
      seen.add(agentId);
      const label = String(p.label || (diversityMode === 'same_model_agents' ? `${modelName(model)} #${i + 1}` : modelName(model))).trim().slice(0, 40);
      out.push({
        agentId,
        model,
        label,
        chatAlias: anonymousAlias(label, model, out.length),
        badge: String(p.badge || '').trim().slice(0, 12),
        persona: String(p.persona || '').trim().slice(0, 400),
      });
    }
    if (out.length >= 2) return out;
  }
  return models.map((m, i) => {
    const label = diversityMode === 'same_model_agents' ? `${modelName(m)} #${i + 1}` : modelName(m);
    return {
      agentId: diversityMode === 'same_model_agents' ? `${m}#${i + 1}` : m,
      model: m,
      label,
      chatAlias: anonymousAlias(label, m, i),
      badge: '',
      persona: '',
    };
  });
}

function deriveCardTitle(room) {
  // 1. 优先从主持人中立化后的真实议题标题提取精炼短题（跳过“主持人 A/B 提炼”等过程标题）
  const neutral = String(room.neutralTopic || '');
  const headings = [...neutral.matchAll(/^#{1,3}\s*(?:原始议题[：:]\s*)?(.+)$/gm)];
  for (const m of headings) {
    const t = String(m[1] || '').trim().replace(/[*_`#"]/g, '');
    if (!t || /^主持人\s*[AB]/i.test(t) || /^[①②③④\d]+[、.\s]*(问题陈述|背景|约束|待确认)/.test(t)) continue;
    if (t.length >= 4 && t.length <= 28) return t;
    if (t.length > 28) return `${t.slice(0, 26)}…`;
  }
  // 2. 否则清洗原始标题并在自然标点处截断
  const raw = String(room.title || room.originalIdea || '未命名议题')
    .replace(/^[“"「『']+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (raw.length <= 24) return raw;
  const cut = raw.slice(0, 26);
  const punct = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf('；'), cut.lastIndexOf('。'), cut.lastIndexOf('？'));
  if (punct >= 10) return cut.slice(0, punct);
  return `${raw.slice(0, 22)}…`;
}

export function roomSummary(room) {
  const cards = room.round1?.summary?.cards || [];
  const kept = cards.filter((c) => c.status === 'keep').length;
  const options = room.review?.structured?.options?.length || 0;
  const usage = summarizeRoomUsage(room);
  const firstIdea = String(room.originalIdea || '').trim().replace(/\s+/g, ' ');
  const excerpt = firstIdea.length > 72 ? `${firstIdea.slice(0, 72)}…` : firstIdea;
  const rawDecision = String(room.finalDecision?.decision || room.finalDecision?.note || '').trim().replace(/\s+/g, ' ');
  const finalDecisionText = rawDecision.length > 88 ? `${rawDecision.slice(0, 88)}…` : rawDecision;
  return {
    id: room.id,
    title: deriveCardTitle(room),
    rawTitle: room.title,
    excerpt,
    finalDecisionText,
    status: room.status,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    presetId: room.preset?.id,
    presetName: room.preset?.name,
    models: room.models,
    hostModel: room.hostModel,
    arbiterModel: room.arbiterModel || room.hostModel,
    mode: room.preset?.mode || 'full',
    diversityMode: room.diversityMode || 'multi_model',
    mutationMode: room.mutationMode || 'mutate',
    dualBlindHost: Boolean(room.dualBlindHost),
    cardCount: cards.length,
    keptCount: kept,
    chatCount: room.chat?.messages?.length || 0,
    hasReview: Boolean(room.review?.structured),
    optionCount: options,
    totalTokens: usage.totalTokens,
    usageSource: usage.measuredCount > 0 && usage.estimatedCount === 0 ? 'measured' : 'estimated',
    archived: Boolean(room.archived),
    archivedAt: room.archivedAt || null,
  };
}

export function createOrchestrator({ runner, store, broadcast = () => {} }) {
  /** 正在处理公开 API 动作的房间；用于防止重复提交。后台阶段由 room.status 防重入。 */
  const actionLocks = new Map();
  const emitChains = new Map();
  /** roomId -> AbortController，用于实时终止正在进行的模型调用。 */
  const controllers = new Map();
  /** roomId -> Set：标记群聊被用户主动暂停，abort 当前发言时不记为失败 */
  const pausedRooms = new Set();
  /** roomId -> Timeout：深度碰撞第 1 轮汇总后的倒计时自动推进定时器 */
  const autoAdvanceTimers = new Map();

  function clearAutoAdvance(roomId) {
    const t = autoAdvanceTimers.get(roomId);
    if (t) {
      clearTimeout(t);
      autoAdvanceTimers.delete(roomId);
    }
  }

  function getSignal(roomId) {
    let ctrl = controllers.get(roomId);
    if (!ctrl || ctrl.signal.aborted) {
      ctrl = new AbortController();
      controllers.set(roomId, ctrl);
    }
    return ctrl.signal;
  }

  function clearController(roomId) {
    controllers.delete(roomId);
  }

  function emit(room) {
    room.updatedAt = Date.now();
    room.rev = (room.rev || 0) + 1;
    const prev = emitChains.get(room.id) || Promise.resolve();
    const next = prev
      .then(() => store.saveRoom(room))
      .then(() => { try { broadcast(room); } catch {} })
      .catch((error) => console.error('[emit]', error));
    emitChains.set(room.id, next);
    return next;
  }

  function runExclusive(roomId, fn) {
    if (actionLocks.has(roomId)) return Promise.reject(httpError('该讨论正在处理上一次操作，请稍候', 409));
    const p = (async () => {
      try {
        return await fn();
      } finally {
        if (actionLocks.get(roomId) === p) actionLocks.delete(roomId);
      }
    })();
    actionLocks.set(roomId, p);
    return p;
  }

  function startBackground(roomId, fn) {
    setImmediate(async () => {
      try {
        await fn();
      } catch (error) {
        console.error('[background]', roomId, error);
        try {
          const room = await store.loadRoom(roomId);
          if (room) await failRoom(room, error);
        } catch {}
      }
    });
  }

  async function failRoom(room, error) {
    room.status = 'error';
    room.error = errText(error);
    room.endedAt = room.endedAt || Date.now();
    addWarning(room, `流程异常终止：${room.error}`);
    if (room.host?.status === 'running') {
      room.host.status = 'error';
      room.host.error = room.error;
      room.host.purpose = null;
    }
    for (const key of ['round1', 'round2']) {
      const stage = room[key];
      if (stage?.status === 'running') {
        stage.status = 'complete_with_errors';
        stage.endedAt = stage.endedAt || Date.now();
        if (stage.startedAt) stage.wallMs = stage.wallMs || (stage.endedAt - stage.startedAt);
        for (const node of Object.values(stage.nodes || {})) {
          if (node.status === 'queued' || node.status === 'running') {
            node.status = 'error';
            node.error = node.error || '流程中断';
            node.endedAt = node.endedAt || Date.now();
          }
        }
      }
    }
    await emit(room);
  }

  async function callHost(room, { purpose, prompt, modelOverride = null, stage = 'host' }) {
    const targetModel = modelOverride || room.hostModel;
    if (!room.host) room.host = newHost(room.hostModel);
    room.host.model = targetModel;
    room.host.name = modelName(targetModel);
    room.host.status = 'running';
    room.host.purpose = purpose;
    room.host.startedAt = Date.now();
    room.host.durationMs = null;
    room.host.error = null;
    room.host.thinking = '';
    await emit(room);
    try {
      const hostTimeoutSec = Math.min(900, Math.max(300, Number(room.timeoutSec || 300) * 2));
      const result = await runner.run({
        model: targetModel,
        prompt,
        timeoutSec: hostTimeoutSec,
        signal: getSignal(room.id),
        onEvent: (event) => {
          if ((event.type === 'thinking' || event.type === 'text') && event.text) {
            room.host.thinking = (room.host.thinking ? room.host.thinking + '\n' : '') + event.text;
            void emit(room);
          }
        },
      });
      const durationMs = result.durationMs ?? (Date.now() - room.host.startedAt);
      const usage = result.usage || normalizeUsage({ promptText: prompt, outputText: result.text, thinkingText: result.thinking });
      addUsageRecord(room, {
        stage,
        label: purpose,
        agentId: targetModel,
        model: targetModel,
        durationMs,
        usage,
        ok: true,
      });
      room.host.status = 'idle';
      room.host.durationMs = durationMs;
      room.host.purpose = null;
      room.host.error = null;
      if (result.thinking) room.host.thinking = result.thinking;
      await emit(room);
      return result;
    } catch (error) {
      const durationMs = Date.now() - room.host.startedAt;
      addUsageRecord(room, {
        stage,
        label: purpose,
        agentId: targetModel,
        model: targetModel,
        durationMs,
        usage: normalizeUsage({ promptText: prompt }),
        ok: false,
      });
      room.host.status = 'error';
      room.host.durationMs = durationMs;
      room.host.error = errText(error);
      room.host.purpose = null;
      await emit(room);
      throw error;
    }
  }

  async function executeNode(room, node, prompt, stageKey = 'round1') {
    node.status = 'running';
    node.startedAt = Date.now();
    node.endedAt = null;
    node.durationMs = null;
    node.output = '';
    node.liveText = '';
    node.thinking = '';
    node.error = null;
    node.toolCalls = 0;
    node.sessionId = null;
    await emit(room);
    let lastBroadcastAt = 0;
    const pushLive = () => {
      const nowTs = Date.now();
      if (nowTs - lastBroadcastAt < 160) return;
      lastBroadcastAt = nowTs;
      try { broadcast(room); } catch {}
    };
    try {
      const result = await runner.run({
        model: node.model,
        prompt,
        timeoutSec: room.timeoutSec,
        signal: getSignal(room.id),
        onEvent: (event) => {
          if (event.type === 'thinking' && event.text) {
            node.thinking = (node.thinking ? node.thinking + '\n' : '') + event.text;
            pushLive();
          } else if (event.type === 'text' && event.text) {
            node.liveText = (node.liveText ? node.liveText + '\n' : '') + event.text;
            pushLive();
          } else if (event.type === 'tool_call') {
            node.toolCalls = (node.toolCalls || 0) + 1;
            pushLive();
          }
        },
      });
      node.output = String(result.text || '').trim();
      node.thinking = result.thinking || node.thinking;
      node.liveText = '';
      node.sessionId = result.sessionId || null;
      node.status = 'done';
      node.durationMs = result.durationMs ?? (Date.now() - node.startedAt);
      node.endedAt = Date.now();
      node.usage = result.usage || normalizeUsage({ promptText: prompt, outputText: node.output, thinkingText: node.thinking });
      addUsageRecord(room, {
        stage: stageKey,
        label: node.label || node.name,
        agentId: node.agentId || node.model,
        model: node.model,
        durationMs: node.durationMs,
        usage: node.usage,
        ok: true,
      });
    } catch (error) {
      node.status = error?.code === 'TIMEOUT' ? 'timeout' : 'error';
      node.error = errText(error);
      node.liveText = '';
      node.endedAt = Date.now();
      node.durationMs = node.endedAt - node.startedAt;
      addUsageRecord(room, {
        stage: stageKey,
        label: node.label || node.name,
        agentId: node.agentId || node.model,
        model: node.model,
        durationMs: node.durationMs,
        usage: normalizeUsage({ promptText: prompt }),
        ok: false,
      });
    }
    await emit(room);
    return node;
  }

  async function executeStage(room, stageKey, nodeKeys, promptBuilder) {
    const presetStage = room.preset[stageKey] || {};
    const stage = room[stageKey];
    const plan = buildPlan(nodeKeys, presetStage.order, presetStage.groups, presetStage.relayOrder);
    const visibility = presetStage.visibility;
    const prior = [];
    for (const batch of plan) {
      await Promise.all(batch.map(async (nodeKey) => {
        const node = stage.nodes[nodeKey];
        if (!node) return;
        const prompt = promptBuilder(nodeKey, node, visibility === 'all' ? prior.slice() : []);
        await executeNode(room, node, prompt, stageKey);
        if (visibility === 'all' && node.status === 'done' && node.output) {
          prior.push({ model: node.model, agentId: node.agentId, name: node.label || node.name, output: node.output });
        }
      }));
    }
    stage.endedAt = Date.now();
    stage.wallMs = stage.startedAt ? stage.endedAt - stage.startedAt : null;
    stage.status = Object.values(stage.nodes || {}).some((n) => n.status === 'error' || n.status === 'timeout')
      ? 'complete_with_errors'
      : 'complete';
    await emit(room);
  }

  async function runRound1(room) {
    const preset = room.preset;
    const stage = room.round1;
    room.status = 'round1_running';
    stage.status = 'running';
    stage.startedAt = Date.now();
    stage.endedAt = null;
    stage.wallMs = null;
    stage.nodes = {};
    const participants = Array.isArray(room.participants) && room.participants.length
      ? room.participants
      : room.models.map((m) => ({ agentId: m, model: m, label: modelName(m), badge: '', persona: '' }));
    const nodeKeys = participants.map((p) => p.agentId);
    const participantMap = new Map(participants.map((p) => [p.agentId, p]));
    for (const p of participants) {
      stage.nodes[p.agentId] = makeNode(p.model, { agentId: p.agentId, label: p.label, badge: p.badge, persona: p.persona });
    }
    await emit(room);

    await executeStage(room, 'round1', nodeKeys, (nodeKey, _node, prior) => buildNodePrompt({
      preset,
      roundKey: 'round1',
      topic: room.neutralTopic,
      constraints: '',
      seeds: [],
      useRoles: Boolean(preset.round1.useRoles),
      participant: participantMap.get(nodeKey) || null,
      prior,
    }));

    const successCount = Object.values(stage.nodes).filter((n) => n.status === 'done' && n.output).length;
    if (!successCount) throw new Error('首轮所有节点均未返回有效输出，无法生成汇总');
    await summarizeRound1(room);
  }

  async function summarizeRound1(room) {
    const preset = room.preset;
    const summary = room.round1.summary;
    room.status = 'summarizing';
    summary.status = 'running';
    summary.startedAt = Date.now();
    summary.endedAt = null;
    summary.durationMs = null;
    summary.error = null;
    summary.raw = '';
    summary.cards = [];
    summary.usedFallback = false;
    await emit(room);

    let raw = '';
    let cards = null;
    let usedFallback = false;
    let error = null;
    try {
      const result = await callHost(room, {
        purpose: '汇总盲写 · 共识/异见',
        stage: 'summary',
        prompt: buildSummaryPrompt(preset, {
          topic: room.neutralTopic,
          nodes: room.round1.nodes,
          models: room.models,
        }),
      });
      raw = String(result.text || '').trim();
      const parsed = extractJson(raw);
      cards = normalizeSummary(parsed, { models: room.models });
      if (!cards) throw new Error('主持人汇总未返回可解析的结构化 JSON');
    } catch (e) {
      error = errText(e);
      cards = fallbackSummaryCards(room.round1.nodes, room.models);
      usedFallback = true;
      addWarning(room, `主持人汇总不可用，已用规则兜底拆分各模型要点（未做共识归并）：${error}`);
    }

    summary.endedAt = Date.now();
    summary.durationMs = summary.endedAt - summary.startedAt;
    summary.raw = raw;
    summary.usedFallback = usedFallback;
    summary.error = error;
    if (!cards?.length) {
      summary.status = 'error';
      room.status = 'error';
      room.error = '没有可剪枝的观点卡片';
      addWarning(room, '主持人汇总不可用，且各模型输出也无法拆出要点，流程终止。');
      await emit(room);
      return;
    }
    summary.cards = cards;
    summary.status = 'complete';
    // 同步第 1 轮运行期间用户可能中途修改的推进模式或暂停标记
    const latestMeta = await store.loadRoom(room.id);
    if (latestMeta) {
      if (typeof latestMeta.paused === 'boolean') room.paused = latestMeta.paused;
      if (['manual', 'countdown', 'auto'].includes(latestMeta.pruneGateMode)) room.pruneGateMode = latestMeta.pruneGateMode;
      if (latestMeta.pruneCountdownSec) room.pruneCountdownSec = latestMeta.pruneCountdownSec;
      if (latestMeta.hostModel) room.hostModel = latestMeta.hostModel;
      if (latestMeta.arbiterModel) room.arbiterModel = latestMeta.arbiterModel;
      if (Array.isArray(latestMeta.crossModels) && latestMeta.crossModels.length) room.crossModels = latestMeta.crossModels;
    }
    await emit(room);

    const gateMode = room.paused
      ? 'manual'
      : (['manual', 'countdown', 'auto'].includes(room.pruneGateMode)
        ? room.pruneGateMode
        : (preset.round1?.pauseAfter === false ? 'auto' : 'manual'));

    if (gateMode === 'auto') {
      await autoAdvanceAfterRound1(room);
      return;
    }

    if (gateMode === 'countdown') {
      const delaySec = Math.max(1, Math.min(120, Math.round(Number(room.pruneCountdownSec) || 15)));
      room.status = 'awaiting_prune';
      room.autoAdvanceAt = Date.now() + delaySec * 1000;
      room.autoAdvancePaused = false;
      await emit(room);
      scheduleAutoAdvance(room.id, delaySec);
      return;
    }

    room.status = 'awaiting_prune';
    room.autoAdvanceAt = null;
    await emit(room);
  }

  /** 免确认或倒计时到期后，自动保留可行观点并按 mutationMode 推进到下一阶段。 */
  async function autoAdvanceAfterRound1(room) {
    clearAutoAdvance(room.id);
    room.autoAdvanceAt = null;
    room.autoAdvancePaused = false;
    const cards = room.round1?.summary?.cards || [];
    const preset = room.preset || {};
    const mode = room.mutationMode || 'mutate';

    if (mode === 'skip' || !preset.round2?.enabled) {
      for (const card of cards) card.status = 'keep';
      room.mutationMode = 'skip';
      room.status = 'ended';
      room.endedAt = Date.now();
      await emit(room);
      return;
    }

    if (mode === 'parallel') {
      for (const card of cards) card.status = 'keep';
      await emit(room);
      await runParallelPresent(room);
      return;
    }

    const pool = sortModels(Array.isArray(room.crossModels) && room.crossModels.length ? room.crossModels : room.models);
    const feasible = cards.filter((c) => !c.sources?.length || pool.some((m) => !c.sources.includes(m)));
    if (!feasible.length) {
      for (const card of cards) card.status = 'keep';
      addWarning(room, '自动推进：所有观点均已被全部候选模型提及，已自动转为并列对照模式。');
      await emit(room);
      await runParallelPresent(room);
      return;
    }
    const feasibleIds = new Set(feasible.map((c) => c.id));
    let skipped = 0;
    for (const card of cards) {
      if (feasibleIds.has(card.id)) card.status = 'keep';
      else { card.status = 'drop'; skipped += 1; }
    }
    if (skipped > 0) {
      addWarning(room, `自动推进：已跳过 ${skipped} 条全员提及的共识观点，保留其余 ${feasible.length} 条进入跨视角重构。`);
    }
    room.status = 'assigning';
    await emit(room);
    await runMutation(room);
  }

  function scheduleAutoAdvance(roomId, delaySec) {
    clearAutoAdvance(roomId);
    const ms = Math.max(1000, Math.round(delaySec * 1000));
    const timer = setTimeout(() => {
      autoAdvanceTimers.delete(roomId);
      startBackground(roomId, async () => {
        const latest = await store.loadRoom(roomId);
        if (!latest || latest.status !== 'awaiting_prune' || latest.autoAdvancePaused || !latest.autoAdvanceAt) return;
        await autoAdvanceAfterRound1(latest);
      });
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    autoAdvanceTimers.set(roomId, timer);
  }

  async function runMutation(room) {
    const preset = room.preset;
    const selected = (room.round1?.summary?.cards || []).filter((c) => c.status === 'keep');
    if (!selected.length) throw new Error('至少需要保留一个种子才能进入交叉变异');
    if (!preset.round2?.enabled) throw new Error('当前规则未启用交叉变异轮');
    const pool = sortModels(Array.isArray(room.crossModels) && room.crossModels.length ? room.crossModels : room.models);
    const impossible = selected.filter((c) => c.sources?.length && !pool.some((m) => !c.sources.includes(m)));
    if (impossible.length) {
      throw new Error(`种子 ${impossible.map((c) => c.id).join('、')} 的原作者覆盖了全部交叉候选节点，无法生成非原作者分配`);
    }

    room.status = 'assigning';
    room.round2 = room.round2?.nodes && Object.keys(room.round2.nodes).length ? room.round2 : newRound2();
    room.round2.status = 'assigning';
    room.round2.assignmentError = null;
    room.round2.warnings = [];
    room.round2.selectedSeedIds = selected.map((c) => c.id);
    await emit(room);

    const desiredCount = Math.max(1, Math.min(Number(preset.round2.assignmentCount) || 4, pool.length));
    let normalized = null;
    let source = 'fallback';
    let assignError = null;
    try {
      const result = await callHost(room, {
        purpose: '分配交叉变异任务',
        stage: 'assign',
        prompt: buildAssignmentPrompt(preset, {
          topic: room.neutralTopic,
          constraints: room.userConstraints,
          seeds: selected,
          models: pool,
          assignmentCount: desiredCount,
        }),
      });
      const parsed = extractJson(String(result.text || ''));
      if (!parsed) throw new Error('主持人分配未返回可解析的 JSON');
      const checked = normalizeAssignments(parsed, {
        seeds: selected,
        models: pool,
        desiredCount,
      });
      if (!checked.assignments.length) throw new Error('主持人的分配为空，或全部触犯“绝不交回原作者”');
      normalized = checked;
      source = 'host';
    } catch (e) {
      assignError = errText(e);
      normalized = normalizeAssignments(null, {
        seeds: selected,
        models: pool,
        desiredCount,
      });
      addWarning(room, `主持人分配交叉变异任务失败，已使用程序兜底分配：${assignError}`);
    }

    room.round2.assignments = normalized.assignments;
    room.round2.assignmentSource = source;
    room.round2.assignmentError = assignError;
    room.round2.warnings = normalized.warnings;
    room.round2.uncoveredSeedIds = normalized.uncoveredSeedIds;
    if (!normalized.assignments.length) {
      throw new Error('无法生成满足“非原作者”约束的交叉变异分配');
    }

    room.round2.nodes = {};
    for (const a of normalized.assignments) {
      room.round2.nodes[a.model] = makeNode(a.model, { role: a.role, task: a.task });
    }
    room.round2.status = 'running';
    room.round2.startedAt = Date.now();
    room.round2.endedAt = null;
    room.round2.wallMs = null;
    room.status = 'round2_running';
    await emit(room);

    const assignmentByModel = new Map(normalized.assignments.map((a) => [a.model, a]));
    await executeStage(room, 'round2', normalized.assignments.map((a) => a.model), (modelId, _node, prior) => buildNodePrompt({
      preset,
      roundKey: 'round2',
      topic: room.neutralTopic,
      constraints: room.userConstraints,
      seeds: selected,
      assignment: assignmentByModel.get(modelId),
      useRoles: Boolean(preset.round2.useRoles),
      prior,
    }));

    const successCount = Object.values(room.round2.nodes).filter((n) => n.status === 'done' && n.output).length;
    if (!successCount) throw new Error('交叉变异所有节点均未返回有效输出，无法整理决策审阅包');
    await buildReview(room, selected, assignmentByModel);
  }

  async function buildReview(room, selected, assignmentByModel) {
    const review = room.review || newReview();
    room.review = review;
    room.status = 'reviewing';
    review.status = 'running';
    review.startedAt = Date.now();
    review.endedAt = null;
    review.durationMs = null;
    review.raw = '';
    review.structured = null;
    review.error = null;
    await emit(room);

    let raw = '';
    let structured = null;
    let error = null;
    try {
      const arbiter = room.arbiterModel || room.hostModel;
      const result = await callHost(room, {
        purpose: `独立裁决整理审阅包（${modelName(arbiter)}）`,
        modelOverride: arbiter,
        stage: 'review',
        prompt: buildReviewPrompt(room.preset, {
          topic: room.neutralTopic,
          constraints: room.userConstraints,
          seeds: selected,
          nodes: room.round2.nodes,
          assignments: room.round2.assignments,
          models: sortModels(Array.isArray(room.crossModels) && room.crossModels.length ? room.crossModels : room.models),
        }),
      });
      raw = String(result.text || '').trim();
      const parsed = extractJson(raw);
      structured = normalizeReview(parsed);
      if (!structured) error = '主持人未按结构化 JSON 返回审阅包，已保留原文供人工阅读。';
    } catch (e) {
      error = errText(e);
      addWarning(room, `主持人整理决策审阅包失败，保留交叉变异原始输出供人工阅读：${error}`);
    }

    review.raw = raw;
    review.structured = structured;
    review.error = error;
    review.endedAt = Date.now();
    review.durationMs = review.endedAt - review.startedAt;
    review.status = structured ? 'complete' : (raw ? 'raw_only' : 'error');
    room.status = 'awaiting_decision';
    await emit(room);
  }

  /** 降级为并列呈现（三态开关：parallel）——不做改写，把保留种子物理并列交给独立裁决者或人直接拍板。 */
  async function runParallelPresent(room) {
    const selected = (room.round1?.summary?.cards || []).filter((c) => c.status === 'keep');
    room.mutationMode = 'parallel';
    room.round2 = room.round2 || newRound2();
    room.round2.status = 'complete';
    room.round2.mode = 'parallel';
    room.round2.selectedSeedIds = selected.map((c) => c.id);
    room.round2.startedAt = Date.now();
    room.round2.endedAt = Date.now();
    room.round2.wallMs = 0;
    room.round2.assignments = [];
    room.round2.nodes = {};
    room.review = room.review || newReview();
    room.review.status = 'raw_only';
    room.review.raw = `【三态开关：并列呈现模式】\n已保留 ${selected.length} 条观点种子，未执行非原作者改写，直接物理并列呈现以避免压缩摘要丢失条件。`;
    room.status = 'awaiting_decision';
    await emit(room);
  }

  function syncExternalChatState(room, fresh) {
    if (!fresh) return;
    if (fresh.chat?.messages?.length) {
      const seen = new Set(room.chat.messages.map((m) => m.id));
      for (const m of fresh.chat.messages) {
        if (!seen.has(m.id)) {
          room.chat.messages.push(m);
          seen.add(m.id);
        }
      }
    }
    if (Array.isArray(fresh.chat?.priorityQueue) && fresh.chat.priorityQueue.length) {
      room.chat.priorityQueue = room.chat.priorityQueue || [];
      for (const aid of fresh.chat.priorityQueue) {
        if (!room.chat.priorityQueue.includes(aid)) room.chat.priorityQueue.push(aid);
      }
    }
    if (Array.isArray(fresh.participants) && fresh.participants.length) {
      room.participants = fresh.participants;
    }
    if (Array.isArray(fresh.models) && fresh.models.length) {
      room.models = fresh.models;
    }
    if (fresh.arbiterModel) room.arbiterModel = fresh.arbiterModel;
    if (fresh.hostModel) room.hostModel = fresh.hostModel;
  }

  function syncExternalChatMessages(room, fresh) {
    syncExternalChatState(room, fresh);
  }

  function nextChatMsgId(messages) {
    let maxN = messages.length;
    for (const m of messages) {
      const match = /^m(\d+)$/.exec(String(m?.id || ''));
      if (match) maxN = Math.max(maxN, Number(match[1]));
    }
    return `m${maxN + 1}`;
  }

  function extractMentions(content, participants = [], explicitIds = []) {
    const list = Array.isArray(participants) ? participants : [];
    const found = [];
    const seen = new Set();
    for (const id of Array.isArray(explicitIds) ? explicitIds : []) {
      const p = list.find((item) => item.agentId === String(id));
      if (p && !seen.has(p.agentId)) {
        seen.add(p.agentId);
        found.push({ agentId: p.agentId, alias: p.chatAlias || p.label || p.agentId });
      }
    }
    const text = String(content || '');
    if (text.includes('@')) {
      // 按化名长度倒序匹配，避免短前缀误命中
      const sorted = [...list].sort((a, b) => (b.chatAlias || b.label || '').length - (a.chatAlias || a.label || '').length);
      for (const p of sorted) {
        const alias = String(p.chatAlias || '').trim();
        const label = String(p.label || '').trim();
        const hit = (alias && text.includes(`@${alias}`)) || (label && text.includes(`@${label}`));
        if (hit && !seen.has(p.agentId)) {
          seen.add(p.agentId);
          found.push({ agentId: p.agentId, alias: alias || label || p.agentId });
        }
      }
    }
    return found;
  }

  function extractStreamingChatContent(raw) {
    const s = String(raw || '');
    const m = /"content"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(s);
    if (m) {
      return m[1]
        .replace(/\\n/g, '\n')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\')
        .trim();
    }
    const trimmed = s.trim();
    if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('```')) return '';
    return trimmed;
  }

  /** 多轮实时群聊：串行发言 + 自主引用回复 + 人类随时介入。 */
  async function runChatTurns(room, count = null) {
    const participants = Array.isArray(room.participants) && room.participants.length
      ? room.participants
      : room.models.map((m) => ({ agentId: m, model: m, label: modelName(m), badge: '', persona: '' }));
    room.chat = room.chat || newChat(room.chatRounds || 2);
    pausedRooms.delete(room.id);
    room.chat.status = 'running';
    room.chat.paused = false;
    room.chat.startedAt = room.chat.startedAt || Date.now();
    room.status = 'chat_running';
    await emit(room);

    const totalTurns = Math.max(1, Number(count) || participants.length);
    for (let i = 0; i < totalTurns; i++) {
      // 检查是否被人类暂停或结束
      const fresh = await store.loadRoom(room.id);
      syncExternalChatMessages(room, fresh);
      if (pausedRooms.has(room.id) || fresh?.chat?.paused || ['ended', 'done', 'awaiting_decision', 'reviewing'].includes(fresh?.status)) {
        room.chat.paused = true;
        room.chat.speakingAgentId = null;
        room.chat.streamingText = '';
        room.chat.streamingPhase = '';
        room.chat.thinkingChars = 0;
        room.chat.status = 'paused';
        if (!['ended', 'done', 'awaiting_decision', 'reviewing'].includes(room.status)) room.status = 'chat_paused';
        await emit(room);
        return;
      }
      const curParticipants = Array.isArray(room.participants) && room.participants.length
        ? room.participants
        : participants;
      let p = null;
      let mentionedByHuman = false;
      if (Array.isArray(room.chat.priorityQueue) && room.chat.priorityQueue.length) {
        while (room.chat.priorityQueue.length && !p) {
          const nextId = room.chat.priorityQueue.shift();
          p = curParticipants.find((item) => item.agentId === nextId) || null;
        }
        if (p) mentionedByHuman = true;
      }
      if (!p) {
        p = curParticipants[i % curParticipants.length];
        if (i % curParticipants.length === 0) room.chat.currentRound = (room.chat.currentRound || 0) + 1;
      }
      room.chat.speakingAgentId = p.agentId;
      room.chat.streamingText = '';
      room.chat.streamingPhase = 'thinking';
      room.chat.thinkingChars = 0;
      await emit(room);

      const isFirst = !room.chat.messages.some((m) => m.role === 'agent' && m.agentId === p.agentId);
      const prompt = buildChatTurnPrompt(room.preset, {
        topic: room.originalIdea,
        messages: room.chat.messages,
        participant: p,
        isFirst,
        mentionedByHuman,
      });
      const startedAt = Date.now();
      let liveRaw = '';
      let liveThinkingChars = 0;
      let lastStreamPush = 0;
      try {
        const result = await runner.run({
          model: p.model,
          prompt,
          timeoutSec: room.timeoutSec,
          signal: getSignal(room.id),
          onEvent: (ev) => {
            if (!ev || !ev.text) return;
            const nowTs = Date.now();
            if (ev.type === 'thinking') {
              liveThinkingChars += ev.text.length;
              if (nowTs - lastStreamPush < 260) return;
              room.chat.streamingPhase = 'thinking';
              room.chat.thinkingChars = liveThinkingChars;
              lastStreamPush = nowTs;
              try { broadcast(room); } catch {}
              return;
            }
            if (ev.type !== 'text') return;
            liveRaw += ev.text;
            if (nowTs - lastStreamPush < 180) return;
            const preview = extractStreamingChatContent(liveRaw);
            if (preview && preview !== room.chat.streamingText) {
              room.chat.streamingPhase = 'writing';
              room.chat.streamingText = preview;
              lastStreamPush = nowTs;
              try { broadcast(room); } catch {}
            }
          },
        });
        // 模型生成期间人类可能随时插话：先同步最新消息，避免覆盖人类发言或撞 ID
        const afterFresh = await store.loadRoom(room.id);
        syncExternalChatMessages(room, afterFresh);
        if (afterFresh?.chat?.paused) room.chat.paused = true;
        const durationMs = result.durationMs ?? (Date.now() - startedAt);
        const rawText = String(result.text || '');
        const parsed = extractJson(rawText);
        const fallbackContent = !parsed ? extractStreamingChatContent(rawText) : '';
        const fallbackReplyTo = !parsed ? (/"replyTo"\s*:\s*"([^"]+)"/.exec(rawText)?.[1] || null) : null;
        const fallbackStance = !parsed ? (/"stance"\s*:\s*"([^"]+)"/.exec(rawText)?.[1] || '') : '';
        const content = String(parsed?.content || fallbackContent || rawText).trim();
        const validIds = new Set(room.chat.messages.map((m) => m.id));
        const rawReplyTo = parsed?.replyTo ?? fallbackReplyTo;
        const replyTo = rawReplyTo && validIds.has(String(rawReplyTo)) ? String(rawReplyTo) : null;
        const stance = String(parsed?.stance || fallbackStance || (isFirst ? '观点' : '回应')).trim().slice(0, 12);
        const msg = {
          id: nextChatMsgId(room.chat.messages),
          role: 'agent',
          round: room.chat.currentRound,
          agentId: p.agentId,
          model: p.model,
          name: p.label || modelName(p.model),
          label: p.label || modelName(p.model),
          chatAlias: p.chatAlias || anonymousAlias(p.label, p.model, i % participants.length),
          badge: p.badge || '',
          persona: p.persona || '',
          replyTo,
          stance,
          content,
          thinking: result.thinking || '',
          durationMs,
          at: Date.now(),
        };
        room.chat.messages.push(msg);
        addUsageRecord(room, {
          stage: 'chat',
          label: `${p.label || modelName(p.model)} (${msg.id})`,
          agentId: p.agentId,
          model: p.model,
          durationMs,
          usage: result.usage || normalizeUsage({ promptText: prompt, outputText: content, thinkingText: result.thinking }),
          ok: true,
        });
      } catch (error) {
        const afterFresh = await store.loadRoom(room.id);
        syncExternalChatMessages(room, afterFresh);
        // 若是用户主动点击暂停或终止导致的取消，静默停下，不写入“发言失败”错误消息
        if (pausedRooms.has(room.id) || afterFresh?.chat?.paused || ['ended', 'done'].includes(afterFresh?.status)) {
          room.chat.speakingAgentId = null;
          room.chat.streamingText = '';
          room.chat.streamingPhase = '';
          room.chat.thinkingChars = 0;
          if (!['ended', 'done'].includes(afterFresh?.status)) {
            room.chat.paused = true;
            room.chat.status = 'paused';
            room.status = 'chat_paused';
          }
          await emit(room);
          return;
        }
        const durationMs = Date.now() - startedAt;
        room.chat.messages.push({
          id: nextChatMsgId(room.chat.messages),
          role: 'system',
          round: room.chat.currentRound,
          agentId: p.agentId,
          model: p.model,
          name: p.label || modelName(p.model),
          content: `发言失败：${errText(error)}`,
          durationMs,
          at: Date.now(),
        });
        addUsageRecord(room, {
          stage: 'chat',
          label: `${p.label || modelName(p.model)} (失败)`,
          agentId: p.agentId,
          model: p.model,
          durationMs,
          usage: normalizeUsage({ promptText: prompt }),
          ok: false,
        });
      }
      room.chat.speakingAgentId = null;
      room.chat.streamingText = '';
      room.chat.streamingPhase = '';
      room.chat.thinkingChars = 0;
      await emit(room);
    }
    const endFresh = await store.loadRoom(room.id);
    syncExternalChatMessages(room, endFresh);
    room.chat.status = 'paused';
    room.chat.paused = true;
    room.status = 'chat_paused';
    await emit(room);
  }

  async function postChatMessage(roomId, payload = {}) {
    // 串行排队写入，允许用户在 AI 发言过程中随时连续发消息，不报 409 冲突
    const prev = emitChains.get(roomId) || Promise.resolve();
    const task = prev.catch(() => {}).then(async () => {
      const room = await store.loadRoom(roomId);
      if (!room) throw httpError('讨论不存在', 404);
      if (room.preset?.mode !== 'chat') throw httpError('仅群聊模式支持插入消息', 400);
      const content = String(payload.content ?? '').trim().slice(0, MAX_CONSTRAINTS);
      if (!content) throw httpError('消息不能为空', 400);
      room.chat = room.chat || newChat(room.chatRounds || 2);
      const mentions = extractMentions(content, room.participants || [], payload.mentions);
      const msg = {
        id: nextChatMsgId(room.chat.messages),
        role: 'human',
        round: room.chat.currentRound || 1,
        agentId: 'human',
        model: 'human',
        name: '人类主导者',
        label: '人类主导者',
        badge: '主持人',
        replyTo: payload.replyTo ? String(payload.replyTo) : null,
        mentions,
        stance: String(payload.stance || (mentions.length ? '点名追问' : '定性引导')).trim().slice(0, 12),
        content,
        at: Date.now(),
      };
      room.chat.messages.push(msg);
      let autoWakeCount = 0;
      if (mentions.length) {
        room.chat.priorityQueue = Array.isArray(room.chat.priorityQueue) ? room.chat.priorityQueue : [];
        for (const m of mentions) {
          if (!room.chat.priorityQueue.includes(m.agentId)) room.chat.priorityQueue.push(m.agentId);
        }
        // 群聊暂停期间 @ 了某成员，自动唤醒被点名成员立即回应
        if (room.status === 'chat_paused' && !payload.noAutoWake) {
          autoWakeCount = mentions.length;
          room.chat.paused = false;
          room.chat.status = 'running';
          room.status = 'chat_running';
        }
      }
      room.updatedAt = Date.now();
      room.rev = (room.rev || 0) + 1;
      await store.saveRoom(room);
      try { broadcast(room); } catch {}
      if (autoWakeCount > 0) {
        startBackground(roomId, () => runChatTurns(room, autoWakeCount));
      }
      return room;
    });
    emitChains.set(roomId, task.catch(() => {}));
    return task;
  }

  async function controlChat(roomId, payload = {}) {
    const action = String(payload.action || '');
    // 暂停操作绝不能被正在运行的群聊锁阻塞：立即标记暂停并中止当前发言
    if (action === 'pause') {
      pausedRooms.add(roomId);
      const ctrl = controllers.get(roomId);
      if (ctrl) { try { ctrl.abort(); } catch {} controllers.delete(roomId); }
      const room = await store.loadRoom(roomId);
      if (!room) throw httpError('讨论不存在', 404);
      if (room.preset?.mode !== 'chat') throw httpError('仅群聊模式支持此操作', 400);
      room.chat = room.chat || newChat(room.chatRounds || 2);
      room.chat.paused = true;
      room.chat.speakingAgentId = null;
      room.chat.streamingText = '';
      room.chat.streamingPhase = '';
      room.chat.thinkingChars = 0;
      room.chat.status = 'paused';
      if (room.status === 'chat_running') room.status = 'chat_paused';
      await emit(room);
      return room;
    }
    return runExclusive(roomId, async () => {
      const room = await store.loadRoom(roomId);
      if (!room) throw httpError('讨论不存在', 404);
      if (room.preset?.mode !== 'chat') throw httpError('仅群聊模式支持此操作', 400);
      room.chat = room.chat || newChat(room.chatRounds || 2);
      if (action === 'step') {
        pausedRooms.delete(roomId);
        const count = Math.max(1, Math.min(8, Number(payload.count) || (room.participants?.length || room.models.length)));
        room.chat.paused = false;
        room.chat.status = 'running';
        room.status = 'chat_running';
        await emit(room);
        startBackground(roomId, () => runChatTurns(room, count));
        return room;
      }
      if (action === 'finish') {
        pausedRooms.add(roomId);
        const ctrl = controllers.get(roomId);
        if (ctrl) { try { ctrl.abort(); } catch {} controllers.delete(roomId); }
        room.chat.paused = true;
        room.chat.speakingAgentId = null;
        room.chat.streamingText = '';
        room.chat.status = 'complete';
        room.chat.endedAt = Date.now();
        room.review = room.review || newReview();
        room.review.status = 'running';
        room.review.startedAt = Date.now();
        room.status = 'reviewing';
        await emit(room);
        startBackground(roomId, async () => {
          let raw = '';
          let structured = null;
          let error = null;
          try {
            const arbiter = room.arbiterModel || room.hostModel;
            const result = await callHost(room, {
              purpose: `独立裁决整理群聊纪要（${modelName(arbiter)}）`,
              modelOverride: arbiter,
              stage: 'review',
              prompt: buildChatSummaryPrompt(room.preset, {
                topic: room.originalIdea,
                messages: room.chat.messages,
              }),
            });
            raw = String(result.text || '').trim();
            structured = normalizeReview(extractJson(raw));
            if (!structured) error = '纪要未返回结构化 JSON，已保留原文。';
          } catch (e) {
            error = errText(e);
            addWarning(room, `群聊纪要整理失败：${error}`);
          }
          room.review.raw = raw;
          room.review.structured = structured;
          room.review.error = error;
          room.review.endedAt = Date.now();
          room.review.durationMs = room.review.endedAt - room.review.startedAt;
          room.review.status = structured ? 'complete' : (raw ? 'raw_only' : 'error');
          room.status = 'awaiting_decision';
          await emit(room);
        });
        return room;
      }
      throw httpError('不支持的群聊控制动作', 400);
    });
  }

  async function startRoom(room) {
    // 群聊模式：跳过中立化与盲写，直接进入串行自由交锋
    if (room.preset?.mode === 'chat') {
      room.neutralTopic = room.originalIdea;
      await runChatTurns(room, (room.participants?.length || room.models.length) * (room.chatRounds || 2));
      return;
    }

    // 阶段 0：议题中立化（支持双盲两版对照）
    room.status = 'neutralizing';
    await emit(room);
    if (room.dualBlindHost && room.hostModelB && room.hostModelB !== room.hostModel) {
      room.neutralVersions = { a: null, b: null };
      const prompt = buildNeutralizePrompt(room.preset, room.originalIdea);
      const [resA, resB] = await Promise.allSettled([
        callHost(room, { purpose: `双盲提炼 A（${modelName(room.hostModel)}）`, modelOverride: room.hostModel, stage: 'neutralize', prompt }),
        callHost(room, { purpose: `双盲提炼 B（${modelName(room.hostModelB)}）`, modelOverride: room.hostModelB, stage: 'neutralize', prompt }),
      ]);
      const textA = resA.status === 'fulfilled' ? String(resA.value.text || '').trim() : '';
      const textB = resB.status === 'fulfilled' ? String(resB.value.text || '').trim() : '';
      room.neutralVersions = {
        a: { model: room.hostModel, name: modelName(room.hostModel), text: textA, error: resA.status === 'rejected' ? errText(resA.reason) : null },
        b: { model: room.hostModelB, name: modelName(room.hostModelB), text: textB, error: resB.status === 'rejected' ? errText(resB.reason) : null },
      };
      if (textA && textB) {
        room.neutralTopic = `### 主持人 A 提炼（${modelName(room.hostModel)}）\n${textA}\n\n---\n\n### 主持人 B 提炼（${modelName(room.hostModelB)}）\n${textB}`;
      } else {
        room.neutralTopic = textA || textB || room.originalIdea;
        if (!textA && !textB) addWarning(room, '双盲议题提炼均失败，退回用户的原始想法。');
      }
    } else {
      let neutral = '';
      try {
        const result = await callHost(room, {
          purpose: '原始议题中立化',
          stage: 'neutralize',
          prompt: buildNeutralizePrompt(room.preset, room.originalIdea),
        });
        neutral = String(result.text || '').trim();
      } catch (e) {
        addWarning(room, `主持人议题中立化失败，退回用户的原始想法：${errText(e)}`);
      }
      room.neutralTopic = neutral || room.originalIdea;
    }
    await emit(room);
    await runRound1(room);
  }

  /**
   * 创建房间并立即启动（不等待流程结束）。
   */
  async function createRoom(input = {}) {
    const idea = String(input.idea ?? '').trim();
    if (!idea) throw httpError('请先写下原始想法', 400);
    if (idea.length > MAX_IDEA) throw httpError(`原始想法过长（上限 ${MAX_IDEA} 字）`, 400);
    const presetId = String(input.presetId || 'scheme-b');
    const presetRaw = await store.getPreset(presetId);
    if (!presetRaw) throw httpError('找不到所选规则预设', 404);
    const preset = structuredClone(presetRaw);
    if (input.prompts && typeof input.prompts === 'object') {
      preset.prompts = preset.prompts || {};
      for (const k of ['chatFirst', 'chatReply', 'chatSummary']) {
        if (typeof input.prompts[k] === 'string' && input.prompts[k].trim()) {
          preset.prompts[k] = input.prompts[k].trim().slice(0, 30_000);
        }
      }
    }

    const diversityMode = input.diversityMode === 'same_model_agents' ? 'same_model_agents' : (preset.diversityMode || 'multi_model');
    const mutationMode = ['mutate', 'parallel', 'skip'].includes(input.mutationMode) ? input.mutationMode : (preset.mutationMode || 'mutate');
    const pruneGateMode = ['manual', 'countdown', 'auto'].includes(input.pruneGateMode)
      ? input.pruneGateMode
      : (['manual', 'countdown', 'auto'].includes(preset.pruneGateMode)
        ? preset.pruneGateMode
        : (preset.round1?.pauseAfter === false ? 'auto' : 'manual'));
    const pruneCountdownSec = Math.max(1, Math.min(120, Math.round(Number(input.pruneCountdownSec) || Number(preset.pruneCountdownSec) || 15)));
    const dualBlindHost = typeof input.dualBlindHost === 'boolean' ? input.dualBlindHost : Boolean(preset.dualBlindHost);
    const chatRounds = Math.max(1, Math.min(8, Math.round(Number(input.chatRounds) || preset.chatRounds || 2)));

    let models = preset.models;
    if (Array.isArray(input.models) && input.models.length) {
      models = sortModels(input.models.filter((id) => isKnownModel(id) && !FORBIDDEN_MODELS.has(id)));
    }
    models = sortModels(models.filter((id) => !FORBIDDEN_MODELS.has(id)));
    const participants = buildParticipants(input, models, diversityMode);
    if (diversityMode === 'multi_model' && models.length < 2) throw httpError('至少选择 2 个参与模型', 400);
    if (diversityMode === 'same_model_agents' && participants.length < 2) throw httpError('同模型隔离多 Agent 至少需要 2 个 Agent', 400);

    const hostModel = isKnownModel(input.hostModel) && !FORBIDDEN_MODELS.has(input.hostModel)
      ? input.hostModel
      : preset.hostModel;
    if (!isKnownModel(hostModel) || FORBIDDEN_MODELS.has(hostModel)) throw httpError('主持模型不可用', 400);
    const hostModelB = isKnownModel(input.hostModelB) && !FORBIDDEN_MODELS.has(input.hostModelB)
      ? input.hostModelB
      : (preset.hostModelB && isKnownModel(preset.hostModelB) ? preset.hostModelB : (models.find((m) => m !== hostModel) || hostModel));
    const arbiterModel = isKnownModel(input.arbiterModel) && !FORBIDDEN_MODELS.has(input.arbiterModel)
      ? input.arbiterModel
      : (preset.arbiterModel && isKnownModel(preset.arbiterModel) ? preset.arbiterModel : hostModel);

    const timeoutSec = Math.max(30, Math.min(900, Math.round(Number(input.timeoutSec) || preset.timeoutSec || 300)));
    const presetPool = Array.isArray(preset.round2?.pool) && preset.round2.pool.length
      ? preset.round2.pool
      : preset.models;
    const crossModels = sortModels([...presetPool, ...models]);

    const firstLine = idea.split('\n').find((line) => line.trim()) || idea;
    const rawTitle = String(input.title || '').trim() || firstLine.trim();
    const title = rawTitle.slice(0, 32) + (rawTitle.length > 32 ? '…' : '');
    const now = Date.now();
    const room = {
      id: `r-${now.toString(36)}-${randomUUID().slice(0, 6)}`,
      title,
      createdAt: now,
      updatedAt: now,
      rev: 0,
      status: preset.mode === 'chat' ? 'chat_running' : 'neutralizing',
      error: null,
      originalIdea: idea,
      neutralTopic: '',
      neutralVersions: null,
      diversityMode,
      dualBlindHost,
      mutationMode,
      pruneGateMode,
      pruneCountdownSec,
      autoAdvanceAt: null,
      autoAdvancePaused: false,
      chatRounds,
      participants,
      models,
      crossModels,
      hostModel,
      hostModelB,
      arbiterModel,
      timeoutSec,
      presetId: preset.id,
      preset: structuredClone(preset),
      userConstraints: '',
      round1: {
        status: 'pending', startedAt: null, endedAt: null, wallMs: null,
        nodes: {}, summary: newSummary(),
      },
      round2: newRound2(),
      review: newReview(),
      chat: preset.mode === 'chat' ? newChat(chatRounds) : null,
      usageLog: [],
      host: newHost(hostModel),
      finalDecision: null,
      warnings: [],
    };
    await store.saveRoom(room);
    // 异步并发提炼精炼短标题（不阻塞主流程；仅在未手填标题且原题较长时触发）
    if (!String(input.title || '').trim() && idea.length > 18) {
      setImmediate(async () => {
        try {
          const titlePrompt = `请把下面这段议题或背景提炼成一个 8–16 字的精炼中文短标题。只输出标题本身，不要引号、不要书名号、不要句号、不要任何解释：\n\n${idea.slice(0, 1200)}`;
          const res = await runner.run({
            model: hostModel,
            prompt: titlePrompt,
            timeoutSec: 25,
          });
          const cleaned = String(res?.text || '')
            .split('\n')
            .map((s) => s.trim())
            .find(Boolean) || '';
          const shortTitle = cleaned
            .replace(/^[#*\-\s「」『』《》"'“”【】]+/, '')
            .replace(/[「」『』《》"'“”【】。！!？?：:；;\s]+$/, '')
            .slice(0, 26);
          if (shortTitle.length >= 2) {
            room.title = shortTitle;
            room.aiTitle = shortTitle;
            const prev = emitChains.get(room.id) || Promise.resolve();
            const next = prev.catch(() => {}).then(async () => {
              const latest = await store.loadRoom(room.id);
              if (!latest) return;
              latest.title = shortTitle;
              latest.aiTitle = shortTitle;
              latest.updatedAt = Date.now();
              latest.rev = (latest.rev || 0) + 1;
              await store.saveRoom(latest);
              try { broadcast(latest); } catch {}
            });
            emitChains.set(room.id, next.catch(() => {}));
          }
        } catch {}
      });
    }
    startBackground(room.id, () => startRoom(room));
    return room;
  }

  /**
   * 审阅点 1：提交剪枝结果。
   * action = 'mutate' 启动交叉变异（后台）；action = 'end' 直接结束。
   */
  async function submitPrune(roomId, payload = {}) {
    return runExclusive(roomId, async () => {
      const room = await store.loadRoom(roomId);
      if (!room) throw httpError('讨论不存在', 404);
      if (room.status !== 'awaiting_prune') {
        throw httpError(`当前状态（${room.status}）不能提交剪枝`, 409);
      }
      clearAutoAdvance(roomId);
      room.autoAdvanceAt = null;
      room.autoAdvancePaused = false;
      const cards = room.round1?.summary?.cards || [];
      if (!cards.length) throw httpError('没有可剪枝的观点', 400);
      const decisions = payload.decisions && typeof payload.decisions === 'object' ? payload.decisions : {};
      for (const card of cards) {
        const d = decisions[card.id];
        if (d && typeof d === 'object') {
          if (d.status === 'keep' || d.status === 'drop') card.status = d.status;
          if (typeof d.note === 'string') card.note = d.note.trim().slice(0, 500);
        } else if (d === 'keep' || d === 'drop') {
          card.status = d;
        }
        if (card.status !== 'keep') card.status = 'drop';
      }
      room.userConstraints = String(payload.constraints ?? '').trim().slice(0, MAX_CONSTRAINTS);
      const rawAction = payload.action;
      const action = ['end', 'skip'].includes(rawAction)
        ? 'end'
        : rawAction === 'parallel'
          ? 'parallel'
          : rawAction === 'mutate'
            ? 'mutate'
            : null;
      if (!action) throw httpError('action 必须是 mutate、parallel 或 end', 400);

      if (action === 'end') {
        room.mutationMode = 'skip';
        room.status = 'ended';
        room.endedAt = Date.now();
        await emit(room);
        return room;
      }

      const kept = cards.filter((c) => c.status === 'keep');
      if (!kept.length) throw httpError('至少保留一个观点种子，才能进入下一步', 400);

      if (action === 'parallel') {
        await runParallelPresent(room);
        return room;
      }
      if (!room.preset?.round2?.enabled) throw httpError('当前规则未启用交叉变异轮', 400);
      const pool = sortModels(Array.isArray(room.crossModels) && room.crossModels.length ? room.crossModels : room.models);
      const impossible = kept.filter((c) => c.sources?.length && !pool.some((m) => !c.sources.includes(m)));
      if (impossible.length) {
        throw httpError(
          `种子 ${impossible.map((c) => c.id).join('、')} 的原作者覆盖了全部交叉候选节点，无法满足“绝不交回原作者”。请淘汰它，或在自定义规则里增加交叉候选节点。`,
          400,
        );
      }
      room.status = 'assigning';
      await emit(room);
      startBackground(roomId, () => runMutation(room));
      return room;
    });
  }

  async function recordDecision(roomId, payload = {}) {
    return runExclusive(roomId, async () => {
      const room = await store.loadRoom(roomId);
      if (!room) throw httpError('讨论不存在', 404);
      if (!['awaiting_decision', 'ended'].includes(room.status)) {
        throw httpError(`当前状态（${room.status}）还不能记录最终决定`, 409);
      }
      const decision = String(payload.decision ?? '').trim().slice(0, MAX_CONSTRAINTS);
      const note = String(payload.note ?? '').trim().slice(0, MAX_CONSTRAINTS);
      if (!decision && !note) throw httpError('请填写你的决定或备注', 400);
      room.finalDecision = { decision, note, at: Date.now() };
      room.status = 'done';
      room.endedAt = room.endedAt || Date.now();
      await emit(room);
      return room;
    });
  }

  async function stopRoom(roomId) {
    clearAutoAdvance(roomId);
    const ctrl = controllers.get(roomId);
    if (ctrl) { try { ctrl.abort(); } catch {} controllers.delete(roomId); }
    const room = await store.loadRoom(roomId);
    if (!room) throw httpError('讨论不存在', 404);
    if (['done', 'ended'].includes(room.status)) return room;
    room.status = 'ended';
    room.endedAt = Date.now();
    room.paused = false;
    room.autoAdvanceAt = null;
    if (room.chat) {
      room.chat.paused = true;
      room.chat.speakingAgentId = null;
      room.chat.status = 'ended';
      room.chat.endedAt = room.chat.endedAt || Date.now();
    }
    if (room.host?.status === 'running') {
      room.host.status = 'idle';
      room.host.purpose = null;
    }
    for (const key of ['round1', 'round2']) {
      const stage = room[key];
      if (!stage) continue;
      if (stage.status === 'running' || stage.status === 'assigning') {
        stage.status = 'complete_with_errors';
        stage.endedAt = stage.endedAt || Date.now();
      }
      for (const node of Object.values(stage.nodes || {})) {
        if (node.status === 'queued' || node.status === 'running') {
          node.status = 'error';
          node.error = '已手动终止';
          node.endedAt = Date.now();
          if (node.startedAt) node.durationMs = node.endedAt - node.startedAt;
        }
      }
    }
    addWarning(room, '讨论已由用户手动终止，已完成内容已保留。');
    await emit(room);
    return room;
  }

  async function pauseRoom(roomId) {
    clearAutoAdvance(roomId);
    const room = await store.loadRoom(roomId);
    if (!room) throw httpError('讨论不存在', 404);
    if (room.preset?.mode === 'chat') {
      return controlChat(roomId, { action: 'pause' });
    }
    room.paused = true;
    room.autoAdvanceAt = null;
    room.autoAdvancePaused = true;
    addWarning(room, '已请求暂停：当前节点完成后将停在下一审阅点，或可直接终止。');
    await emit(room);
    return room;
  }

  /** 控制深度碰撞第 1 轮后的自动推进：取消倒计时、立即推进，或在运行中动态切换推进策略。 */
  async function controlAutoAdvance(roomId, payload = {}) {
    const action = String(payload.action || '');
    const room = await store.loadRoom(roomId);
    if (!room) throw httpError('讨论不存在', 404);
    if (room.preset?.mode === 'chat') throw httpError('仅深度碰撞模式支持此操作', 400);

    if (action === 'cancel') {
      clearAutoAdvance(roomId);
      room.autoAdvanceAt = null;
      room.autoAdvancePaused = true;
      await emit(room);
      return room;
    }

    if (action === 'now') {
      if (room.status !== 'awaiting_prune') {
        throw httpError(`当前状态（${room.status}）不能立即推进`, 409);
      }
      clearAutoAdvance(roomId);
      room.autoAdvanceAt = null;
      room.autoAdvancePaused = false;
      room.status = 'assigning';
      await emit(room);
      startBackground(roomId, () => autoAdvanceAfterRound1(room));
      return room;
    }

    if (action === 'update') {
      const mode = ['manual', 'countdown', 'auto'].includes(payload.pruneGateMode)
        ? payload.pruneGateMode
        : (room.pruneGateMode || 'manual');
      const sec = payload.pruneCountdownSec != null
        ? Math.max(1, Math.min(120, Math.round(Number(payload.pruneCountdownSec) || 15)))
        : (room.pruneCountdownSec || 15);
      room.pruneGateMode = mode;
      room.pruneCountdownSec = sec;
      room.paused = false;

      if (room.status === 'awaiting_prune') {
        if (mode === 'manual') {
          clearAutoAdvance(roomId);
          room.autoAdvanceAt = null;
          room.autoAdvancePaused = true;
          await emit(room);
          return room;
        }
        if (mode === 'countdown') {
          room.autoAdvanceAt = Date.now() + sec * 1000;
          room.autoAdvancePaused = false;
          await emit(room);
          scheduleAutoAdvance(roomId, sec);
          return room;
        }
        if (mode === 'auto') {
          clearAutoAdvance(roomId);
          room.autoAdvanceAt = null;
          room.autoAdvancePaused = false;
          room.status = 'assigning';
          await emit(room);
          startBackground(roomId, () => autoAdvanceAfterRound1(room));
          return room;
        }
      }
      await emit(room);
      return room;
    }

    throw httpError('不支持的推进控制动作', 400);
  }

  async function archiveRoom(roomId, archived = true) {
    const room = await store.loadRoom(roomId);
    if (!room) throw httpError('讨论不存在', 404);
    room.archived = Boolean(archived);
    room.archivedAt = room.archived ? Date.now() : null;
    await emit(room);
    return room;
  }

  /** 中途调整房间阵容/模型：群聊支持随时拉人/踢人/换底层模型/换纪要模型；深度碰撞支持换二轮池与裁决模型。 */
  async function updateRoster(roomId, payload = {}) {
    const prev = emitChains.get(roomId) || Promise.resolve();
    const task = prev.catch(() => {}).then(async () => {
      const room = await store.loadRoom(roomId);
      if (!room) throw httpError('讨论不存在', 404);
      if (['done', 'ended'].includes(room.status)) throw httpError('讨论已结束，无法调整模型', 409);

      const notices = [];
      if (room.preset?.mode === 'chat') {
        room.participants = Array.isArray(room.participants) && room.participants.length
          ? room.participants
          : room.models.map((m, idx) => ({
            agentId: m, model: m, label: modelName(m),
            chatAlias: anonymousAlias('', m, idx), badge: '', persona: '',
          }));
        room.chat = room.chat || newChat(room.chatRounds || 2);

        if (payload.addParticipant) {
          const add = payload.addParticipant;
          const model = String(add.model || '').trim();
          if (!isAvailableModel(model)) throw httpError(`模型不可用：${model}`, 400);
          const existingIds = new Set(room.participants.map((p) => p.agentId));
          let agentId = existingIds.has(model) ? `${model}#${room.participants.length + 1}` : model;
          while (existingIds.has(agentId)) agentId = `${model}#${Math.random().toString(36).slice(2, 6)}`;
          const rawLabel = String(add.label || '').trim();
          const existingAliases = new Set(room.participants.map((p) => p.chatAlias));
          let alias = anonymousAlias(rawLabel, model, room.participants.length);
          let suffix = 2;
          while (existingAliases.has(alias)) {
            alias = `${anonymousAlias(rawLabel, model, room.participants.length + suffix)}${suffix}`;
            suffix += 1;
          }
          room.participants.push({
            agentId,
            model,
            label: rawLabel || modelName(model),
            chatAlias: alias,
            badge: String(add.badge || '').trim().slice(0, 20),
            persona: String(add.persona || '').trim().slice(0, 200),
          });
          notices.push(`群主邀请了「${alias}」加入讨论`);
        }

        if (payload.removeAgentId) {
          const targetId = String(payload.removeAgentId);
          if (room.participants.length <= 1) throw httpError('群聊至少需要保留 1 位成员', 400);
          const idx = room.participants.findIndex((p) => p.agentId === targetId);
          if (idx === -1) throw httpError('未找到该成员', 404);
          const [removed] = room.participants.splice(idx, 1);
          notices.push(`群主将「${removed.chatAlias || removed.label}」移出了讨论`);
        }

        if (payload.updateParticipant) {
          const upd = payload.updateParticipant;
          const target = room.participants.find((p) => p.agentId === String(upd.agentId || ''));
          if (!target) throw httpError('未找到该成员', 404);
          if (upd.model != null) {
            const m = String(upd.model).trim();
            if (!isAvailableModel(m)) throw httpError(`模型不可用：${m}`, 400);
            if (target.model !== m) {
              target.model = m;
              notices.push(`群主为「${target.chatAlias || target.label}」切换了底层模型`);
            }
          }
          if (upd.badge != null) target.badge = String(upd.badge).trim().slice(0, 20);
          if (upd.persona != null) target.persona = String(upd.persona).trim().slice(0, 200);
        }

        room.models = [...new Set(room.participants.map((p) => p.model))];
      } else {
        if (Array.isArray(payload.crossModels)) {
          const valid = [...new Set(payload.crossModels.map((m) => String(m).trim()).filter((m) => isAvailableModel(m)))];
          if (!valid.length) throw httpError('第 2 轮模型池至少需要 1 个可用模型', 400);
          room.crossModels = sortModels(valid);
        }
      }

      if (payload.arbiterModel != null) {
        const am = String(payload.arbiterModel).trim();
        if (!isAvailableModel(am)) throw httpError(`裁决/纪要模型不可用：${am}`, 400);
        room.arbiterModel = am;
      }
      if (payload.hostModel != null) {
        const hm = String(payload.hostModel).trim();
        if (!isAvailableModel(hm)) throw httpError(`主持模型不可用：${hm}`, 400);
        room.hostModel = hm;
      }

      if (room.preset?.mode === 'chat' && notices.length) {
        room.chat.messages.push({
          id: nextChatMsgId(room.chat.messages),
          role: 'system',
          round: room.chat.currentRound || 1,
          agentId: 'system',
          model: 'system',
          name: '群聊通知',
          content: notices.join('；'),
          at: Date.now(),
        });
      }

      room.updatedAt = Date.now();
      room.rev = (room.rev || 0) + 1;
      await store.saveRoom(room);
      try { broadcast(room); } catch {}
      return room;
    });
    emitChains.set(roomId, task.catch(() => {}));
    return task;
  }

  /** 深度碰撞第 1 轮结束后，追加一个新模型（或角色槽位）补答第 1 轮并重新汇总。 */
  async function appendRound1Model(roomId, payload = {}) {
    return runExclusive(roomId, async () => {
      const room = await store.loadRoom(roomId);
      if (!room) throw httpError('讨论不存在', 404);
      if (room.preset?.mode === 'chat') throw httpError('群聊模式请使用成员调整接口', 400);
      if (!['awaiting_prune', 'interrupted', 'error'].includes(room.status)) {
        throw httpError('仅可在第 1 轮完成后的「观点挑选」阶段追加模型补答', 409);
      }
      clearAutoAdvance(roomId);
      room.autoAdvanceAt = null;
      const model = String(payload.model || '').trim();
      if (!isAvailableModel(model)) throw httpError(`模型不可用：${model}`, 400);

      room.participants = Array.isArray(room.participants) && room.participants.length
        ? room.participants
        : room.models.map((m) => ({ agentId: m, model: m, label: modelName(m), badge: '', persona: '' }));
      const existingIds = new Set([
        ...room.participants.map((p) => p.agentId),
        ...Object.keys(room.round1?.nodes || {}),
      ]);
      let agentId = existingIds.has(model) ? `${model}#${room.participants.length + 1}` : model;
      while (existingIds.has(agentId)) agentId = `${model}#${Math.random().toString(36).slice(2, 6)}`;

      const label = String(payload.label || '').trim() || (agentId === model ? modelName(model) : `${modelName(model)} · 新视角`);
      const participant = {
        agentId,
        model,
        label,
        badge: String(payload.badge || '').trim().slice(0, 20),
        persona: String(payload.persona || '').trim().slice(0, 200),
      };
      room.participants.push(participant);
      if (!room.models.includes(model)) room.models = sortModels([...room.models, model]);
      if (!room.crossModels.includes(model)) room.crossModels = sortModels([...room.crossModels, model]);

      room.round1 = room.round1 || newStage();
      room.round1.nodes = room.round1.nodes || {};
      const node = makeNode(model, { agentId, label: participant.label, badge: participant.badge, persona: participant.persona });
      room.round1.nodes[agentId] = node;
      room.round1.status = 'running';
      room.status = 'round1_running';
      await emit(room);

      startBackground(roomId, async () => {
        const prompt = buildNodePrompt({
          preset: room.preset,
          roundKey: 'round1',
          topic: room.neutralTopic || room.originalIdea,
          constraints: '',
          seeds: [],
          useRoles: Boolean(room.preset.round1?.useRoles),
          participant,
          prior: [],
        });
        await executeNode(room, node, prompt, 'round1');
        room.round1.status = Object.values(room.round1.nodes).some((n) => n.status === 'error' || n.status === 'timeout')
          ? 'complete_with_errors'
          : 'complete';
        await emit(room);
        await summarizeRound1(room);
      });

      return room;
    });
  }

  /** 深度碰撞第 1 轮结束后，用当前（或刚更换的）主持人重新汇总第 1 轮全部已有节点。 */
  async function resummarizeRound1(roomId) {
    return runExclusive(roomId, async () => {
      const room = await store.loadRoom(roomId);
      if (!room) throw httpError('讨论不存在', 404);
      if (room.preset?.mode === 'chat') throw httpError('群聊模式不支持此操作', 400);
      if (!['awaiting_prune', 'interrupted', 'error'].includes(room.status)) {
        throw httpError('仅可在第 1 轮完成后的「观点挑选」阶段重新汇总', 409);
      }
      clearAutoAdvance(roomId);
      room.autoAdvanceAt = null;
      const successCount = Object.values(room.round1?.nodes || {}).filter((n) => n.status === 'done' && n.output).length;
      if (!successCount) throw httpError('第 1 轮尚无有效观点，无法重新汇总', 409);
      room.status = 'summarizing';
      await emit(room);
      startBackground(roomId, () => summarizeRound1(room));
      return room;
    });
  }

  async function getRoom(roomId) {
    return store.loadRoom(roomId);
  }

  return {
    createRoom,
    submitPrune,
    recordDecision,
    postChatMessage,
    controlChat,
    updateRoster,
    appendRound1Model,
    resummarizeRound1,
    stopRoom,
    pauseRoom,
    controlAutoAdvance,
    archiveRoom,
    getRoom,
    buildMarkdown: null, // 由 export.mjs 提供；server 组合
  };
}
