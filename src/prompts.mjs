/**
 * Prompt 组装。所有模板的占位符都在这里被替换成一次性的自包含任务书；
 * 交给发散节点的内容不携带其他会话历史，也不携带其他节点的私有输出。
 */
import { modelName, modelShort } from './models.mjs';

export function fillTemplate(template, vars) {
  let out = String(template ?? '');
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{{${key}}}`, value == null ? '' : String(value));
  }
  // 未知占位符直接移除，避免把 {{xxx}} 原样送到模型面前。
  return out.replace(/\{\{[^{}]+\}\}/g, '').trim();
}

export function modelMapText(modelIds) {
  return modelIds.map((id) => `- ${modelShort(id)} · ${modelName(id)} (${id})`).join('\n');
}

export function nodeArray(nodes) {
  if (Array.isArray(nodes)) return nodes;
  if (!nodes || typeof nodes !== 'object') return [];
  return Object.values(nodes);
}

export function formatPersonaBlock(participant, { anonymous = false } = {}) {
  if (!participant) return '';
  const parts = [];
  const displayName = anonymous
    ? (participant.chatAlias || participant.badge || '')
    : (participant.label && participant.label !== modelName(participant.model) ? participant.label : (participant.badge || ''));
  if (displayName) parts.push(`你在群里的身份：${displayName}`);
  if (participant.persona && String(participant.persona).trim()) {
    parts.push(`你的视角与说话风格：${String(participant.persona).trim()}`);
  }
  if (!parts.length) return '';
  return `\n<你的身份与特性>\n${parts.join('\n')}\n请保持上述立场与风格自然发言，不要刻意自夸或表演口头禅。\n</你的身份与特性>\n`;
}

export function formatRawOutputs(nodes) {
  return nodeArray(nodes).map((node) => {
    const label = node.label || node.name || modelName(node.model);
    const id = node.model;
    const tag = node.agentId && node.agentId !== id ? `${node.agentId} / ${id}` : id;
    if (node.status === 'done' && node.output) {
      return `### ${label} (${tag})\n${String(node.output).trim()}`;
    }
    const why = node.error || node.status || '无输出';
    return `### ${label} (${tag})\n[该节点未成功返回：${why}]`;
  }).join('\n\n');
}

/** 供交叉变异 prompt 使用：不暴露种子原作者，避免模型按“面子”而不是内容作答。 */
export function formatSeeds(cards, { withSources = false } = {}) {
  return cards.map((card) => {
    const lines = [`- [${card.id}] ${card.statement}`];
    if (card.coreLogic) lines.push(`  核心逻辑：${card.coreLogic}`);
    if (card.premise) lines.push(`  最大前提：${card.premise}`);
    if (withSources) lines.push(`  来源：${(card.sources || []).map((s) => modelName(s)).join(' / ') || '未标注'}`);
    if (withSources && card.note) lines.push(`  用户批注：${card.note}`);
    return lines.join('\n');
  }).join('\n');
}

export function formatPrior(prior) {
  if (!prior || !prior.length) return '（无——本节点开始前没有公开输出）';
  return prior.map((item) => `### ${item.name} (${item.model})\n${String(item.output || '').trim()}`).join('\n\n');
}

export function buildNeutralizePrompt(preset, idea) {
  return fillTemplate(preset.prompts.neutralize, { idea });
}

export function buildSummaryPrompt(preset, { topic, nodes, models }) {
  const list = nodeArray(nodes);
  return fillTemplate(preset.prompts.summary, {
    topic,
    modelCount: String(list.length),
    modelMap: modelMapText(models),
    rawOutputs: formatRawOutputs(list),
  });
}

export function buildAssignmentPrompt(preset, { topic, constraints, seeds, models, assignmentCount }) {
  const seedsJson = JSON.stringify(seeds.map((card) => ({
    id: card.id,
    statement: card.statement,
    coreLogic: card.coreLogic || '',
    premise: card.premise || '',
    sources: card.sources || [],
    note: card.note || '',
  })), null, 2);
  return fillTemplate(preset.prompts.assign, {
    topic,
    constraints: constraints || '（无）',
    seedsJson,
    modelMap: modelMapText(models),
    assignmentCount: String(assignmentCount),
  });
}

/**
 * 构造某个发散节点的任务书。
 * prior 只会在 staging 规则允许公开可见时非空；由 orchestrator 负责控制。
 */
