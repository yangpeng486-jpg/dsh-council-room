/**
 * 参与模型池 & 动态导入 DSH 模型选择器。
 *
 * 1. 内置基础元数据（颜色、缩写、展示名），确保离线/测试环境稳定。
 * 2. 运行时动态扫描：
 *    - DSH 宿主模式（plugin）：读取 ctx.get('llm') / agentDefaultModel 当前可用模型；
 *    - 独立服务模式：读取 ~/.dsh/.workbuddy-roster-seen.{cn,global}.json 以及 agy-next 可用性。
 * 3. 默认排除 deepseek-v4-pro。
 * 4. 内置角色 / 身份预设（Personas），支持给每个模型/Agent 指定身份与特性。
 */
import { readFile, access } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const FORBIDDEN_MODEL_IDS = new Set(['deepseek-v4-pro']);

const PALETTE = [
  { color: '#3f6fe0', tint: '#eaf0ff' },
  { color: '#6a4fd8', tint: '#f0edff' },
  { color: '#0a8f7d', tint: '#e5f7f3' },
  { color: '#d95f35', tint: '#fff0e8' },
  { color: '#b83882', tint: '#fdebf5' },
  { color: '#76871f', tint: '#f4f8e4' },
  { color: '#c56a21', tint: '#fff3e3' },
  { color: '#2d8fbf', tint: '#e7f5fc' },
  { color: '#5b53a8', tint: '#eeecff' },
  { color: '#2f7f5f', tint: '#e6f4ed' },
];

export const BASE_MODEL_POOL = [
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini Hydrogen',
    short: 'G',
    color: '#3f6fe0',
    tint: '#eaf0ff',
    vendor: 'Google · Antigravity',
    provider: 'agy-next',
    default: true,
    note: '默认池节点',
  },
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    short: 'D',
    color: '#6a4fd8',
    tint: '#f0edff',
    vendor: 'DeepSeek · WorkBuddy',
    provider: 'workbuddy',
    default: true,
    note: '默认池节点',
  },
  {
    id: 'hy4std',
    name: 'Hy4',
    short: 'H',
    color: '#0a8f7d',
    tint: '#e5f7f3',
    vendor: '腾讯混元 · WorkBuddy',
    provider: 'workbuddy',
    default: true,
    note: '默认池节点',
  },
  {
    id: 'kimi-k3-1',
    name: 'Kimi K3',
    short: 'K',
    color: '#d95f35',
    tint: '#fff0e8',
    vendor: '月之暗面 · WorkBuddy',
    provider: 'workbuddy',
    default: true,
    note: '默认池节点；备选 kimi-k3.1-pro',
  },
  {
    id: 'minimax-m4',
    name: 'MiniMax M4',
    short: 'M',
    color: '#b83882',
    tint: '#fdebf5',
    vendor: 'MiniMax · WorkBuddy',
    provider: 'workbuddy',
    default: true,
    note: '默认池节点',
  },
  {
    id: 'glm-5.4',
    name: 'GLM-5.4',
    short: 'Z',
    color: '#76871f',
    tint: '#f4f8e4',
    vendor: '智谱 · WorkBuddy',
    provider: 'workbuddy',
    default: true,
    note: '默认池节点',
  },
  {
    id: 'kimi-k3.1-pro',
    name: 'Kimi K3.1 Pro',
    short: 'P',
    color: '#c56a21',
    tint: '#fff3e3',
    vendor: '月之暗面 · WorkBuddy',
    provider: 'workbuddy',
    default: false,
    note: '可选扩展（Kimi 备选）',
  },
  {
    id: 'gemini-4-argon',
    name: 'Gemini Argon',
    short: 'A',
    color: '#2d8fbf',
    tint: '#e7f5fc',
    vendor: 'Google · Antigravity',
    provider: 'agy-next',
    default: false,
    note: '可选扩展',
  },
  {
    id: 'step-5',
    name: 'Step-5',
    short: 'S',
    color: '#5b53a8',
    tint: '#eeecff',
    vendor: '阶跃星辰 · WorkBuddy',
    provider: 'workbuddy',
    default: false,
    note: '可选扩展',
  },
];

