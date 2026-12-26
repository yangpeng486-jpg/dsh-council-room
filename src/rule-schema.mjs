/** 规则预设的输入校验与归一化（界面编辑 / API 写入共用）。 */
import { randomUUID } from 'node:crypto';
import { isKnownModel, sortModels } from './models.mjs';
import { BUILTIN_PRESETS, PROMPT_DEFAULTS } from './presets.mjs';

const ORDERS = new Set(['parallel', 'groups', 'relay']);
const VISIBILITIES = new Set(['isolated', 'all', 'selected']);
const MODES = new Set(['full', 'lite', 'chat']);
const DIVERSITY_MODES = new Set(['multi_model', 'same_model_agents']);
const MUTATION_MODES = new Set(['mutate', 'parallel', 'skip']);
const PRUNE_GATE_MODES = new Set(['manual', 'countdown', 'auto']);
export const FORBIDDEN_MODELS = new Set(['deepseek-v4-pro']);

function text(value, fallback = '', max = 30_000) {
  const s = String(value ?? '').replace(/\r\n/g, '\n').trim();
  return (s || fallback).slice(0, max);
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function cleanModelList(value) {
  const list = Array.isArray(value) ? value : [];
  return sortModels(list.filter((id) => typeof id === 'string' && isKnownModel(id) && !FORBIDDEN_MODELS.has(id)));
}

function normalizeStage(input, fallback, models, stage) {
  const src = input && typeof input === 'object' ? input : {};
  const order = ORDERS.has(src.order) ? src.order : fallback.order;
  const visibility = VISIBILITIES.has(src.visibility) ? src.visibility : fallback.visibility;
  const toGroups = (value) => {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const group of value) {
      const items = cleanModelList(Array.isArray(group) ? group : [group]);
      if (items.length) out.push(items);
    }
    return out;
  };
  const out = {
    label: text(src.label, fallback.label, 120),
    order,
    groups: toGroups(src.groups),
    relayOrder: cleanModelList(src.relayOrder),
    visibility,
    pauseAfter: bool(src.pauseAfter, fallback.pauseAfter),
    useRoles: bool(src.useRoles, fallback.useRoles),
    promptTemplate: text(src.promptTemplate, fallback.promptTemplate, 30_000),
  };
  if (stage === 'round2') {
    out.enabled = bool(src.enabled, fallback.enabled ?? true);
    out.assignmentCount = Math.max(3, Math.min(4, Math.round(Number(src.assignmentCount) || fallback.assignmentCount || 4)));
    // 交叉变异候选池：自定义规则不指定时退回本规则的参与模型；
    // 内置方案显式带完整默认池，因此轻量模式的首轮子集也能找到非原作者。
    const pool = cleanModelList(src.pool);
    out.pool = pool.length ? pool : [...models];
  }
  // 分组 / 接力只保留模型池内的模型；模型池之外的一律剔除，避免误发给未接入模型
  out.groups = out.groups.map((g) => g.filter((id) => models.includes(id))).filter((g) => g.length);
  out.relayOrder = out.relayOrder.filter((id) => models.includes(id));
  return out;
}

/**
 * 归一化一个自定义规则预设。内置预设不经过这里写入，只作为复制来源。
 * @param {object} input
 * @param {{ id?: string }} [opts]
 */
export function normalizeCustomPreset(input, opts = {}) {
  if (!input || typeof input !== 'object') {
    const error = new Error('规则预设格式不正确');
    error.status = 400;
    throw error;
  }
  const base = structuredClone(BUILTIN_PRESETS[0]);
  const models = cleanModelList(input.models);
  if (models.length < 2) {
    const error = new Error('至少选择 2 个参与模型');
    error.status = 400;
    throw error;
  }
  let id = String(opts.id ?? input.id ?? '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,60}$/.test(id) || BUILTIN_PRESETS.some((p) => p.id === id)) {
    id = `custom-${randomUUID().slice(0, 8)}`;
  }
  const hostModel = isKnownModel(input.hostModel) && !FORBIDDEN_MODELS.has(input.hostModel)
    ? input.hostModel
    : (models.includes(base.hostModel) ? base.hostModel : models[0]);
  const timeoutSec = Math.max(30, Math.min(900, Math.round(Number(input.timeoutSec) || 300)));
  const promptsInput = input.prompts && typeof input.prompts === 'object' ? input.prompts : {};
  const prompts = {};
  for (const key of ['neutralize', 'summary', 'assign', 'review', 'chatFirst', 'chatReply', 'chatSummary']) {
    prompts[key] = text(promptsInput[key], base.prompts[key] || PROMPT_DEFAULTS[key] || '', 30_000);
  }
  const arbiterModel = isKnownModel(input.arbiterModel) && !FORBIDDEN_MODELS.has(input.arbiterModel)
    ? input.arbiterModel
    : hostModel;
  const hostModelB = isKnownModel(input.hostModelB) && !FORBIDDEN_MODELS.has(input.hostModelB)
    ? input.hostModelB
    : (models.find((m) => m !== hostModel) || hostModel);
  return {
    id,
    builtin: false,
    name: text(input.name, '未命名规则', 80),
    description: text(input.description, '', 500),
    mode: MODES.has(input.mode) ? input.mode : 'full',
    diversityMode: DIVERSITY_MODES.has(input.diversityMode) ? input.diversityMode : 'multi_model',
    dualBlindHost: bool(input.dualBlindHost, true),
    hostModelB,
    arbiterModel,
    mutationMode: MUTATION_MODES.has(input.mutationMode) ? input.mutationMode : 'mutate',
    pruneGateMode: PRUNE_GATE_MODES.has(input.pruneGateMode)
      ? input.pruneGateMode
      : (input.round1?.pauseAfter === false ? 'auto' : 'manual'),
    pruneCountdownSec: Math.max(1, Math.min(120, Math.round(Number(input.pruneCountdownSec) || 15))),
    chatRounds: Math.max(1, Math.min(8, Math.round(Number(input.chatRounds) || 2))),
    models,
    hostModel,
    timeoutSec,
    round1: normalizeStage(input.round1, base.round1, models, 'round1'),
    round2: normalizeStage(input.round2, base.round2, models, 'round2'),
    prompts,
  };
}

export function isBuiltinPresetId(id) {
  return BUILTIN_PRESETS.some((p) => p.id === id);
}

export { PROMPT_DEFAULTS };