export function buildNodePrompt({
  preset, roundKey, topic, constraints = '', seeds = [], assignment = null, prior = '', useRoles = false, participant = null,
}) {
  const stage = preset[roundKey] || {};
  const role = useRoles && assignment?.role ? assignment.role : (participant?.label || '无固定人设，保持独立判断');
  const task = useRoles && assignment?.task
    ? assignment.task
    : '基于原始议题与保留的种子，独立给出你的判断';
  const relevantCards = roundKey === 'round2' && assignment?.seedIds?.length
    ? seeds.filter((card) => assignment.seedIds.includes(card.id))
    : seeds;
  const seedsText = relevantCards.length
    ? formatSeeds(relevantCards, { withSources: false })
    : '（本轮没有需要嫁接的种子；请直接基于原始议题作答）';
  const hasPrior = Array.isArray(prior) ? prior.length > 0 : Boolean(String(prior || '').trim());
  const priorText = hasPrior ? formatPrior(prior) : '';
  let text = fillTemplate(stage.promptTemplate, {
    topic,
    constraints: constraints || '（无）',
    seeds: seedsText,
    role,
    task,
    prior: priorText,
    personaBlock: formatPersonaBlock(participant),
    round: stage.label || roundKey,
  });
  if (!hasPrior) {
    text = text.replace(/\n*<此前公开输出[^>]*>[\s\S]*?<\/此前公开输出>\n*/g, '\n\n');
  }
  return text;
}

/**
 * 群聊历史格式化：
 *  - 严格隐藏底层模型 ID 与模型名，不让参与者知道对方是 AI/模型；
 *  - 滑动窗口防 O(N^2) Token 膨胀：消息数超过 windowSize（默认 10）时，
 *    早期成员发言折叠为单行摘要，但始终完整保留全部人类群主引导 + 最近 windowSize 条完整原文。
 */
export function formatChatHistory(messages, { windowSize = 10 } = {}) {
  const valid = Array.isArray(messages) ? messages.filter((m) => m.role !== 'system') : [];
  if (!valid.length) return '（讨论刚刚开始，还没有人发言。）';
  const formatFull = (m) => {
    const who = m.role === 'human'
      ? '【群主 / 引导者】'
      : `${m.chatAlias || m.label || '成员'}${m.badge ? `（${m.badge}）` : ''}`;
    const reply = m.replyTo ? ` ↪回复 ${m.replyTo}` : '';
    const stance = m.stance ? ` · ${m.stance}` : '';
    return `[${m.id}] ${who}${reply}${stance}：\n${String(m.content || '').trim()}`;
  };
  if (valid.length <= windowSize) {
    return valid.map(formatFull).join('\n\n');
  }
  const splitIdx = valid.length - windowSize;
  const older = valid.slice(0, splitIdx);
  const recent = valid.slice(splitIdx);
  const olderLines = older.map((m) => {
    if (m.role === 'human') return formatFull(m);
    const who = `${m.chatAlias || m.label || '成员'}${m.badge ? `（${m.badge}）` : ''}`;
    const raw = String(m.content || '').replace(/\s+/g, ' ').trim();
    const snippet = raw.length > 56 ? `${raw.slice(0, 56)}…` : raw;
    return `- [${m.id}] ${who}（${m.stance || '观点'}）：${snippet}`;
  });
  return `【早期讨论要点折叠（共 ${older.length} 条；群主引导已完整保留）】\n${olderLines.join('\n')}\n\n【近期完整讨论（最近 ${recent.length} 条）】\n${recent.map(formatFull).join('\n\n')}`;
}

export function buildChatTurnPrompt(preset, { topic, messages, participant, isFirst, mentionedByHuman = false }) {
  const tpl = isFirst
    ? (preset.prompts?.chatFirst || preset.round1?.promptTemplate)
    : (preset.prompts?.chatReply || preset.prompts?.chatFirst);
  let text = fillTemplate(tpl, {
    topic,
    personaBlock: formatPersonaBlock(participant, { anonymous: true }),
    history: formatChatHistory(messages),
  });
  if (mentionedByHuman) {
    const alias = participant?.chatAlias || participant?.label || '你';
    text += `\n\n【点名提醒】群主刚刚在群聊中专门 @了你（${alias}），请优先直接回应群主的点名提问或引导，并在 replyTo 中填写群主这条消息的 ID。`;
  }
  return text;
}

export function buildChatSummaryPrompt(preset, { topic, messages }) {
  return fillTemplate(preset.prompts?.chatSummary || preset.prompts?.review, {
    topic,
    history: formatChatHistory(messages),
  });
}

export function buildReviewPrompt(preset, { topic, constraints, seeds, nodes, assignments, models }) {
  const list = nodeArray(nodes);
  const assignmentByModel = new Map((assignments || []).map((a) => [a.model, a]));
  const mutations = list.map((node) => {
    const a = assignmentByModel.get(node.model);
    const name = node.name || modelName(node.model);
    const head = `### ${a?.role ? `[${a.role}] ` : ''}${name} (${node.model})`;
    const taskLine = a?.task ? `\n任务：${a.task}` : '';
    if (node.status === 'done' && node.output) {
      return `${head}${taskLine}\n\n${String(node.output).trim()}`;
    }
    return `${head}${taskLine}\n\n[该节点未成功返回：${node.error || node.status || '无输出'}]`;
  }).join('\n\n');
  return fillTemplate(preset.prompts.review, {
    topic,
    constraints: constraints || '（无）',
    seeds: formatSeeds(seeds, { withSources: true }),
    mutations,
    modelMap: modelMapText(models),
  });
}