// 运行时可扩展模型表（同步 DSH / WorkBuddy 模型选择器后合并进来）
export const MODEL_POOL = [...BASE_MODEL_POOL];
export const DEFAULT_MODEL_IDS = BASE_MODEL_POOL.filter((m) => m.default).map((m) => m.id);

const byId = new Map(MODEL_POOL.map((m) => [m.id, m]));

function hashColor(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function prettyName(id) {
  const clean = String(id || '').trim();
  if (!clean) return 'Unknown';
  return clean
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function inferVendor(id, provider) {
  const s = String(id || '').toLowerCase();
  const suffix = provider === 'agy-next' ? 'Antigravity' : provider === 'workbuddy' ? 'WorkBuddy' : (provider || 'DSH');
  if (s.includes('gemini')) return `Google · ${suffix}`;
  if (s.includes('deepseek')) return `DeepSeek · ${suffix}`;
  if (s.includes('kimi')) return `月之暗面 · ${suffix}`;
  if (s.includes('minimax')) return `MiniMax · ${suffix}`;
  if (s.includes('glm')) return `智谱 · ${suffix}`;
  if (s.includes('qwen')) return `通义千问 · ${suffix}`;
  if (s.includes('hy4') || s.includes('hy3')) return `腾讯混元 · ${suffix}`;
  if (s.includes('step')) return `阶跃星辰 · ${suffix}`;
  if (s.includes('gpt')) return `OpenAI · ${suffix}`;
  if (s.includes('claude')) return `Anthropic · ${suffix}`;
  if (s.includes('grok')) return `xAI · ${suffix}`;
  return suffix;
}

export function registerDynamicModel(entry) {
  const id = String(entry?.id || '').trim();
  if (!id || FORBIDDEN_MODEL_IDS.has(id)) return null;
  if (byId.has(id)) {
    const existing = byId.get(id);
    if (entry.provider && !existing.provider) existing.provider = entry.provider;
    if (entry.source) existing.discoveredFrom = entry.source;
    return existing;
  }
  const palette = hashColor(id);
  const provider = entry.provider || 'workbuddy';
  const model = {
    id,
    name: entry.name || prettyName(id),
    short: (entry.short || id.slice(0, 1) || 'X').toUpperCase(),
    color: entry.color || palette.color,
    tint: entry.tint || palette.tint,
    vendor: entry.vendor || inferVendor(id, provider),
    provider,
    default: false,
    note: entry.note || '来自 DSH 模型选择器',
    discoveredFrom: entry.source || 'dsh',
  };
  MODEL_POOL.push(model);
  byId.set(id, model);
  return model;
}

/**
 * 动态发现 DSH 已接入的模型（同时支持宿主 ctx 和独立 server.mjs）。
 */
export async function discoverModels({ ctx = null, dshHome = process.env.DSH_HOME || join(homedir(), '.dsh') } = {}) {
  const discovered = [];
  const root = resolve(dshHome);

  // 1. 宿主模式：直接读取 DSH 的 llm / agentDefaultModel 服务
  if (ctx) {
    try {
      const llm = ctx.get?.('llm');
      if (llm) {
        const listFn = llm.listModels || llm.models || llm.catalog;
        const raw = typeof listFn === 'function' ? await listFn.call(llm) : (Array.isArray(listFn) ? listFn : []);
        for (const m of Array.isArray(raw) ? raw : []) {
          const id = m?.id || m?.model;
          if (!id || FORBIDDEN_MODEL_IDS.has(id)) continue;
          discovered.push({ id, name: m.name || m.label, provider: m.provider || 'dsh', source: 'dsh-llm' });
        }
      }
    } catch {}
    try {
      const sel = ctx.get?.('agentDefaultModel')?.currentSelection?.();
      if (sel?.model && !FORBIDDEN_MODEL_IDS.has(sel.model)) {
        discovered.push({ id: sel.model, provider: sel.provider || 'dsh', source: 'dsh-default' });
      }
    } catch {}
  }

  // 2. 扫描 WorkBuddy roster（cn / global）
  const rosters = [
    { file: join(root, '.workbuddy-roster-seen.cn.json'), source: 'workbuddy-cn' },
    { file: join(root, '.workbuddy-roster-seen.global.json'), source: 'workbuddy-global' },
  ];
  const skipAliases = new Set(['fast-model', 'balanced-model', 'deep-model', 'primary-model']);
  for (const r of rosters) {
    try {
      const json = JSON.parse(await readFile(r.file, 'utf8'));
      const seen = json?.seen && typeof json.seen === 'object' ? json.seen : {};
      for (const id of Object.keys(seen)) {
        if (skipAliases.has(id) || FORBIDDEN_MODEL_IDS.has(id)) continue;
        // 避免把已明确走 agy-next 的模型覆盖为 workbuddy
        if (byId.get(id)?.provider === 'agy-next') continue;
        discovered.push({ id, provider: 'workbuddy', source: r.source });
      }
    } catch {}
  }

  // 3. 探测 agy-next 插件是否可用
  let agyAvailable = false;
  for (const p of [
    join(root, 'profiles', 'council', 'node_modules', 'agy-next', 'lib', 'index.js'),
    join(root, 'profiles', 'web', 'node_modules', 'agy-next', 'lib', 'index.js'),
    join(root, 'profiles', 'desktop', 'node_modules', 'agy-next', 'lib', 'index.js'),
  ]) {
    try { await access(p, FS.R_OK); agyAvailable = true; break; } catch {}
  }

  for (const item of discovered) registerDynamicModel(item);

  return {
    models: MODEL_POOL.filter((m) => !FORBIDDEN_MODEL_IDS.has(m.id)),
    defaultModels: DEFAULT_MODEL_IDS,
    agyAvailable,
    discoveredCount: discovered.length,
    syncedAt: Date.now(),
    source: ctx ? 'dsh-host+roster' : 'dsh-roster',
  };
}

/** 常用角色 / 身份预设，供用户一键套用或自定义。 */
export const PERSONA_PRESETS = [
  {
    id: 'skeptic',
    name: '红队挑刺者',
    badge: '红队',
    trait: '专找隐含前提、逻辑漏洞、边界反例和失败路径，不客套、不做折中安抚。',
  },
  {
    id: 'builder',
    name: '一线建造者',
    badge: '落地',
    trait: '关注执行成本、最小可行方案（MVP）、两周内能验证的动作，反对空谈战略。',
  },
  {
    id: 'user',
    name: '挑剔真实用户',
    badge: '用户',
    trait: '只从真实使用痛点、切换成本和耐心上限出发，对行业黑话和自嗨功能零容忍。',
  },
  {
    id: 'cfo',
    name: '风控 / CFO',
    badge: '风控',
    trait: '盯紧最坏损失、隐性成本、回撤边界与可逆性，拒绝没有证伪条件的投入。',
  },
  {
    id: 'strategist',
    name: '长期策略师',
    badge: '策略',
    trait: '跳出当前局部最优，追问结构性变量、替代方案和半年后的二阶效应。',
  },
  {
    id: 'architect',
    name: '极客架构师',
    badge: '技术',
    trait: '拆解系统边界、耦合风险与可演进性，偏好简单可验证的机制而非堆复杂度。',
  },
];

export function getModel(id) {
  return byId.get(id) || null;
}

export function providerForModel(id) {
  return getModel(id)?.provider || 'workbuddy';
}

export function modelName(id) {
  return byId.get(id)?.name || id;
}

export function modelShort(id) {
  return byId.get(id)?.short || (String(id).slice(0, 1) || 'X').toUpperCase();
}

export function isKnownModel(id) {
  return byId.has(id) || (typeof id === 'string' && /^[a-zA-Z0-9._:/-]+$/.test(id) && !FORBIDDEN_MODEL_IDS.has(id));
}

export function sortModels(ids) {
  const order = new Map(MODEL_POOL.map((m, i) => [m.id, i]));
  return [...new Set((ids || []).filter((id) => typeof id === 'string' && isKnownModel(id) && !FORBIDDEN_MODEL_IDS.has(id)))]
    .sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999));
}
