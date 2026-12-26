import { renderMarkdown, escapeHtml } from './markdown.js';

const LS_PRESET = 'council-room.preset';
const LS_IDEA = 'council-room.idea';
const LS_THEME = 'council-room.theme';
const app = document.getElementById('app');
const toastEl = document.getElementById('toast');
const esc = escapeHtml;

function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem(LS_THEME, t);
  return t;
}

const STAGES = {
  neutralizing: { label: '整理中立议题', desc: '正在整理无倾向的讨论议题…' },
  round1_running: { label: '独立作答中', desc: '所有成员背靠背独立思考，互不可见。' },
  summarizing: { label: '汇总观点中', desc: '正在合并高频共识、提炼独特视角。' },
  awaiting_prune: { label: '等你挑选观点', desc: '挑出值得深挖的好点子，决定下一步怎么推进。' },
  assigning: { label: '分配挑刺任务', desc: '把你留下的观点交给其他成员挑刺重构…' },
  round2_running: { label: '跨视角重构中', desc: '其他成员正在找漏洞、拆假设、重组升级。' },
  reviewing: { label: '整理总结中', desc: '独立裁决模型正在整理核心分歧与行动建议。' },
  awaiting_decision: { label: '等你拍板', desc: '阅读总结报告，记录你的最终决定。' },
  chat_running: { label: '群聊中', desc: '成员正在依次发言并互相回应。' },
  chat_paused: { label: '已暂停', desc: '可插话引导方向，或点击继续下一轮。' },
  ended: { label: '已结束', desc: '完整过程已保存，可随时导出。' },
  done: { label: '已拍板', desc: '最终决定已记录。' },
  error: { label: '流程异常', desc: '已完成内容已保留。' },
  interrupted: { label: '已中断', desc: '已完成结果已保留。' },
};

const RUNNING_STATUSES = new Set([
  'neutralizing', 'round1_running', 'summarizing', 'assigning',
  'round2_running', 'reviewing', 'chat_running',
]);

const NODE_STATE = { queued: '排队', running: '思考中', done: '完成', error: '失败', timeout: '超时' };
const STAGE_LABELS = {
  neutralize: '议题整理', round1: '第 1 轮独立作答', summary: '观点汇总',
  assign: '任务分配', round2: '第 2 轮跨视角重构', review: '总结与拍板',
  chat: '实时群聊', host: '主持整理', other: '其他',
};

const POSTER_THEMES = [
  { bg: 'radial-gradient(circle at 76% 20%, #b84231 0%, #61201c 46%, #1c1112 100%)', glow: 'rgba(165, 58, 42, 0.50)', glow2: 'rgba(104, 38, 30, 0.34)', stroke: '#ffd6a8', accent: '#ff9666', accent2: '#f25f4c' },
  { bg: 'radial-gradient(circle at 24% 18%, #28527a 0%, #18304a 48%, #0e141d 100%)', glow: 'rgba(46, 94, 146, 0.48)', glow2: 'rgba(32, 58, 92, 0.34)', stroke: '#bfe0ff', accent: '#75b8ff', accent2: '#4895ef' },
  { bg: 'radial-gradient(circle at 72% 24%, #1a6b5a 0%, #123e36 48%, #0c1817 100%)', glow: 'rgba(28, 114, 94, 0.46)', glow2: 'rgba(18, 70, 58, 0.32)', stroke: '#aef5e0', accent: '#5be0bc', accent2: '#2ec4b6' },
  { bg: 'radial-gradient(circle at 28% 22%, #783364 0%, #431c3c 48%, #160f18 100%)', glow: 'rgba(126, 54, 106, 0.48)', glow2: 'rgba(78, 32, 68, 0.32)', stroke: '#f7c6eb', accent: '#e68ad0', accent2: '#c77dff' },
  { bg: 'radial-gradient(circle at 68% 18%, #8f6324 0%, #503715 48%, #18130d 100%)', glow: 'rgba(150, 102, 36, 0.46)', glow2: 'rgba(92, 62, 24, 0.32)', stroke: '#ffe7b3', accent: '#f5be58', accent2: '#e09f3e' },
  { bg: 'radial-gradient(circle at 30% 24%, #3d4078 0%, #24264d 48%, #111221 100%)', glow: 'rgba(74, 78, 146, 0.48)', glow2: 'rgba(46, 48, 96, 0.32)', stroke: '#d4d6ff', accent: '#9ea2ff', accent2: '#7277f1' },
];

const state = {
  loading: true,
  loadError: null,
  theme: applyTheme(localStorage.getItem(LS_THEME) || 'dark'),
  view: 'home',
  roomId: null,
  models: [],
  personas: [],
  presets: [],
  rooms: [],
  usageOverview: null,
  selectedPresetId: localStorage.getItem(LS_PRESET) || 'scheme-b',
  galleryIndex: 0, // 0 = 提出新议题卡，1..N = 首页未归档历史海报卡
  configOpen: false,
  guideOpen: false,
  openDropdown: null, // 统一管理全站所有自研毛玻璃下拉菜单 ID
  personaMgrOpen: false,
  newPersona: { name: '', badge: '', trait: '' },
  archiveFilter: 'all', // all | archived | active
  archiveDate: null, // 'YYYY-MM-DD'
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(), // 0..11
  modelSearch: '',
  draft: {
    presetName: '深度碰撞',
    mode: 'full',
    idea: localStorage.getItem(LS_IDEA) || '',
    diversityMode: 'multi_model',
    models: [],
    baseModel: 'deepseek-v4.1-flash',
    participants: [],
    hostModel: 'deepseek-v4.1-flash',
    hostModelB: 'glm-5.4',
    arbiterModel: 'hy4std',
    dualBlindHost: true,
    mutationMode: 'mutate',
    pruneGateMode: 'manual',
    pruneCountdownSec: 15,
    chatRounds: 2,
    timeoutSec: 300,
    round1Prompt: '',
    round2Prompt: '',
    chatFirstPrompt: '',
    chatReplyPrompt: '',
  },
  room: null,
  roomTab: null,
  roomUsage: null,
  cardFilter: 'all',
  nodeLayout: 'single',
  connLost: false,
  eventSource: null,
  roomDrafts: {},
  chatInput: '',
  roomAddModel: '',
  roomAddPersona: 'none',
  roomAppendModel: '',
  origIdeaOpen: false,
  composing: false,
  busy: false,
  submitting: false,
  syncingModels: false,
  savingPreset: false,
};

function roundtableSvg(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="8.5" stroke-opacity="0.42" stroke-dasharray="2.5 2.5"/>
    <path d="M12 3.5C15.2 6.4 15.2 17.6 12 20.5"/>
    <path d="M4.7 16.2C8.6 15.1 17.6 9.9 19.3 7.8"/>
    <path d="M4.7 7.8C6.4 9.9 15.4 15.1 19.3 16.2"/>
    <path d="M12 9.1L12.95 11.05L14.9 12L12.95 12.95L12 14.9L11.05 12.95L9.1 12L11.05 11.05Z" fill="currentColor" stroke="none"/>
  </svg>`;
}

function modeIconSvg(mode, isCustom = false, size = 14) {
  if (mode === 'chat') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
    </svg>`;
  }
  if (isCustom) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polygon points="12 2 15.1 8.6 22 9.3 16.8 14 18.2 21 12 17.5 5.8 21 7.2 14 2 9.3 8.9 8.6 12 2"/>
    </svg>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 2L14.8 9.2L22 12L14.8 14.8L12 22L9.2 14.8L2 12L9.2 9.2Z"/>
    <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/>
  </svg>`;
}

function themeToggleBtn() {
  return `<button type="button" class="glass-pill" data-action="toggle-theme" title="切换浅色 / 深色主题">${state.theme === 'light' ? '☾ 深色' : '☀ 浅色'}</button>`;
}

function hashInt(str) {
  let h = 2166136261;
  const s = String(str || 'seed');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function posterTheme(room, idx = 0) { return POSTER_THEMES[(hashInt(room?.id || `slot-${idx}`) + idx) % POSTER_THEMES.length]; }

function posterArtSvg(room, theme, idx = 0) {
  const h = hashInt(room?.id || `empty-${idx}`);
  const styleIdx = room?.mode === 'chat' ? ((h % 3) * 2 + 1) : ((h + idx) % 6);
  const gid = `g-${(h % 99999).toString(36)}-${idx}`;
  if (styleIdx === 0) {
    return `<svg viewBox="0 0 360 520" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs><linearGradient id="${gid}a" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${theme.accent}" stop-opacity="0.55"/><stop offset="100%" stop-color="${theme.accent2}" stop-opacity="0.04"/></linearGradient></defs>
      <path d="M-20 225 C 80 145, 190 285, 380 175 L 380 540 L -20 540 Z" fill="url(#${gid}a)"/>
      <path d="M-20 295 C 120 215, 220 340, 380 240 L 380 540 L -20 540 Z" fill="${theme.stroke}" fill-opacity="0.11"/>
      <path d="M-20 185 C 95 112, 230 250, 380 145" fill="none" stroke="${theme.stroke}" stroke-opacity="0.38" stroke-width="1.4"/>
      <circle cx="272" cy="110" r="36" fill="${theme.accent}" fill-opacity="0.22"/>
      <circle cx="272" cy="110" r="14" fill="${theme.stroke}" fill-opacity="0.45"/>
    </svg>`;
  }
  if (styleIdx === 1) {
    const cx = 215 + (h % 60), cy = 155 + ((h >> 3) % 50);
    return `<svg viewBox="0 0 360 520" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g fill="none" stroke="${theme.stroke}">
        <circle cx="${cx}" cy="${cy}" r="36" stroke-opacity="0.52" stroke-width="1.5"/>
        <circle cx="${cx}" cy="${cy}" r="76" stroke-opacity="0.34" stroke-width="1.2"/>
        <circle cx="${cx}" cy="${cy}" r="122" stroke-opacity="0.22" stroke-width="1.1" stroke-dasharray="6 5"/>
        <circle cx="${cx}" cy="${cy}" r="172" stroke-opacity="0.14" stroke-width="1"/>
        <circle cx="${cx - 95}" cy="${cy + 72}" r="58" stroke="${theme.accent}" stroke-opacity="0.36" stroke-width="1.3"/>
      </g>
      <circle cx="${cx}" cy="${cy}" r="8" fill="${theme.accent}" fill-opacity="0.9"/>
      <circle cx="${cx - 95}" cy="${cy + 72}" r="5" fill="${theme.stroke}" fill-opacity="0.8"/>
    </svg>`;
  }
  if (styleIdx === 2) {
    return `<svg viewBox="0 0 360 520" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect x="38" y="58" width="140" height="140" rx="70" fill="${theme.accent}" fill-opacity="0.24"/>
      <path d="M180 62 A 114 114 0 0 1 180 290 Z" fill="${theme.stroke}" fill-opacity="0.14"/>
      <line x1="28" y1="230" x2="332" y2="115" stroke="${theme.stroke}" stroke-opacity="0.42" stroke-width="1.5"/>
      <rect x="218" y="78" width="88" height="88" rx="18" fill="none" stroke="${theme.stroke}" stroke-opacity="0.32" stroke-width="1.2"/>
      <circle cx="108" cy="128" r="24" fill="none" stroke="${theme.stroke}" stroke-opacity="0.55" stroke-width="1.4"/>
      <circle cx="260" cy="218" r="6" fill="${theme.accent}" fill-opacity="0.9"/>
    </svg>`;
  }
  if (styleIdx === 3) {
    return `<svg viewBox="0 0 360 520" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs><linearGradient id="${gid}p" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${theme.stroke}" stop-opacity="0.45"/><stop offset="100%" stop-color="${theme.accent}" stop-opacity="0.02"/></linearGradient></defs>
      <polygon points="180,58 312,276 48,276" fill="url(#${gid}p)" stroke="${theme.stroke}" stroke-opacity="0.34" stroke-width="1.2"/>
      <polygon points="180,122 270,276 90,276" fill="none" stroke="${theme.accent}" stroke-opacity="0.36" stroke-width="1.1"/>
      <line x1="0" y1="134" x2="360" y2="244" stroke="${theme.stroke}" stroke-opacity="0.44" stroke-width="1.4"/>
      <line x1="360" y1="98" x2="0" y2="262" stroke="${theme.accent}" stroke-opacity="0.30" stroke-width="1.2"/>
      <circle cx="180" cy="188" r="7" fill="${theme.stroke}" fill-opacity="0.85"/>
    </svg>`;
  }
  if (styleIdx === 4) {
    return `<svg viewBox="0 0 360 520" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g fill="none" stroke="${theme.stroke}">
        <path d="M56 168 C 66 74, 246 64, 292 146 C 332 216, 224 300, 128 276 C 56 256, 48 228, 56 168 Z" stroke-opacity="0.22" stroke-width="1.2"/>
        <path d="M94 170 C 104 108, 222 100, 254 156 C 282 204, 210 260, 144 244 C 94 230, 88 210, 94 170 Z" stroke-opacity="0.36" stroke-width="1.2"/>
        <path d="M134 174 C 142 138, 202 134, 218 166 C 232 192, 194 222, 158 212 C 134 206, 130 194, 134 174 Z" fill="${theme.accent}" fill-opacity="0.18" stroke-opacity="0.52" stroke-width="1.3"/>
      </g>
      <path d="M176 166 L176 184 M167 175 L185 175" stroke="${theme.stroke}" stroke-opacity="0.85" stroke-width="1.4"/>
    </svg>`;
  }
  const cx = 178, cy = 166;
  return `<svg viewBox="0 0 360 520" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <g transform="rotate(-18 ${cx} ${cy})" fill="none" stroke="${theme.stroke}">
      <circle cx="${cx}" cy="${cy}" r="90" stroke-opacity="0.24" stroke-width="1.2"/>
      <circle cx="${cx}" cy="${cy}" r="146" stroke-opacity="0.14" stroke-width="1" stroke-dasharray="4 6"/>
      <ellipse cx="${cx}" cy="${cy}" rx="184" ry="52" stroke-opacity="0.32" stroke-width="1.2"/>
      <circle cx="${cx + 90}" cy="${cy}" r="5" fill="${theme.accent}" stroke="none"/>
      <path d="M${cx} ${cy - 18} L${cx + 4.5} ${cy - 4.5} L${cx + 18} ${cy} L${cx + 4.5} ${cy + 4.5} L${cx} ${cy + 18} L${cx - 4.5} ${cy + 4.5} L${cx - 18} ${cy} L${cx - 4.5} ${cy - 4.5} Z" fill="${theme.stroke}" fill-opacity="0.45" stroke="none"/>
    </g>
  </svg>`;
}

function getModel(id) {
  return state.models.find((m) => m.id === id) || {
    id, name: id || '未知', short: (id || '?').slice(0, 1).toUpperCase(),
    color: '#c8b8a8', tint: '#2c2524', vendor: '', provider: 'workbuddy',
  };
}
function modelName(id) { return id === 'human' ? '群主 / 引导者' : getModel(id).name; }
function modelBadge(model, size = '') {
  if (model === 'human') return `<span class="model-badge ${size}" style="--badge:#f0c487;--tint:#382a1a" title="群主 / 引导者">我</span>`;
  const m = (model && typeof model === 'object') ? model : getModel(model || '');
  return `<span class="model-badge ${size}" style="--badge:${m.color};--tint:${m.tint}" title="${esc(m.name)}">${esc(m.short)}</span>`;
}
function fmtDur(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const v = Math.max(0, Number(ms));
  if (v < 1000) return `${Math.round(v)}ms`;
  const s = v / 1000;
  return s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, '0')}s`;
}
function fmtNum(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return `${(v / 10000).toFixed(1)}w`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}
function fmtDate(ms) {
  if (!ms) return '—';
  try { return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms)); }
  catch { return new Date(ms).toLocaleString(); }
}
function modeLabel(mode) { return mode === 'chat' ? '实时群聊' : '深度碰撞'; }
function visiblePresets() { return state.presets.filter((p) => !p.hidden); }
function selectedPreset() {
  const list = visiblePresets();
  return list.find((p) => p.id === state.selectedPresetId) || list[0] || state.presets[0] || null;
}

function quickRoomUsage(room) {
  if (state.roomUsage?.usage && state.room?.id === room?.id) {
    return { calls: state.roomUsage.usage.calls, totalTokens: state.roomUsage.usage.totalTokens };
  }
  const log = Array.isArray(room?.usageLog) ? room.usageLog : [];
  let total = 0;
  for (const e of log) total += Number(e.totalTokens) || ((Number(e.inputTokens) || 0) + (Number(e.outputTokens) || 0));
  return { calls: log.length, totalTokens: total };
}

function syncParticipantsFromDraft() {
  const d = state.draft;
  if (d.diversityMode === 'same_model_agents') {
    if (!d.participants.length || d.participants.some((p) => p.model !== d.baseModel)) {
      const defaults = state.personas.slice(0, 4);
      d.participants = (defaults.length ? defaults : [
        { id: 'skeptic', name: '红队挑刺者', badge: '红队', trait: '专找隐含前提和反例' },
        { id: 'builder', name: '一线建造者', badge: '落地', trait: '聚焦 MVP 与执行成本' },
      ]).map((p, i) => ({
        agentId: `${d.baseModel}#${i + 1}`,
        model: d.baseModel,
        label: p.name,
        badge: p.badge,
        persona: p.trait,
        personaId: p.id || 'custom',
      }));
    }
  } else {
    const oldMap = new Map(d.participants.map((p) => [p.model, p]));
    d.participants = d.models.map((id) => {
      const prev = oldMap.get(id);
      return prev && prev.agentId === id
        ? prev
        : { agentId: id, model: id, label: modelName(id), badge: '', persona: '', personaId: 'none' };
    });
  }
}

function applyPreset(preset) {
  if (!preset) return;
  state.selectedPresetId = preset.id;
  localStorage.setItem(LS_PRESET, preset.id);
  state.draft.presetName = preset.name || '自定义模式';
  state.draft.mode = preset.mode || 'full';
  state.draft.models = [...(preset.models || [])];
  state.draft.diversityMode = preset.diversityMode || 'multi_model';
  state.draft.hostModel = preset.hostModel || state.draft.models[0] || 'deepseek-v4.1-flash';
  state.draft.hostModelB = preset.hostModelB || 'glm-5.4';
  state.draft.arbiterModel = preset.arbiterModel || state.draft.hostModel;
  state.draft.dualBlindHost = preset.mode === 'chat' ? false : Boolean(preset.dualBlindHost ?? true);
  state.draft.mutationMode = preset.mutationMode || 'mutate';
  state.draft.pruneGateMode = ['manual', 'countdown', 'auto'].includes(preset.pruneGateMode)
    ? preset.pruneGateMode
    : (preset.round1?.pauseAfter === false ? 'auto' : 'manual');
  state.draft.pruneCountdownSec = Math.max(1, Math.min(120, Math.round(Number(preset.pruneCountdownSec) || 15)));
  state.draft.chatRounds = preset.chatRounds || 2;
  state.draft.timeoutSec = preset.timeoutSec || 300;
  state.draft.round1Prompt = preset.round1?.promptTemplate || '';
  state.draft.round2Prompt = preset.round2?.promptTemplate || '';
  state.draft.chatFirstPrompt = preset.prompts?.chatFirst || '';
  state.draft.chatReplyPrompt = preset.prompts?.chatReply || '';
  state.draft.participants = [];
  syncParticipantsFromDraft();
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  return data;
}

let toastTimer = null;
function toast(msg, type = 'error') {
  clearTimeout(toastTimer);
  toastEl.textContent = String(msg);
  toastEl.className = `toast toast-${type}`;
  toastEl.hidden = false;
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, type === 'error' ? 4800 : 2800);
}

function statusPill(status) {
  const info = STAGES[status] || { label: status };
  return `<span class="status-pill status-${esc(status)}"><i></i>${esc(info.label)}</span>`;
}

function roomDraft(room) {
  let d = state.roomDrafts[room.id];
  if (!d) d = state.roomDrafts[room.id] = { decisions: {}, constraints: room.userConstraints || '', finalDecision: '', finalNote: '' };
  const cards = room.round1?.summary?.cards || [];
  if (room.status === 'awaiting_prune') {
    for (const c of cards) {
      if (!(c.id in d.decisions)) d.decisions[c.id] = { status: c.status === 'keep' || c.status === 'drop' ? c.status : 'pending', note: c.note || '' };
    }
  } else {
    for (const c of cards) d.decisions[c.id] = { status: c.status || 'pending', note: c.note || '' };
  }
  return d;
}

function crossModelsOf(room) {
  return Array.isArray(room?.crossModels) && room.crossModels.length ? room.crossModels : (room?.models || []);
}
function isCardBlocked(room, card) {
  const pool = crossModelsOf(room);
  return Boolean(card?.sources?.length) && !pool.some((id) => !card.sources.includes(id));
}

/* ───────────────────────────── 使用指南弹窗 ───────────────────────────── */

function renderGuideModal() {
  if (!state.guideOpen) return '';
  return `<div class="modal-backdrop" data-action="close-guide-bg">
    <div class="guide-modal" role="dialog" aria-label="思想圆桌使用指南">
      <div class="drawer-head">
        <h2>思想圆桌 · 使用指南</h2>
        <button type="button" class="glass-pill" data-action="close-guide">知道了</button>
      </div>
      <div class="drawer-body">
        <p style="margin:0;color:var(--ink-2)">把一个拿不准的问题丢给多个大模型（或同一个模型分饰多个角色），用结构化流程帮你想透分歧、避免一言堂，最后把拍板权交回给你。</p>
        <div class="guide-grid">
          <div class="guide-card">
            <h3>${modeIconSvg('full', false, 15)} 深度碰撞（适合做决策 / 找盲区）</h3>
            <ul>
              <li><strong>第 1 步 · 独立作答</strong>：大家背靠背作答、互不可见，防止先发言的带偏节奏。</li>
              <li><strong>第 2 步 · 挑选观点</strong>：主持人把重复意见合并为“高频共识”，保留少数派“独特视角”，由你勾选保留或淘汰。</li>
              <li><strong>第 3 步 · 跨视角重构</strong>：把你留下的观点交给<em>没提过它</em>的其他成员挑刺、拆假设、重组升级（也可选择直接并列展示或跳过）。</li>
              <li><strong>第 4 步 · 总结拍板</strong>：独立裁决模型整理核心取舍与最小验证动作，由你最终拍板。</li>
            </ul>
          </div>
          <div class="guide-card">
            <h3>${modeIconSvg('chat', false, 15)} 实时群聊（适合自由发散 / 辩论）</h3>
            <ul>
              <li><strong>匿名自由交锋</strong>：成员轮流发言，自动挑一条最想反驳或补充的观点引用回复，彼此不知道对方是 AI 模型。</li>
              <li><strong>随时插话定调</strong>：你是群主，随时可以在底部输入框发消息追问、纠偏或定性，下一位发言者会立刻回应你的引导。</li>
              <li><strong>一键收口</strong>：聊透后点「结束并生成纪要」，自动整理核心分歧与行动建议。</li>
            </ul>
          </div>
          <div class="guide-card">
            <h3>关键机制说明</h3>
            <ul>
              <li><strong>双盲提炼</strong>：两个主持人各自改写你的原始想法并公开差异，防止单个主持人悄悄预设前提。</li>
              <li><strong>独立裁决</strong>：最后写总结的模型与前面提炼议题的主持人分开，减少偏见叠加。</li>
              <li><strong>多模型 vs 同模型分饰多角</strong>：前者靠不同模型消除底层盲区；后者用同一模型套不同角色视角，成本更低也方便对照。</li>
            </ul>
          </div>
          <div class="guide-card">
            <h3>小技巧</h3>
            <ul>
              <li>首页是统一画廊：<strong>第 1 张卡发起新议题</strong>，向右滑动或按键盘 <code>← / →</code> 翻看历史海报。</li>
              <li>常用配置可以在「⚙ 配置」里起个名字「另存为新模式」，初始模式也支持删除或一键恢复。</li>
              <li>随时可以在讨论页右上角点 <strong>⏸ 暂停</strong> 或 <strong>⏹ 终止</strong>，已完成的内容都会完整保留。</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

/* ───────────────────────────── 配置抽屉（单栏清晰 + 可折叠高级选项 + 通俗引导） ───────────────────────────── */

/** 统一自研毛玻璃下拉组件（替代所有原生 <select>）。 */
function glassSelectHTML({ id, value, options, direction = 'down', full = true, placeholder = '请选择' }) {
  const isOpen = state.openDropdown === id;
  const current = options.find((o) => String(o.value) === String(value));
  return `<div class="glass-dropdown ${full ? 'full' : ''} ${isOpen ? 'is-open' : ''}">
    <button type="button" class="glass-dropdown-btn" data-action="toggle-dd" data-dd-id="${esc(id)}" aria-haspopup="listbox" aria-expanded="${isOpen}">
      <span>${esc(current?.label || placeholder)}</span>
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
    </button>
    ${isOpen ? `<div class="glass-menu ${direction === 'down' ? 'down' : ''}" role="listbox">
      ${options.map((o) => `<button type="button" role="option" class="glass-menu-item ${String(o.value) === String(value) ? 'is-selected' : ''}" data-action="pick-dd" data-dd-id="${esc(id)}" data-val="${esc(o.value)}">
        <span>${esc(o.label)}</span>
        ${String(o.value) === String(value) ? '<span>✓</span>' : (o.sub ? `<small>${esc(o.sub)}</small>` : '')}
      </button>`).join('')}
    </div>` : ''}
  </div>`;
}

function renderConfigDrawer() {
  if (!state.configOpen) return '';
  const d = state.draft;
  const isChat = d.mode === 'chat';
  const q = state.modelSearch.trim().toLowerCase();
  const filteredModels = q
    ? state.models.filter((m) => m.name.toLowerCase().includes(q)
      || m.id.toLowerCase().includes(q)
      || (m.vendor || '').toLowerCase().includes(q)
      || (m.provider || '').toLowerCase().includes(q))
    : state.models;
  const selectedSet = new Set(d.models);
  const modelOpts = state.models.map((m) => ({ value: m.id, label: m.name, sub: m.provider === 'agy-next' ? 'Google' : '' }));
  const personaOpts = [
    { value: 'none', label: '无固定角色（自由发挥）' },
    ...state.personas.map((pr) => ({ value: pr.id, label: pr.name, sub: pr.badge })),
    { value: 'custom', label: '临时自定义描述…' },
  ];
  const mutationOpts = [
    { value: 'mutate', label: '跨视角重构（让其他成员挑刺升级）' },
    { value: 'parallel', label: '并列对照（原样并排展示，不做改写）' },
    { value: 'skip', label: '单轮结束（跳过第二轮）' },
  ];

  return `<div class="drawer-backdrop" data-action="close-config-bg">
    <aside class="drawer-panel" role="dialog" aria-label="模式与角色配置">
      <div class="drawer-head">
        <h2>模式配置</h2>
        <button type="button" class="glass-pill" data-action="close-config">关闭</button>
      </div>
      <div class="drawer-body">
        <div class="drawer-section">
          <h3>模式名称与预设管理</h3>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <input id="preset-name" class="dark-input" type="text" value="${esc(d.presetName)}" placeholder="输入模式名称…" style="flex:1;min-width:160px">
            <button type="button" class="glass-pill accent" data-action="save-preset-update" ${state.savingPreset ? 'disabled' : ''}>保存修改</button>
            <button type="button" class="glass-pill" data-action="save-preset-new" ${state.savingPreset ? 'disabled' : ''}>另存为新模式</button>
            <button type="button" class="glass-pill" style="color:var(--danger)" data-action="delete-preset">删除</button>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;flex-wrap:wrap">
            <div class="dark-segmented">
              <button type="button" class="${d.mode !== 'chat' ? 'is-active' : ''}" data-action="set-draft-mode" data-val="full">深度碰撞</button>
              <button type="button" class="${d.mode === 'chat' ? 'is-active' : ''}" data-action="set-draft-mode" data-val="chat">实时群聊</button>
            </div>
            <div class="dark-segmented">
              <button type="button" class="${d.diversityMode === 'multi_model' ? 'is-active' : ''}" data-action="set-diversity" data-val="multi_model">多模型隔离</button>
              <button type="button" class="${d.diversityMode === 'same_model_agents' ? 'is-active' : ''}" data-action="set-diversity" data-val="same_model_agents">同模型分饰多角</button>
            </div>
          </div>
          <p class="field-help">
            ${d.diversityMode === 'same_model_agents'
              ? '同模型分饰多角：用同一个模型开启多个互不可见的独立上下文，靠不同角色设定制造碰撞。'
              : '多模型隔离：同时调度不同厂商模型独立思考，利用底层训练差异暴露单一模型的盲区。'}
          </p>
          ${!isChat ? `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;padding-top:12px;border-top:1px solid var(--line);flex-wrap:wrap">
              <span style="font-size:12.5px;color:var(--ink-2)">第 1 轮汇总后推进方式</span>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <div class="dark-segmented">
                  <button type="button" class="${d.pruneGateMode === 'manual' ? 'is-active' : ''}" data-action="set-prune-gate" data-val="manual">手动确认</button>
                  <button type="button" class="${d.pruneGateMode === 'countdown' ? 'is-active' : ''}" data-action="set-prune-gate" data-val="countdown">倒计时自动</button>
                  <button type="button" class="${d.pruneGateMode === 'auto' ? 'is-active' : ''}" data-action="set-prune-gate" data-val="auto">免确认直通</button>
                </div>
                ${d.pruneGateMode === 'countdown' ? `<label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--ink-2)"><input id="prune-countdown-sec" class="dark-input" type="number" min="3" max="120" value="${d.pruneCountdownSec}" style="width:62px;padding:4px 8px;text-align:center">秒</label>` : ''}
              </div>
            </div>
            <p class="field-help" style="margin-top:6px">
              ${d.pruneGateMode === 'auto'
                ? '免确认直通：第 1 轮汇总完自动保留可行观点并直接进入第 2 轮与裁决，全程无需人工等待。'
                : d.pruneGateMode === 'countdown'
                  ? `倒计时自动：第 1 轮汇总完停在挑选页等待 ${d.pruneCountdownSec} 秒；有想法可随时暂停挑选，无操作则自动进入下一阶段。`
                  : '手动确认：第 1 轮汇总完暂停等你挑选观点并补充现实约束，手动点击后再进第 2 轮。'}
            </p>
          ` : ''}
        </div>

        <div class="drawer-section">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
            <h3 style="margin:0">${d.diversityMode === 'multi_model' ? `参与模型（已选 ${d.models.length}）` : '选择基座模型'}</h3>
            <button type="button" class="glass-pill" data-action="sync-models" ${state.syncingModels ? 'disabled' : ''}>${state.syncingModels ? '同步中…' : `↻ 同步 DSH (${state.models.length})`}</button>
          </div>
          ${d.diversityMode === 'multi_model' ? `
            <input id="model-search" class="dark-input" type="text" value="${esc(state.modelSearch)}" placeholder="搜索 DSH 模型名称或厂商…" style="width:100%;margin-bottom:9px">
            <div class="drawer-model-grid" id="drawer-model-grid">
              ${filteredModels.length ? filteredModels.map((m) => {
                const on = selectedSet.has(m.id);
                return `<button type="button" class="drawer-model-chip ${on ? 'is-selected' : ''}" data-action="toggle-model" data-id="${esc(m.id)}">
                  ${modelBadge(m, 'xs')}
                  <span class="chip-text"><strong>${esc(m.name)}</strong><small>${esc(m.vendor || m.provider)}</small></span>
                  <span class="chip-check">${on ? '✓' : '＋'}</span>
                </button>`;
              }).join('') : '<p class="muted" style="grid-column:1/-1;margin:6px 0">未找到匹配的模型，试试换个关键词。</p>'}
            </div>
          ` : glassSelectHTML({ id: 'base-model', value: d.baseModel, options: modelOpts })}
        </div>

        <div class="drawer-section">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
            <h3 style="margin:0">角色与性格（先配置角色库，再下拉分配）</h3>
            <button type="button" class="glass-pill" data-action="toggle-persona-mgr">${state.personaMgrOpen ? '收起角色库' : '＋ 新增 / 管理角色'}</button>
          </div>
          ${state.personaMgrOpen ? `<div class="persona-manager">
            <div style="display:grid;grid-template-columns:1fr 90px;gap:8px">
              <input id="new-persona-name" class="dark-input" type="text" value="${esc(state.newPersona.name)}" placeholder="角色名称（如：毒舌增长官）">
              <input id="new-persona-badge" class="dark-input" type="text" value="${esc(state.newPersona.badge)}" placeholder="短标签">
            </div>
            <input id="new-persona-trait" class="dark-input" type="text" value="${esc(state.newPersona.trait)}" placeholder="性格与思考视角（如：只看留存与 ROI，反对自嗨功能）">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <span class="hint">新增后将保存到本地角色库，供所有模式下拉选用。</span>
              <button type="button" class="btn btn-primary btn-sm" data-action="create-persona">保存到角色库</button>
            </div>
            <div class="persona-tag-list">
              ${state.personas.map((pr) => `<span class="persona-tag-item" title="${esc(pr.trait)}">${esc(pr.name)} · ${esc(pr.badge)} <button type="button" data-action="delete-persona" data-id="${esc(pr.id)}" title="移除此角色">×</button></span>`).join('')}
            </div>
          </div>` : ''}
          <div style="display:flex;flex-direction:column;gap:9px">
            ${d.participants.map((p, i) => `
              <div class="drawer-agent-card">
                <div class="drawer-agent-top">
                  ${modelBadge(p.model, 'xs')}
                  <strong style="font-size:13px;min-width:96px">${esc(modelName(p.model))}</strong>
                  ${glassSelectHTML({ id: `agent-persona-${i}`, value: p.personaId || 'none', options: personaOpts })}
                  ${d.diversityMode === 'same_model_agents'
                    ? `<button type="button" class="glass-pill" style="padding:4px 10px" data-action="remove-agent" data-idx="${i}">×</button>`
                    : ''}
                </div>
                ${(p.personaId && p.personaId !== 'none') ? `<div style="display:grid;grid-template-columns:136px 1fr;gap:8px">
                  <input class="dark-input" type="text" data-agent-idx="${i}" data-agent-field="label" value="${esc(p.label)}" placeholder="讨论称呼">
                  <input class="dark-input" type="text" data-agent-idx="${i}" data-agent-field="persona" value="${esc(p.persona)}" placeholder="立场、性格与关注点描述">
                </div>` : ''}
              </div>`).join('')}
          </div>
          ${d.diversityMode === 'same_model_agents'
            ? `<button type="button" class="glass-pill" style="margin-top:10px" data-action="add-agent">＋ 增加一个角色槽位</button>`
            : ''}
        </div>

        <details class="drawer-advanced">
          <summary>${isChat ? '高级选项（讨论轮数 / 纪要整理模型 / 超时）' : '高级选项（双盲提炼 / 独立裁决 / 第二轮策略 / 超时）'}</summary>
          <div class="drawer-advanced-body">
            ${isChat ? `
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
                <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px">自动讨论轮数
                  <input id="chat-rounds" class="dark-input" type="number" min="1" max="6" value="${d.chatRounds}">
                  <span class="field-help">每位成员发言一次算 1 轮，结束后暂停等你插话或继续。</span>
                </label>
                <div style="display:flex;flex-direction:column;gap:5px;font-size:12.5px"><span>纪要整理模型</span>
                  ${glassSelectHTML({ id: 'arbiter-model', value: d.arbiterModel, options: modelOpts })}
                  <span class="field-help">点「结束并生成纪要」时由该模型归纳分歧与结论。</span>
                </div>
              </div>
              <p class="field-help" style="margin:0">匿名保护已默认开启：群聊中成员互相看不到底层模型名称与 AI 身份，避免“互相客套”。</p>
              <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px">群聊首次发言提示词（可自定义风格，如偏向发散或聚焦）
                <textarea id="chat-first-prompt" class="dark-textarea" rows="3">${esc(d.chatFirstPrompt)}</textarea>
              </label>
              <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px">群聊后续讨论提示词（默认支持「新视角 / 拉回主线 / 回应反驳」三选一）
                <textarea id="chat-reply-prompt" class="dark-textarea" rows="4">${esc(d.chatReplyPrompt)}</textarea>
                <span class="field-help">可用占位符：<code>{{topic}}</code>、<code>{{history}}</code>、<code>{{personaBlock}}</code>；改完可直接开聊或点上方「保存修改」。</span>
              </label>
            ` : `
              <div>
                <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
                  <input id="dual-blind" type="checkbox" ${d.dualBlindHost ? 'checked' : ''}> 启用双盲议题提炼（推荐）
                </label>
                <p class="field-help">由两个主持人背靠背各自整理一份中立议题并公开差异，避免单个主持人悄悄带偏讨论方向。</p>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
                <div style="display:flex;flex-direction:column;gap:5px;font-size:12.5px"><span>主持人 A</span>
                  ${glassSelectHTML({ id: 'host-model', value: d.hostModel, options: modelOpts })}
                </div>
                ${d.dualBlindHost ? `<div style="display:flex;flex-direction:column;gap:5px;font-size:12.5px"><span>主持人 B</span>
                  ${glassSelectHTML({ id: 'host-model-b', value: d.hostModelB, options: modelOpts })}
                </div>` : ''}
                <div style="display:flex;flex-direction:column;gap:5px;font-size:12.5px"><span>独立裁决模型</span>
                  ${glassSelectHTML({ id: 'arbiter-model', value: d.arbiterModel, options: modelOpts })}
                  <span class="field-help">专门负责最后写总结与建议，和前面主持人解耦。</span>
                </div>
                <div style="display:flex;flex-direction:column;gap:5px;font-size:12.5px"><span>第二轮怎么推进</span>
                  ${glassSelectHTML({ id: 'mutation-mode', value: d.mutationMode, options: mutationOpts })}
                  <span class="field-help">挑完观点后仍可临时切换；「跨视角重构」绝不把观点交回原作者。</span>
                </div>
              </div>
              <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px">第 1 轮独立作答提示词（可选自定义）
                <textarea id="round1-prompt" class="dark-textarea" rows="3">${esc(d.round1Prompt)}</textarea>
              </label>
              <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px">第 2 轮跨视角重构提示词（可选自定义）
                <textarea id="round2-prompt" class="dark-textarea" rows="3">${esc(d.round2Prompt)}</textarea>
              </label>
            `}
            <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px;max-width:220px">单节点等待超时（秒）
              <input id="timeout-sec" class="dark-input" type="number" min="30" max="900" step="10" value="${d.timeoutSec}">
            </label>
          </div>
        </details>
      </div>
      <div class="drawer-foot">
        <button type="button" class="btn btn-ghost btn-sm" data-action="restore-presets">恢复默认模板</button>
        <button type="button" class="stage-start-btn" style="width:auto;min-height:38px;padding:8px 22px" data-action="close-config">完成</button>
      </div>
    </aside>
  </div>`;
}

/* ───────────────────────────── 首页：统一画廊舞台（第 0 张为新议题卡） ───────────────────────────── */

function activeHomeRooms() {
  return state.rooms.filter((r) => !r.archived);
}

function dateKeyLocal(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function renderHome() {
  const d = state.draft;
  const preset = selectedPreset();
  const isChat = d.mode === 'chat';
  const homeRooms = activeHomeRooms();
  const totalCards = 1 + homeRooms.length;
  const idx = Math.max(0, Math.min(state.galleryIndex, totalCards - 1));
  state.galleryIndex = idx;

  const composeTheme = POSTER_THEMES[0];
  const activeRoom = idx > 0 ? homeRooms[idx - 1] : null;
  const activeTheme = idx > 0 ? posterTheme(activeRoom, idx - 1) : composeTheme;
  const u = state.usageOverview;
  const wb = u?.workbuddy;
  const offsetPx = idx * 386;

  const composeCard = `
    <section class="gallery-card compose-card ${idx === 0 ? 'is-active' : ''}" style="--poster-bg:${composeTheme.bg}" data-action="${idx === 0 ? '' : 'gallery-goto'}" data-idx="0" aria-label="发起新议题">
      <div class="poster-art">${posterArtSvg({ id: 'compose-studio', mode: d.mode }, composeTheme, 0)}</div>
      <div class="poster-scrim"></div>
      <div class="compose-card-inner">
        <div class="compose-card-top">
          <span class="poster-badge">${roundtableSvg(13)} 新议题</span>
          <span class="poster-date">${d.diversityMode === 'same_model_agents' ? `同模 ${d.participants.length} 角` : `${d.models.length} 模型`}</span>
        </div>
        <div class="compose-title-block">
          <h1>提出新议题</h1>
          <p>独立思考碰撞，或开启匿名群聊</p>
        </div>
        <textarea id="idea" class="stage-textarea" rows="5" placeholder="写下你想探讨的问题、决策或点子…">${esc(d.idea)}</textarea>
        <div class="compose-controls-bar">
          ${glassSelectHTML({
            id: 'home-preset',
            value: preset?.id,
            direction: 'up',
            full: false,
            options: visiblePresets().map((p) => ({ value: p.id, label: p.name, sub: p.builtin ? '内置' : '自定义' })),
          })}
          <button type="button" class="config-btn-sq" data-action="open-config">⚙ 配置</button>
          <span class="compose-avatars-mini"><span class="avatar-stack">${(d.diversityMode === 'same_model_agents' ? [d.baseModel] : d.models.slice(0, 3)).map((id) => modelBadge(id, 'xs')).join('')}</span></span>
        </div>
        <button type="button" class="stage-start-btn" data-action="start" ${state.submitting ? 'disabled' : ''}>
          ${state.submitting ? '<span class="btn-spinner"></span>正在创建…' : isChat ? '开启实时群聊 ↗' : '开始深度碰撞 ↗'}
        </button>
      </div>
    </section>`;

  const posterCards = homeRooms.map((r, i) => {
    const cardIdx = i + 1;
    const t = posterTheme(r, i + 1);
    const active = cardIdx === idx;
    const info = STAGES[r.status] || { label: r.status };
    const models = (r.models || []).slice(0, 5);
    const statText = r.mode === 'chat'
      ? `${r.chatCount || 0} 条群聊发言`
      : `${r.cardCount || 0} 条观点 · 保留 ${r.keptCount || 0}`;
    return `<div class="gallery-card poster-card ${active ? 'is-active' : ''}" style="--poster-bg:${t.bg}" role="button" tabindex="0" data-action="poster-click" data-idx="${cardIdx}" data-id="${esc(r.id)}">
      <div class="poster-art">${posterArtSvg(r, t, i + 1)}</div>
      <div class="poster-scrim"></div>
      <div class="poster-content">
        <div class="poster-top">
          <span class="poster-badge">${modeIconSvg(r.mode, false, 12)}<span>${esc(modeLabel(r.mode))} · ${esc(info.label)}</span></span>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
            <button type="button" class="poster-archive-btn" data-action="archive-room" data-id="${esc(r.id)}" data-archived="1" title="归档此议题，从首页移入历史归档">归档</button>
            <span class="poster-date">${esc(fmtDate(r.updatedAt))}</span>
          </div>
        </div>
        <div class="poster-center">
          <span class="poster-kicker">${r.diversityMode === 'same_model_agents' ? '同模型分饰多角' : '多模型圆桌'}</span>
          <h2 class="poster-title">${esc(r.title || '未命名议题')}</h2>
          ${r.finalDecisionText
            ? `<div class="poster-verdict"><span>✦ 最终拍板</span><p>${esc(r.finalDecisionText)}</p></div>`
            : (r.excerpt && r.excerpt !== r.title ? `<p class="poster-excerpt">${esc(r.excerpt)}</p>` : '')}
        </div>
        <div class="poster-foot">
          <div class="poster-foot-left">
            <span class="avatar-stack">${models.map((id) => modelBadge(id, 'xs')).join('')}</span>
            <span class="poster-stats">${esc(statText)}${r.totalTokens ? ` · ${fmtNum(r.totalTokens)} tok` : ''}</span>
          </div>
          <span class="poster-open-icon" title="进入讨论">↗</span>
        </div>
      </div>
    </div>`;
  }).join('');

  return `<div class="stage-shell" style="--stage-glow:${activeTheme.glow};--stage-glow-2:${activeTheme.glow2}">
    <header class="stage-topbar">
      <a class="stage-brand" href="#/">
        <span class="stage-brand-icon">${roundtableSvg(20)}</span>
        <span><strong>思想圆桌</strong><small>ROUNDTABLE</small></span>
      </a>
      <div class="stage-actions">
        ${idx > 0 ? `<button type="button" class="glass-pill accent" data-action="gallery-goto" data-idx="0">＋ 新议题</button>` : ''}
        ${wb?.available ? `<span class="glass-pill credits" title="WorkBuddy 本地只读积分余额">积分 <strong>${wb.totalCredits}</strong></span>` : ''}
        ${u ? `<span class="glass-pill" title="历史讨论累计 Token"><strong>${fmtNum(u.totalTokens)}</strong> tok</span>` : ''}
        <button type="button" class="glass-pill" data-action="open-archive">历史归档</button>
        <button type="button" class="glass-pill" data-action="open-global-usage">消耗统计</button>
        <button type="button" class="glass-pill" data-action="open-guide">使用指南</button>
        ${themeToggleBtn()}
      </div>
    </header>

    <main class="gallery-stage" id="gallery-stage">
      <button type="button" class="gallery-float-arrow prev" data-action="gallery-prev" ${idx === 0 ? 'disabled' : ''} aria-label="上一张">←</button>
      <button type="button" class="gallery-float-arrow next" data-action="gallery-next" ${idx >= totalCards - 1 ? 'disabled' : ''} aria-label="下一张">→</button>
      <div class="gallery-viewport">
        <div class="gallery-track" style="transform: translateX(-${offsetPx}px)">
          ${composeCard}
          ${posterCards}
        </div>
      </div>
      ${totalCards > 1 ? `<div class="gallery-dots">
        ${Array.from({ length: Math.min(totalCards, 15) }, (_, i) => `<button type="button" class="gallery-dot ${i === idx ? 'is-active' : ''}" data-action="gallery-goto" data-idx="${i}" aria-label="${i === 0 ? '新议题' : `历史讨论 ${i}`}"></button>`).join('')}
        ${totalCards > 15 ? `<span class="hint">+${totalCards - 15}</span>` : ''}
      </div>` : ''}
    </main>
    ${renderConfigDrawer()}
    ${renderGuideModal()}
  </div>`;
}

/* ───────────────────────────── 历史归档页（日历视角 + 思考热点图） ───────────────────────────── */

function renderArchive() {
  const all = state.rooms || [];
  const countsByDate = new Map();
  for (const r of all) {
    const k = dateKeyLocal(r.createdAt || r.updatedAt || Date.now());
    countsByDate.set(k, (countsByDate.get(k) || 0) + 1);
  }

  // 生成过去 26 周（182 天）的热点图格子
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setDate(today.getDate() - 181 - today.getDay());
  const hmCells = [];
  const cur = new Date(start);
  while (cur <= today) {
    const k = dateKeyLocal(cur.getTime());
    const c = countsByDate.get(k) || 0;
    const lvl = c === 0 ? '' : c === 1 ? 'l1' : c === 2 ? 'l2' : c <= 4 ? 'l3' : 'l4';
    hmCells.push(`<button type="button" class="hm-cell ${lvl} ${state.archiveDate === k ? 'is-selected' : ''}" data-action="archive-date" data-date="${k}" title="${k}：${c} 场讨论"></button>`);
    cur.setDate(cur.getDate() + 1);
  }

  // 生成当前月份日历
  const y = state.calYear, m = state.calMonth;
  const firstDay = new Date(y, m, 1);
  const startDow = firstDay.getDay();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const prevDays = new Date(y, m, 0).getDate();
  const calCells = [];
  for (let i = startDow - 1; i >= 0; i--) {
    calCells.push(`<button type="button" class="cal-day is-out" disabled>${prevDays - i}</button>`);
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const k = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const c = countsByDate.get(k) || 0;
    calCells.push(`<button type="button" class="cal-day ${c ? 'has-items' : ''} ${state.archiveDate === k ? 'is-selected' : ''}" data-action="archive-date" data-date="${k}" title="${k}：${c} 场">${d}</button>`);
  }

  const filtered = all.filter((r) => {
    if (state.archiveFilter === 'archived' && !r.archived) return false;
    if (state.archiveFilter === 'active' && r.archived) return false;
    if (state.archiveDate && dateKeyLocal(r.createdAt || r.updatedAt) !== state.archiveDate) return false;
    return true;
  });
  const archivedCount = all.filter((r) => r.archived).length;

  return `<div class="studio-bg">
    <div class="room-sticky-header"><div class="room-sticky-inner">
      <header class="room-top">
        <div class="room-top-left">
          <button type="button" class="back-btn" data-action="go-home">← 返回首页</button>
          <div><div class="room-title-row"><h1>历史归档</h1></div><p class="room-meta">共 ${all.length} 场讨论 · 已归档 ${archivedCount} 场 · 点击热点图或日历按日期筛选</p></div>
        </div>
        <div class="room-top-right">${themeToggleBtn()}</div>
      </header>
    </div></div>

    <div class="page">
      <div class="archive-grid">
        <section class="panel">
          <div class="panel-head" style="margin-bottom:12px">
            <div><span class="kicker">近半年活跃度</span><h2>思考热点图</h2></div>
            <span class="hint">点任意色块按日筛选</span>
          </div>
          <div class="heatmap-wrap"><div class="heatmap-grid">${hmCells.join('')}</div></div>
          <div class="hm-legend">
            <span>少</span>
            <i style="background:var(--surface-2)"></i>
            <i class="hm-cell l1"></i><i class="hm-cell l2"></i><i class="hm-cell l3"></i><i class="hm-cell l4"></i>
            <span>多</span>
          </div>
        </section>

        <section class="panel">
          <div class="cal-head">
            <button type="button" class="btn btn-ghost btn-sm" data-action="cal-prev">←</button>
            <strong>${y} 年 ${m + 1} 月</strong>
            <div style="display:flex;gap:4px">
              <button type="button" class="btn btn-ghost btn-sm" data-action="cal-today">今天</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="cal-next">→</button>
            </div>
          </div>
          <div class="cal-weekdays"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
          <div class="cal-days">${calCells.join('')}</div>
        </section>
      </div>

      <section class="panel">
        <div class="filter-bar">
          <div class="filter-chips">
            ${[['all', `全部历史 (${all.length})`], ['archived', `仅已归档 (${archivedCount})`], ['active', `首页展示中 (${all.length - archivedCount})`]]
              .map(([k, l]) => `<button type="button" class="filter-chip ${state.archiveFilter === k ? 'is-active' : ''}" data-action="archive-filter" data-val="${k}">${l}</button>`).join('')}
          </div>
          ${state.archiveDate ? `<button type="button" class="glass-pill accent" data-action="archive-date-clear">日期：${esc(state.archiveDate)} ×</button>` : `<span class="hint">显示 ${filtered.length} 条记录</span>`}
        </div>
        <div style="display:flex;flex-direction:column;gap:10px">
          ${filtered.map((r) => `<div class="archive-row">
            <div class="archive-row-main" data-action="open-room" data-id="${esc(r.id)}">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span class="tag ${r.archived ? 'neutral' : 'accent'}">${r.archived ? '已归档' : '首页展示中'}</span>
                <span class="tag neutral">${esc(r.presetName || modeLabel(r.mode))}</span>
                ${statusPill(r.status)}
                <span class="hint">${esc(fmtDate(r.createdAt))}</span>
              </div>
              <h3>${esc(r.title || '未命名议题')}</h3>
              <div class="hint">${r.mode === 'chat' ? `${r.chatCount || 0} 条发言` : `${r.cardCount || 0} 条观点 · 保留 ${r.keptCount || 0}`}${r.totalTokens ? ` · ${fmtNum(r.totalTokens)} tok` : ''}</div>
            </div>
            <div class="archive-row-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-action="archive-room" data-id="${esc(r.id)}" data-archived="${r.archived ? '0' : '1'}">${r.archived ? '移回首页' : '归档'}</button>
              <button type="button" class="btn btn-primary btn-sm" data-action="open-room" data-id="${esc(r.id)}">打开</button>
            </div>
          </div>`).join('') || '<div class="placeholder-block">当前筛选条件下没有讨论记录。</div>'}
        </div>
      </section>
    </div>
  </div>`;
}

/* ───────────────────────────── 全局消耗统计页 ───────────────────────────── */

function renderGlobalUsage() {
  const u = state.usageOverview;
  const wb = u?.workbuddy;
  const maxTok = Math.max(1, ...((u?.byModel || []).map((m) => m.totalTokens)));
  return `<div class="studio-bg">
    <div class="room-sticky-header"><div class="room-sticky-inner">
      <header class="room-top">
        <div class="room-top-left">
          <button type="button" class="back-btn" data-action="go-home">← 返回首页</button>
          <div><div class="room-title-row"><h1>消耗与积分统计</h1></div><p class="room-meta">汇总历史讨论 Token（实测 + 估算）与 WorkBuddy 本地只读积分</p></div>
        </div>
        <div class="room-top-right">${themeToggleBtn()}</div>
      </header>
    </div></div>
    <div class="page">
      <div class="kpi-grid">
        <div class="kpi-card"><span>历史讨论数</span><strong>${u?.roomCount ?? 0}</strong><small>${u?.totalCalls ?? 0} 次模型调用</small></div>
        <div class="kpi-card"><span>累计 Token</span><strong>${fmtNum(u?.totalTokens ?? 0)}</strong><small>输入 ${fmtNum(u?.inputTokens ?? 0)} / 输出 ${fmtNum(u?.outputTokens ?? 0)}</small></div>
        <div class="kpi-card"><span>统计精度</span><strong>${u?.measuredCount ?? 0} / ${(u?.measuredCount ?? 0) + (u?.estimatedCount ?? 0)}</strong><small>实测调用数（其余按字数估算）</small></div>
        <div class="kpi-card"><span>WorkBuddy 剩余积分</span><strong>${wb?.available ? wb.totalCredits : '—'}</strong><small>${wb?.available ? `${wb.accounts.length} 个账号缓存` : '未检测到本地积分文件'}</small></div>
      </div>
      <section class="panel" style="margin-bottom:16px">
        <div class="panel-head"><h2>按模型 Token 分布</h2></div>
        ${(u?.byModel || []).length
          ? u.byModel.map((m) => `<div class="bar-row">
              <div style="display:flex;align-items:center;gap:6px">${modelBadge(m.model, 'xs')}<strong>${esc(modelName(m.model))}</strong></div>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, Math.round((m.totalTokens / maxTok) * 100))}%"></div></div>
              <span style="text-align:right;font-variant-numeric:tabular-nums">${fmtNum(m.totalTokens)} tok</span>
            </div>`).join('')
          : '<p class="muted">暂无消耗记录。</p>'}
      </section>
      ${wb?.available ? `<section class="panel">
        <div class="panel-head"><h2>WorkBuddy 积分包（只读）</h2></div>
        <table class="usage-table">
          <thead><tr><th>区域</th><th>账号</th><th>剩余积分</th><th>更新时间</th></tr></thead>
          <tbody>${wb.accounts.map((a) => `<tr><td>${esc(a.regionLabel)}</td><td>${esc(a.accountKey)}</td><td><strong>${a.total}</strong></td><td>${esc(fmtDate(a.updatedAtMs))}</td></tr>`).join('')}</tbody>
        </table>
      </section>` : ''}
    </div>
  </div>`;
}

/* ───────────────────────────── 房间页（冻结吸顶导航 + 通俗文案） ───────────────────────────── */

function tabsForRoom(room) {
  if (room.preset?.mode === 'chat') {
    const msgs = room.chat?.messages?.length || 0;
    return [
      { id: 'chat', label: '群聊现场', count: msgs, state: room.status === 'chat_running' ? 'running' : room.status === 'chat_paused' ? 'wait' : msgs ? 'done' : '' },
      { id: 'roles', label: '参与角色', count: (room.participants || room.models || []).length, state: 'done' },
      { id: 'review', label: '纪要与拍板', state: room.status === 'awaiting_decision' ? 'wait' : room.status === 'reviewing' ? 'running' : room.status === 'done' ? 'done' : '' },
      { id: 'usage', label: '消耗统计', state: '' },
    ];
  }
  const cards = room.round1?.summary?.cards || [];
  const r1Done = ['complete', 'complete_with_errors'].includes(room.round1?.status);
  const r2Done = ['complete', 'complete_with_errors'].includes(room.round2?.status);
  return [
    { id: 'topic', label: '议题整理', state: room.neutralTopic ? 'done' : room.status === 'neutralizing' ? 'running' : '' },
    { id: 'round1', label: '第 1 轮 · 独立作答', count: Object.keys(room.round1?.nodes || {}).length || null, state: r1Done ? 'done' : room.status === 'round1_running' ? 'running' : '' },
    { id: 'prune', label: '观点挑选', count: cards.length || null, state: room.status === 'awaiting_prune' ? 'wait' : cards.length ? 'done' : room.status === 'summarizing' ? 'running' : '' },
    { id: 'round2', label: room.mutationMode === 'parallel' ? '第 2 轮 · 并列对照' : '第 2 轮 · 跨视角重构', state: r2Done ? 'done' : ['assigning', 'round2_running'].includes(room.status) ? 'running' : '' },
    { id: 'review', label: '总结与拍板', state: room.status === 'awaiting_decision' ? 'wait' : room.status === 'reviewing' ? 'running' : ['done', 'ended'].includes(room.status) ? 'done' : '' },
    { id: 'usage', label: '消耗统计', state: '' },
  ];
}

function defaultTabForRoom(room) {
  if (room.preset?.mode === 'chat') return ['awaiting_decision', 'done'].includes(room.status) ? 'review' : 'chat';
  if (room.status === 'neutralizing') return 'topic';
  if (room.status === 'round1_running') return 'round1';
  if (['summarizing', 'awaiting_prune'].includes(room.status)) return 'prune';
  if (['assigning', 'round2_running'].includes(room.status)) return 'round2';
  if (['reviewing', 'awaiting_decision', 'done', 'ended'].includes(room.status)) return 'review';
  return 'topic';
}

function renderTopicTab(room) {
  const nv = room.neutralVersions;
  return `<section class="panel">
    <div class="panel-head">
      <div><span class="kicker">前期准备</span><h2>${nv ? '双盲议题整理对照' : '中立议题'}</h2></div>
      <div class="panel-head-right">
        ${nv ? '<span class="tag accent">两版对照，避免单人带偏</span>' : '<span class="tag neutral">单主持整理</span>'}
        <span class="tag neutral">独立裁决：${esc(modelName(room.arbiterModel || room.hostModel))}</span>
      </div>
    </div>
    ${nv ? `<div class="dual-grid">
      <div class="sub-card"><div class="sub-card-head"><strong>主持人 A · ${esc(nv.a?.name || modelName(room.hostModel))}</strong></div><div class="markdown">${renderMarkdown(nv.a?.text || nv.a?.error || '整理中…')}</div></div>
      <div class="sub-card"><div class="sub-card-head"><strong>主持人 B · ${esc(nv.b?.name || modelName(room.hostModelB))}</strong></div><div class="markdown">${renderMarkdown(nv.b?.text || nv.b?.error || '整理中…')}</div></div>
    </div>` : (room.neutralTopic
      ? `<div class="markdown" style="max-width:70ch">${renderMarkdown(room.neutralTopic)}</div>`
      : `<div class="placeholder-block"><span class="spinner"></span>正在整理无倾向的讨论议题…</div>`)}
    <details class="raw-idea" style="margin-top:16px"><summary>查看原始想法原文</summary><div class="markdown" style="margin-top:8px">${renderMarkdown(room.originalIdea)}</div></details>
  </section>`;
}

function renderNodeCards(nodesObj, keys) {
  const list = keys.map((k) => nodesObj?.[k]).filter(Boolean);
  if (!list.length) return `<div class="placeholder-block">尚未开始…</div>`;
  return `
    <div class="filter-bar">
      <span class="hint">共 ${list.length} 位成员作答</span>
      <div class="dark-segmented">
        <button type="button" class="${state.nodeLayout === 'single' ? 'is-active' : ''}" data-action="node-layout" data-val="single">舒适单栏</button>
        <button type="button" class="${state.nodeLayout === 'grid' ? 'is-active' : ''}" data-action="node-layout" data-val="grid">双栏对比</button>
      </div>
    </div>
    <div class="node-grid ${state.nodeLayout === 'single' ? 'is-single' : ''}">
      ${list.map((n) => `<article class="node-card">
        <div class="node-head">
          ${modelBadge(n.model, 'sm')}
          <div class="node-id"><strong>${esc(n.label || n.name || modelName(n.model))}${n.badge ? ` <span class="tag accent">${esc(n.badge)}</span>` : ''}</strong><span>${esc(n.model)}</span></div>
          <span class="node-state">${esc(NODE_STATE[n.status] || n.status)}</span>
        </div>
        ${n.role ? `<div class="tag warn" style="margin-bottom:8px">${esc(n.role)}</div>` : ''}
        <div class="node-meta"><span>${fmtDur(n.durationMs)}</span>${n.usage?.totalTokens ? `<span>${fmtNum(n.usage.totalTokens)} tok (${n.usage.source === 'measured' ? '实测' : '估算'})</span>` : ''}</div>
        ${n.output ? `<div class="node-output markdown">${renderMarkdown(n.output)}</div>` : (n.status === 'error' || n.status === 'timeout' ? `<div class="node-error">${esc(n.error || '调用失败')}</div>` : '<span class="muted">等待返回…</span>')}
        ${n.thinking ? `<details class="node-thinking"><summary>思考过程 · ${n.thinking.length} 字</summary><pre>${esc(n.thinking)}</pre></details>` : ''}
      </article>`).join('')}
    </div>`;
}

function renderPruneTab(room) {
  const cards = room.round1?.summary?.cards || [];
  const interactive = room.status === 'awaiting_prune';
  const draft = roomDraft(room);
  const f = state.cardFilter;
  const filtered = cards.filter((c) => {
    const st = draft.decisions[c.id]?.status || c.status || 'pending';
    if (f === 'consensus') return c.kind === 'consensus';
    if (f === 'unique') return c.kind === 'unique';
    if (f === 'keep') return st === 'keep';
    if (f === 'drop') return st === 'drop';
    if (f === 'pending') return st === 'pending';
    return true;
  });
  const keptCount = cards.filter((c) => !isCardBlocked(room, c) && (draft.decisions[c.id]?.status || c.status) === 'keep').length;

  return `<section class="panel">
    <div class="panel-head">
      <div><span class="kicker">汇总与挑选</span><h2>挑出你想保留的观点（${cards.length}）</h2></div>
      <div class="panel-head-right">
        ${interactive ? `<button type="button" class="btn btn-ghost btn-sm" data-action="bulk-cards" data-kind="consensus" data-status="keep">全留共识</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="bulk-cards" data-kind="all" data-status="keep">全部保留</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="bulk-cards" data-kind="all" data-status="pending">清空</button>` : ''}
      </div>
    </div>
    ${room.status === 'summarizing' ? `<div class="placeholder-block"><span class="spinner"></span>主持人正在汇总去重、提炼高频共识与独特观点…</div>` : ''}
    ${interactive && room.autoAdvanceAt && !room.autoAdvancePaused ? (() => {
      const rem = Math.max(0, Math.ceil((room.autoAdvanceAt - Date.now()) / 1000));
      const nextLabel = room.mutationMode === 'parallel' ? '并列对照展示' : room.mutationMode === 'skip' ? '结束讨论' : '跨视角重构';
      return `<div class="auto-advance-bar">
        <div class="auto-advance-info">
          <span class="spinner" style="width:14px;height:14px"></span>
          <span>将在 <strong id="auto-advance-sec">${rem}</strong> 秒后自动保留可用观点并进入「${esc(nextLabel)}」（点击任意卡片或输入批注会自动暂停）</span>
        </div>
        <div class="auto-advance-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-action="cancel-auto-advance">⏸ 暂停倒计时</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="trigger-auto-advance">⚡ 立即推进</button>
        </div>
      </div>`;
    })() : ''}
    ${cards.length ? `
      <div class="filter-bar">
        <div class="filter-chips">
          ${[['all', '全部'], ['consensus', '高频共识'], ['unique', '独特视角'], ['keep', '已保留'], ['drop', '已淘汰'], ['pending', '待定']]
            .map(([k, l]) => `<button type="button" class="filter-chip ${f === k ? 'is-active' : ''}" data-action="card-filter" data-val="${k}">${l}</button>`).join('')}
        </div>
        <span class="hint">已保留 <strong>${keptCount}</strong> / ${cards.length}</span>
      </div>
      <div class="readable-stack">
        ${filtered.map((c) => {
          const blocked = interactive && isCardBlocked(room, c);
          const st = blocked ? 'blocked' : (draft.decisions[c.id]?.status || c.status || 'pending');
          const note = draft.decisions[c.id]?.note || '';
          return `<article class="idea-card ${st === 'keep' ? 'is-keep' : st === 'drop' ? 'is-drop' : blocked ? 'is-blocked' : ''}">
            <div class="idea-head">
              <span class="idea-id">${esc(c.id)}</span>
              <span class="kind-tag ${esc(c.kind)}">${c.kind === 'consensus' ? '高频共识' : '独特视角'}</span>
              ${blocked ? '<span class="tag warn">全员已提过，无法换人挑刺</span>' : ''}
              <div class="idea-sources">${(c.sources || []).map((id) => `<span class="source-chip">${modelBadge(id, 'xs')}${esc(modelName(id))}</span>`).join('')}</div>
            </div>
            <div class="idea-statement">${esc(c.statement)}</div>
            ${(c.coreLogic || c.premise) ? `<div class="idea-details">
              ${c.coreLogic ? `<div class="idea-detail"><span>核心逻辑</span><p>${esc(c.coreLogic)}</p></div>` : ''}
              ${c.premise ? `<div class="idea-detail"><span>成立前提</span><p>${esc(c.premise)}</p></div>` : ''}
            </div>` : ''}
            ${interactive ? (blocked
              ? `<div class="hint" style="margin-top:8px">所有候选成员都提过这条观点，无法换人挑刺重构；你可以把它写进下方约束，或选择「并列对照展示」。</div>`
              : `<div class="idea-actions">
                  <button type="button" class="choice ${st === 'keep' ? 'active' : ''}" data-action="card-status" data-card-id="${esc(c.id)}" data-status="keep">✓ 保留</button>
                  <button type="button" class="choice danger ${st === 'drop' ? 'active' : ''}" data-action="card-status" data-card-id="${esc(c.id)}" data-status="drop">× 淘汰</button>
                  <input class="card-note" type="text" data-card-note="${esc(c.id)}" value="${esc(note)}" placeholder="加一句批注或补充条件（可选）">
                </div>`) : `<div class="hint" style="margin-top:10px">${st === 'keep' ? '✓ 已保留' : st === 'drop' ? '× 已淘汰' : '待定'}${c.note ? ` · ${esc(c.note)}` : ''}</div>`}
          </article>`;
        }).join('') || '<p class="muted">当前筛选下没有观点卡片。</p>'}
      </div>
      ${interactive ? `<div class="roster-bar">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
          <div><span class="kicker">中途可调阵容</span><h3 style="margin:2px 0 0;font-size:14.5px">调整主持人、第 2 轮模型池、裁决模型或追加补答</h3></div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <span class="hint">主持模型</span>
            <div style="min-width:165px">${renderGlassDropdown('room-host-model', room.hostModel, state.models.map((m) => ({ value: m.id, label: m.name })), { compact: true })}</div>
            <button type="button" class="btn btn-ghost btn-sm" data-action="room-resummarize" ${state.busy ? 'disabled' : ''} title="使用当前主持模型重新汇总第 1 轮已有观点">↻ 重新汇总</button>
            <span class="hint">裁决模型</span>
            <div style="min-width:165px">${renderGlassDropdown('room-arbiter-model', room.arbiterModel || room.hostModel, state.models.map((m) => ({ value: m.id, label: m.name })), { compact: true })}</div>
          </div>
        </div>
        <div class="roster-row">
          <span class="hint" style="min-width:86px">第 2 轮模型池</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;flex:1">
            ${state.models.map((m) => {
              const on = (room.crossModels || room.models || []).includes(m.id);
              return `<button type="button" class="drawer-model-chip ${on ? 'is-selected' : ''}" data-action="room-toggle-cross" data-id="${esc(m.id)}">${modelBadge(m, 'xs')}<span>${esc(m.name)}</span></button>`;
            }).join('')}
          </div>
        </div>
        <div class="roster-row" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line)">
          <span class="hint" style="min-width:86px">追加新视角</span>
          <div style="min-width:180px">${renderGlassDropdown('room-append-model', state.roomAppendModel || state.models.find((m) => !(room.models || []).includes(m.id))?.id || state.models[0]?.id || '', state.models.map((m) => ({ value: m.id, label: m.name })), { compact: true })}</div>
          <button type="button" class="btn btn-ghost btn-sm" data-action="room-append-r1" ${state.busy ? 'disabled' : ''}>＋ 补答第 1 轮并重新汇总</button>
        </div>
      </div>` : ''}
      ${interactive ? `<div class="prune-box">
        <span class="kicker">下一步怎么推进</span>
        <h3>补充现实约束并选择推进方式</h3>
        <textarea id="constraints" class="constraints-input" rows="2" placeholder="可选：补充预算、时间、团队等真实限制条件…">${esc(draft.constraints || '')}</textarea>
        <div class="prune-foot">
          <span class="hint">已保留 <strong>${keptCount}</strong> 条观点</span>
          <div class="prune-buttons">
            <button type="button" class="btn btn-ghost" data-action="submit-end" ${state.busy ? 'disabled' : ''}>直接结束</button>
            <button type="button" class="btn btn-warn" data-action="submit-parallel" ${state.busy || keptCount === 0 ? 'disabled' : ''}>并列对照展示</button>
            <button type="button" class="btn btn-primary" data-action="submit-mutate" ${state.busy || keptCount === 0 ? 'disabled' : ''}>启动跨视角重构 →</button>
          </div>
        </div>
      </div>` : ''}
    ` : ''}
  </section>`;
}

function renderRound2Tab(room) {
  const r2 = room.round2 || {};
  if (room.mutationMode === 'parallel' || r2.mode === 'parallel') {
    const kept = (room.round1?.summary?.cards || []).filter((c) => c.status === 'keep');
    return `<section class="panel">
      <div class="panel-head"><div><span class="kicker">并列对照模式</span><h2>保留观点原样并排展示</h2></div><span class="tag warn">未做改写，保留原文条件</span></div>
      <div class="dual-grid">
        ${kept.map((c) => `<div class="sub-card">
          <div class="sub-card-head"><span class="idea-id">${esc(c.id)}</span><span class="kind-tag ${esc(c.kind)}">${c.kind === 'consensus' ? '共识' : '独特'}</span></div>
          <p style="font-size:14px;line-height:1.7;margin:0 0 8px">${esc(c.statement)}</p>
          ${c.premise ? `<p class="hint" style="margin:0">前提：${esc(c.premise)}</p>` : ''}
        </div>`).join('')}
      </div>
    </section>`;
  }
  const nodes = r2.nodes || {};
  const keys = (r2.assignments || []).map((a) => a.model);
  return `<section class="panel">
    <div class="panel-head"><div><span class="kicker">第 2 轮</span><h2>跨视角重构（只交由其他成员挑刺）</h2></div></div>
    ${room.status === 'assigning' ? `<div class="placeholder-block"><span class="spinner"></span>正在把保留观点分配给非原作者成员…</div>` : ''}
    ${r2.assignments?.length ? `<div class="dual-grid" style="margin-bottom:16px">
      ${r2.assignments.map((a) => `<div class="sub-card">
        <div class="sub-card-head"><strong>${esc(modelName(a.model))}</strong><span class="tag accent">${esc(a.role || '挑刺视角')}</span></div>
        <div class="hint" style="margin-bottom:6px">处理观点：${a.seedIds.map((id) => `<span class="idea-id">${esc(id)}</span>`).join(' ')}</div>
        <p style="font-size:13px;margin:0;color:var(--ink-2)">${esc(a.task)}</p>
      </div>`).join('')}
    </div>` : ''}
    ${keys.length ? renderNodeCards(nodes, keys) : '<div class="placeholder-block">尚未进入第 2 轮。</div>'}
  </section>`;
}

function formatChatContentHtml(text, participants = []) {
  let html = esc(text || '');
  const aliases = participants
    .map((p) => String(p.chatAlias || p.label || '').trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const alias of aliases) {
    const token = `@${esc(alias)}`;
    html = html.split(token).join(`<span class="chat-mention">${token}</span>`);
  }
  return html;
}

function renderChatTab(room) {
  const chat = room.chat || { messages: [] };
  const msgs = chat.messages || [];
  const msgMap = new Map(msgs.map((m) => [m.id, m]));
  const running = room.status === 'chat_running';
  const participants = room.participants || [];
  const speaking = chat.speakingAgentId
    ? (participants.find((p) => p.agentId === chat.speakingAgentId) || { model: chat.speakingAgentId, label: modelName(chat.speakingAgentId), chatAlias: modelName(chat.speakingAgentId) })
    : null;

  return `<section class="panel">
    <div class="panel-head">
      <div><span class="kicker">实时群聊 · 第 ${chat.currentRound || 1} 轮 · 成员互不知晓模型身份</span><h2>自由交锋现场</h2></div>
      <div class="panel-head-right"><span class="tag neutral">${msgs.length} 条发言</span></div>
    </div>
    <div class="chat-wrap">
      <div class="chat-stream">
        ${msgs.map((m) => {
          const isHuman = m.role === 'human';
          const isSys = m.role === 'system';
          const target = m.replyTo ? msgMap.get(m.replyTo) : null;
          const displayWho = isHuman ? '群主 / 引导者' : (m.chatAlias || m.label || m.name);
          return `<div class="chat-msg ${isHuman ? 'is-human' : isSys ? 'is-system' : ''}">
            ${isSys ? '' : modelBadge(m.model, 'sm')}
            <div class="chat-bubble">
              <div class="chat-meta">
                <strong>${esc(displayWho)}</strong>
                ${m.badge ? `<span class="tag accent">${esc(m.badge)}</span>` : ''}
                ${!isHuman && !isSys ? `<span class="hint" title="仅你可见的底层模型">${esc(modelName(m.model))}</span>` : ''}
                ${m.stance ? `<span class="tag ${isHuman ? 'warn' : 'neutral'}">${esc(m.stance)}</span>` : ''}
                <span class="chat-msg-id">${esc(m.id)}</span>
                ${m.durationMs ? `<span class="hint">${fmtDur(m.durationMs)}</span>` : ''}
              </div>
              ${target ? `<div class="chat-quote">↪ 回复 <strong>${esc(target.role === 'human' ? '群主 / 引导者' : (target.chatAlias || target.label || target.name))}</strong> [${esc(target.id)}]：${esc(String(target.content || '').slice(0, 76))}${String(target.content || '').length > 76 ? '…' : ''}</div>` : ''}
              <div class="chat-content">${formatChatContentHtml(m.content || '', participants)}</div>
            </div>
          </div>`;
        }).join('')}
        ${running && speaking ? `<div class="chat-msg" id="chat-live-slot">
          ${modelBadge(speaking.model, 'sm')}
          ${chat.streamingText
            ? `<div class="chat-bubble is-streaming">
                <div class="chat-meta">
                  <strong>${esc(speaking.chatAlias || speaking.label)}</strong>
                  ${speaking.badge ? `<span class="tag accent">${esc(speaking.badge)}</span>` : ''}
                  <span class="hint">正在发言…</span>
                </div>
                <div class="chat-content">${formatChatContentHtml(chat.streamingText, participants)}<span class="stream-cursor"></span></div>
              </div>`
            : `<div class="typing-bubble">
                <span><strong>${esc(speaking.chatAlias || speaking.label)}</strong> ${chat.thinkingChars > 0 ? `正在深度思考中（已思考 ${chat.thinkingChars} 字）` : '正在思考并组织语言'}</span>
                <span class="typing-dots"><i></i><i></i><i></i></span>
              </div>`}
        </div>` : (!msgs.length ? `<div class="placeholder-block"><span class="spinner"></span>等待第一位成员发言…</div>` : '')}
      </div>

      ${!['done', 'ended'].includes(room.status) ? `<div class="chat-composer">
        ${participants.length ? `<div class="chat-mention-bar">
          <span class="chat-mention-label">点名 @：</span>
          ${participants.map((p) => {
            const alias = p.chatAlias || p.label || modelName(p.model);
            return `<button type="button" class="mention-chip" data-action="insert-mention" data-alias="${esc(alias)}" title="点击 @${esc(alias)}，将优先回应你的提问">@${esc(alias)}</button>`;
          }).join('')}
        </div>` : ''}
        <div class="chat-composer-row">
          <textarea id="chat-input" rows="2" placeholder="随时插话或 @某成员 点名追问（Enter 发送，Shift+Enter 换行）…">${esc(state.chatInput)}</textarea>
          <button type="button" class="btn btn-primary" data-action="chat-send">发送</button>
        </div>
        <div class="chat-composer-actions">
          <span class="hint">${running ? '可随时发送消息或 @成员：会立即上墙，被 @ 成员将优先插队回应。' : '输入 @成员名 发送可直接点名唤醒 Ta 立即回应；成员彼此匿名。'}</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${running
              ? `<button type="button" class="btn btn-warn btn-sm" data-action="chat-pause">⏸ 暂停</button>`
              : `<button type="button" class="btn btn-ghost btn-sm" data-action="chat-step">▶ 再聊一轮</button>`}
            <button type="button" class="btn btn-ok btn-sm" data-action="chat-finish">结束并生成纪要</button>
          </div>
        </div>
      </div>` : ''}
    </div>
  </section>`;
}

function renderRolesTab(room) {
  const list = room.participants || (room.models || []).map((m) => ({ agentId: m, model: m, label: modelName(m), badge: '', persona: '' }));
  const editable = !['done', 'ended'].includes(room.status);
  const isChat = room.preset?.mode === 'chat';
  const modelOpts = state.models.map((m) => ({ value: m.id, label: m.name }));
  const personaOpts = [
    { value: 'none', label: '自由视角（无额外人设）' },
    ...state.personas.map((pr) => ({ value: pr.id, label: `${pr.name} · ${pr.badge}` })),
  ];
  const addModelVal = state.roomAddModel || state.models.find((m) => !(room.models || []).includes(m.id))?.id || state.models[0]?.id || '';
  return `<section class="panel">
    <div class="panel-head">
      <div><span class="kicker">角色与模型阵容</span><h2>参与成员（${list.length}）</h2></div>
      ${editable ? `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <span class="hint">${isChat ? '纪要整理模型' : '独立裁决模型'}</span>
        <div style="min-width:170px">${renderGlassDropdown('room-arbiter-model', room.arbiterModel || room.hostModel, modelOpts, { compact: true })}</div>
      </div>` : ''}
    </div>
    <div class="dual-grid">
      ${list.map((p) => `<div class="sub-card">
        <div class="sub-card-head">
          <div style="display:flex;align-items:center;gap:8px">${modelBadge(p.model, 'sm')}<strong>${esc(p.chatAlias || p.label)}</strong></div>
          <div style="display:flex;align-items:center;gap:6px">
            ${p.badge ? `<span class="tag accent">${esc(p.badge)}</span>` : '<span class="tag neutral">自由视角</span>'}
            ${editable && isChat && list.length > 1 ? `<button type="button" class="glass-pill" style="padding:3px 9px;font-size:11.5px;color:var(--danger)" data-action="room-remove-member" data-agent-id="${esc(p.agentId)}" title="移出群聊">移出</button>` : ''}
          </div>
        </div>
        ${editable && isChat
          ? `<div style="display:flex;align-items:center;gap:8px;margin:8px 0">
              <span class="hint" style="white-space:nowrap">底层模型</span>
              <div style="flex:1;min-width:160px">${renderGlassDropdown(`room-member-model-${p.agentId}`, p.model, modelOpts, { compact: true })}</div>
            </div>`
          : `<div class="hint" style="margin-bottom:6px">底层模型（对其他成员隐藏）：<code>${esc(p.model)}</code></div>`}
        <p style="margin:0;font-size:13px;color:var(--ink-2)">${esc(p.persona || '保持原生判断，不施加额外角色约束。')}</p>
      </div>`).join('')}
    </div>
    ${editable && isChat ? `<div class="roster-bar" style="margin-top:16px;margin-bottom:0">
      <span class="kicker">随时拉人进群</span>
      <h3 style="margin:2px 0 8px;font-size:14.5px">邀请新成员加入当前群聊</h3>
      <div class="roster-row">
        <div style="min-width:185px">${renderGlassDropdown('room-add-model', addModelVal, modelOpts, { compact: true })}</div>
        <div style="min-width:210px">${renderGlassDropdown('room-add-persona', state.roomAddPersona || 'none', personaOpts, { compact: true })}</div>
        <button type="button" class="btn btn-primary btn-sm" data-action="room-add-member">＋ 邀请进群</button>
      </div>
    </div>` : ''}
  </section>`;
}

function renderReviewTab(room) {
  const review = room.review || {};
  const s = review.structured;
  const draft = roomDraft(room);
  return `<section class="panel">
    <div class="panel-head">
      <div><span class="kicker">独立裁决 · 最终阶段</span><h2>${room.preset?.mode === 'chat' ? '群聊纪要与拍板' : '最终总结与拍板'}</h2></div>
      <span class="tag neutral">裁决模型：${esc(modelName(room.arbiterModel || room.hostModel))}</span>
    </div>
    ${review.status === 'running' ? `<div class="placeholder-block"><span class="spinner"></span>独立裁决模型正在整理核心分歧与建议…</div>` : ''}
    ${s ? `<div class="readable-stack" style="max-width:960px">
      ${s.tradeoffs?.length ? `<div><h3>核心分歧与权衡</h3><div class="review-grid">${s.tradeoffs.map((t) => `<article class="review-card">
        <h4>${esc(t.title)}</h4>
        <dl class="option-dl">
          <dt>一侧</dt><dd>${esc(t.sideA)}</dd>
          <dt>另一侧</dt><dd>${esc(t.sideB)}</dd>
          ${t.implication ? `<dt>为何不可兼得</dt><dd>${esc(t.implication)}</dd>` : ''}
        </dl>
      </article>`).join('')}</div></div>` : ''}
      ${s.options?.length ? `<div style="margin-top:16px"><h3>可行方向 / 候选方案</h3><div class="review-grid">${s.options.map((o) => `<article class="review-card">
        <h4>${esc(o.name)}</h4>
        ${o.summary ? `<p style="font-size:13px;margin:0 0 8px;color:var(--ink-2)">${esc(o.summary)}</p>` : ''}
        <dl class="option-dl">
          <dt>核心优势</dt><dd>${esc((o.strengths || []).join('；') || '—')}</dd>
          <dt>未验证假设</dt><dd>${esc((o.assumptions || []).join('；') || '—')}</dd>
          <dt>最小验证动作</dt><dd>${esc(o.mvp || '—')}</dd>
        </dl>
      </article>`).join('')}</div></div>` : ''}
      ${s.hostView?.preferred ? `<div class="sub-card" style="margin-top:16px">
        <div class="sub-card-head"><strong>裁决模型倾向（仅供参考）</strong><span class="tag neutral">${esc(modelName(room.arbiterModel || room.hostModel))}</span></div>
        <p style="margin:0 0 6px">${esc(s.hostView.preferred)}</p>
        ${s.hostView.reason ? `<p class="hint" style="margin:0 0 6px">理由：${esc(s.hostView.reason)}</p>` : ''}
        ${s.hostView.counterexample ? `<p class="hint" style="margin:0;color:var(--warn)">反例：${esc(s.hostView.counterexample)}</p>` : ''}
      </div>` : ''}
    </div>` : (review.raw ? `<div class="markdown" style="max-width:72ch">${renderMarkdown(review.raw)}</div>` : (review.status !== 'running' ? '<p class="muted">尚未生成最终总结。</p>' : ''))}
    ${['awaiting_decision', 'ended'].includes(room.status) ? `<div class="decision-box">
      <span class="kicker">由你最终拍板</span>
      <textarea id="final-decision" rows="3" placeholder="记录你的最终选择、保留意见或下一步动作…">${esc(draft.finalDecision || '')}</textarea>
      <input id="final-note" type="text" value="${esc(draft.finalNote || '')}" placeholder="备注（可选）">
      <div style="display:flex;justify-content:flex-end"><button type="button" class="btn btn-primary" data-action="save-decision" ${state.busy ? 'disabled' : ''}>保存最终拍板</button></div>
    </div>` : (room.finalDecision ? `<div class="sub-card" style="max-width:840px;margin:20px auto 0;border-color:var(--ok)">
      <span class="tag ok" style="margin-bottom:8px">已拍板 · ${esc(fmtDate(room.finalDecision.at))}</span>
      <p style="margin:0">${esc(room.finalDecision.decision || '')}</p>
      ${room.finalDecision.note ? `<p class="hint" style="margin:6px 0 0">备注：${esc(room.finalDecision.note)}</p>` : ''}
    </div>` : '')}
  </section>`;
}

function renderRoomUsageTab() {
  const data = state.roomUsage;
  const u = data?.usage;
  const wb = data?.workbuddy;
  if (!u) return `<section class="panel"><div class="placeholder-block"><span class="spinner"></span>正在读取本场消耗统计…</div></section>`;
  const maxTok = Math.max(1, ...u.byModel.map((m) => m.totalTokens));
  return `<section class="panel">
    <div class="panel-head"><div><span class="kicker">Token & Credits</span><h2>本场完整消耗分析</h2></div></div>
    <div class="kpi-grid">
      <div class="kpi-card"><span>总 Token</span><strong>${fmtNum(u.totalTokens)}</strong><small>输入 ${fmtNum(u.inputTokens)} / 输出 ${fmtNum(u.outputTokens)}</small></div>
      <div class="kpi-card"><span>调用次数</span><strong>${u.calls}</strong><small>累计耗时 ${fmtDur(u.totalDurationMs)}</small></div>
      <div class="kpi-card"><span>统计来源</span><strong>${u.measuredCount > 0 ? `${u.measuredCount} 实测` : '字数估算'}</strong><small>${u.estimatedCount ? `${u.estimatedCount} 次为启发式估算` : '全部来自模型返回'}</small></div>
      <div class="kpi-card"><span>WorkBuddy 积分余额</span><strong>${wb?.available ? wb.totalCredits : '—'}</strong><small>来自 dsh-connect-workbuddy 只读缓存</small></div>
    </div>
    <h3 style="margin:0 0 10px;font-size:15px">按模型分布</h3>
    ${u.byModel.map((m) => `<div class="bar-row">
      <div style="display:flex;align-items:center;gap:6px">${modelBadge(m.model, 'xs')}<strong>${esc(modelName(m.model))}</strong></div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, Math.round((m.totalTokens / maxTok) * 100))}%"></div></div>
      <span style="text-align:right">${fmtNum(m.totalTokens)} tok</span>
    </div>`).join('')}
    <h3 style="margin:18px 0 8px;font-size:15px">按阶段分布</h3>
    <table class="usage-table">
      <thead><tr><th>阶段</th><th>调用次数</th><th>输入</th><th>输出</th><th>总计</th><th>耗时</th></tr></thead>
      <tbody>${u.byStage.map((s) => `<tr><td>${esc(STAGE_LABELS[s.stage] || s.stage)}</td><td>${s.calls}</td><td>${fmtNum(s.inputTokens)}</td><td>${fmtNum(s.outputTokens)}</td><td><strong>${fmtNum(s.totalTokens)}</strong></td><td>${fmtDur(s.durationMs)}</td></tr>`).join('')}</tbody>
    </table>
  </section>`;
}

function renderRoom(room) {
  const tabs = tabsForRoom(room);
  const activeTab = state.roomTab && tabs.some((t) => t.id === state.roomTab) ? state.roomTab : defaultTabForRoom(room);
  state.roomTab = activeTab;
  const isRunning = RUNNING_STATUSES.has(room.status);
  const isTerminal = ['done', 'ended', 'error', 'interrupted'].includes(room.status);
  const qu = quickRoomUsage(room);

  let body = '';
  if (activeTab === 'topic') body = renderTopicTab(room);
  else if (activeTab === 'round1') body = `<section class="panel"><div class="panel-head"><div><span class="kicker">第 1 轮</span><h2>独立作答（彼此不可见）</h2></div></div>${renderNodeCards(room.round1?.nodes, (room.participants || []).map((p) => p.agentId).length ? room.participants.map((p) => p.agentId) : room.models)}</section>`;
  else if (activeTab === 'prune') body = renderPruneTab(room);
  else if (activeTab === 'round2') body = renderRound2Tab(room);
  else if (activeTab === 'chat') body = renderChatTab(room);
  else if (activeTab === 'roles') body = renderRolesTab(room);
  else if (activeTab === 'review') body = renderReviewTab(room);
  else if (activeTab === 'usage') body = renderRoomUsageTab();

  return `<div class="studio-bg">
    <div class="room-sticky-header"><div class="room-sticky-inner">
      <header class="room-top">
        <div class="room-top-left">
          <button type="button" class="back-btn" data-action="go-home">← 返回首页</button>
          <div>
            <div class="room-title-row">
              <h1 title="${esc(room.title || '')}">${esc(room.title || '未命名讨论')}</h1>
              ${statusPill(room.status)}
              ${room.originalIdea && room.originalIdea.trim() !== String(room.title || '').trim()
                ? `<button type="button" class="glass-pill" style="padding:3px 10px;font-size:11.5px" data-action="toggle-orig-idea">${state.origIdeaOpen ? '收起原题 ▴' : '查看原题 ▾'}</button>`
                : ''}
            </div>
            <p class="room-meta">${esc(fmtDate(room.createdAt))} · ${esc(modeLabel(room.preset?.mode))} · ${room.diversityMode === 'same_model_agents' ? '同模型分饰多角' : '多模型隔离'}${room.dualBlindHost ? ' · 双盲提炼' : ''}</p>
            ${!isChat && ['neutralizing', 'round1_running', 'summarizing', 'awaiting_prune'].includes(room.status) ? (() => {
              const gm = room.pruneGateMode || 'manual';
              const gsec = room.pruneCountdownSec || 15;
              return `<div class="gate-quick-bar" title="可随时切换第 1 轮汇总后的推进方式">
                <span class="gate-quick-label">阶段推进：</span>
                <button type="button" class="gate-chip ${gm === 'manual' ? 'is-active' : ''}" data-action="room-set-gate" data-val="manual">手动确认</button>
                <button type="button" class="gate-chip ${gm === 'countdown' ? 'is-active' : ''}" data-action="room-set-gate" data-val="countdown">${gsec}s 自动</button>
                <button type="button" class="gate-chip ${gm === 'auto' ? 'is-active' : ''}" data-action="room-set-gate" data-val="auto">免确认直通</button>
              </div>`;
            })() : ''}
          </div>
        </div>
        <div class="room-top-right">
          <button type="button" class="glass-pill" data-action="room-tab" data-tab="usage" title="点击查看完整消耗分析">
            本场 <strong>${fmtNum(qu.totalTokens)}</strong> tok · ${qu.calls} 次
          </button>
          ${isRunning ? `<button type="button" class="btn btn-warn btn-sm" data-action="room-pause">⏸ 暂停</button>` : ''}
          ${!isTerminal ? `<button type="button" class="btn btn-danger btn-sm" data-action="room-stop">⏹ 终止</button>` : ''}
          <button type="button" class="btn btn-ghost btn-sm" data-action="archive-room" data-id="${esc(room.id)}" data-archived="${room.archived ? '0' : '1'}">${room.archived ? '移回首页' : '归档'}</button>
          <a class="btn btn-ghost btn-sm" href="./api/rooms/${esc(room.id)}/export" target="_blank">⇩ 导出</a>
          ${themeToggleBtn()}
        </div>
      </header>

      <nav class="stage-tabs" role="tablist">
        ${tabs.map((t) => `<button type="button" role="tab" class="stage-tab ${t.id === activeTab ? 'is-active' : ''}" data-action="room-tab" data-tab="${t.id}">
          <span class="dot ${t.state || ''}"></span>
          <span>${esc(t.label)}</span>
          ${t.count != null ? `<span class="tab-count">${t.count}</span>` : ''}
        </button>`).join('')}
      </nav>
    </div></div>

    <div class="page">
      ${state.origIdeaOpen && room.originalIdea ? `<div class="orig-idea-box"><div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px"><span class="kicker">原始议题全文</span><button type="button" class="glass-pill" style="padding:2px 8px;font-size:11px" data-action="toggle-orig-idea">收起</button></div>${esc(room.originalIdea)}</div>` : ''}
      ${room.warnings?.length ? `<div class="notice warn">${room.warnings.map((w) => esc(w)).join('；')}</div>` : ''}
      ${body}
      <footer class="page-foot"><span>思想圆桌 · ${esc(room.id)}</span><span>最终决定权始终属于人</span></footer>
    </div>
  </div>`;
}

/* ───────────────────────────── Render & Events ───────────────────────────── */

let pendingRenderAfterCompose = false;

function render() {
  if (state.loading) return;
  if (state.composing) {
    pendingRenderAfterCompose = true;
    return;
  }
  const activeEl = document.activeElement;
  const activeId = activeEl && /^(INPUT|TEXTAREA)$/.test(activeEl.tagName) ? activeEl.id : '';
  const selStart = activeId && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
  const selEnd = activeId && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;
  const scrollTop = activeId ? activeEl.scrollTop : 0;

  if (state.loadError) {
    app.innerHTML = `<div class="studio-bg"><div class="page"><div class="notice error" style="margin-top:40px">${esc(state.loadError)}</div></div></div>`;
    return;
  }
  if (state.view === 'usage') app.innerHTML = renderGlobalUsage();
  else if (state.view === 'archive') app.innerHTML = renderArchive();
  else if (state.view === 'room' && state.room) app.innerHTML = renderRoom(state.room);
  else app.innerHTML = renderHome();

  if (activeId) {
    const restored = document.getElementById(activeId);
    if (restored && /^(INPUT|TEXTAREA)$/.test(restored.tagName)) {
      try {
        restored.focus({ preventScroll: true });
        if (selStart != null && selEnd != null) restored.setSelectionRange(selStart, selEnd);
        restored.scrollTop = scrollTop;
      } catch {}
    }
  }
}

function closeSSE() { if (state.eventSource) { state.eventSource.close(); state.eventSource = null; } }

function openRoom(id) {
  closeSSE();
  state.view = 'room';
  state.configOpen = false;
  state.guideOpen = false;
  state.roomId = id;
  state.roomTab = null;
  state.roomUsage = null;
  state.room = null;
  window.location.hash = `#/room/${id}`;
  api(`./api/rooms/${id}`).then((room) => {
    state.room = room;
    state.roomTab = defaultTabForRoom(room);
    refreshRoomUsage(id);
    render();
    const es = new EventSource(`./api/rooms/${id}/events`);
    state.eventSource = es;
    es.addEventListener('room', (ev) => {
      try {
        const nextRoom = JSON.parse(ev.data);
        const prevRoom = state.room;
        state.room = nextRoom;
        // 仅在群聊流式 delta 更新且核心结构未变化时做局部 DOM 更新，绝不打断切 Tab / 下拉菜单 / 按钮点击！
        const sameChatStructure = prevRoom
          && nextRoom.preset?.mode === 'chat'
          && prevRoom.status === nextRoom.status
          && prevRoom.title === nextRoom.title
          && (prevRoom.chat?.messages?.length || 0) === (nextRoom.chat?.messages?.length || 0)
          && prevRoom.chat?.speakingAgentId === nextRoom.chat?.speakingAgentId
          && (prevRoom.participants?.length || 0) === (nextRoom.participants?.length || 0);
        if (sameChatStructure) {
          const activeTab = state.roomTab || defaultTabForRoom(nextRoom);
          if (activeTab === 'chat') {
            const slot = document.getElementById('chat-live-slot');
            if (slot) {
              const parts = nextRoom.participants || [];
              const sp = parts.find((p) => p.agentId === nextRoom.chat?.speakingAgentId);
              if (sp) {
                const c = nextRoom.chat || {};
                slot.innerHTML = `${modelBadge(sp.model, 'sm')}${c.streamingText
                  ? `<div class="chat-bubble is-streaming"><div class="chat-meta"><strong>${esc(sp.chatAlias || sp.label)}</strong>${sp.badge ? `<span class="tag accent">${esc(sp.badge)}</span>` : ''}<span class="hint">正在发言…</span></div><div class="chat-content">${formatChatContentHtml(c.streamingText, parts)}<span class="stream-cursor"></span></div></div>`
                  : `<div class="typing-bubble"><span><strong>${esc(sp.chatAlias || sp.label)}</strong> ${c.thinkingChars > 0 ? `正在深度思考中（已思考 ${c.thinkingChars} 字）` : '正在思考并组织语言'}</span><span class="typing-dots"><i></i><i></i><i></i></span></div>`}`;
                return;
              }
            }
          } else {
            return;
          }
        }
        if (state.openDropdown) return;
        render();
      } catch {}
    });
    es.onerror = () => { state.connLost = true; };
  }).catch((e) => toast(e.message));
}

async function refreshUsageOverview() { try { state.usageOverview = await api('./api/usage'); } catch {} }
async function refreshRoomUsage(id) {
  try {
    state.roomUsage = await api(`./api/rooms/${id}/usage`);
    if (state.view === 'room' && state.room?.id === id) render();
  } catch {}
}

/** 局部平滑更新画廊焦点（不销毁重建 DOM，确保 CSS transition 丝滑过渡、绝不跳动）。 */
function focusGallery(nextIdx) {
  const homeRooms = activeHomeRooms();
  const maxIdx = homeRooms.length;
  const idx = Math.max(0, Math.min(maxIdx, Number(nextIdx) || 0));
  state.galleryIndex = idx;
  state.openDropdown = null;
  const track = document.querySelector('.gallery-track');
  const shell = document.querySelector('.stage-shell');
  if (!track || !shell) { render(); return; }
  track.style.transform = `translateX(-${idx * 386}px)`;
  const activeTheme = idx > 0 ? posterTheme(homeRooms[idx - 1], idx - 1) : POSTER_THEMES[0];
  shell.style.setProperty('--stage-glow', activeTheme.glow);
  shell.style.setProperty('--stage-glow-2', activeTheme.glow2);
  track.querySelectorAll('.gallery-card').forEach((card, i) => {
    card.classList.toggle('is-active', i === idx);
    if (i === 0) card.dataset.action = idx === 0 ? '' : 'gallery-goto';
  });
  document.querySelectorAll('.gallery-dot').forEach((dot, i) => dot.classList.toggle('is-active', i === idx));
  const prevBtn = document.querySelector('.gallery-float-arrow.prev');
  const nextBtn = document.querySelector('.gallery-float-arrow.next');
  if (prevBtn) prevBtn.disabled = idx === 0;
  if (nextBtn) nextBtn.disabled = idx >= maxIdx;
  const newBtn = document.querySelector('.stage-actions [data-action="gallery-goto"][data-idx="0"]');
  if (idx > 0 && !newBtn) {
    const actions = document.querySelector('.stage-actions');
    if (actions) actions.insertAdjacentHTML('afterbegin', '<button type="button" class="glass-pill accent" data-action="gallery-goto" data-idx="0">＋ 新议题</button>');
  } else if (idx === 0 && newBtn) {
    newBtn.remove();
  }
}

let wheelLock = 0;
window.addEventListener('wheel', (ev) => {
  if (state.view !== 'home' || state.configOpen || state.guideOpen) return;
  if (ev.target?.closest?.('textarea, select, input, .glass-menu')) return;
  if (!ev.target.closest('#gallery-stage')) return;
  const now = Date.now();
  if (now - wheelLock < 220) return;
  const delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
  if (Math.abs(delta) < 16) return;
  wheelLock = now;
  const maxIdx = activeHomeRooms().length;
  const next = Math.max(0, Math.min(maxIdx, state.galleryIndex + (delta > 0 ? 1 : -1)));
  if (next !== state.galleryIndex) focusGallery(next);
}, { passive: true });

document.addEventListener('compositionstart', () => { state.composing = true; });
document.addEventListener('compositionend', () => {
  state.composing = false;
  if (pendingRenderAfterCompose) {
    pendingRenderAfterCompose = false;
    render();
  }
});

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.isComposing && ev.target?.id === 'chat-input' && state.room) {
    if (!ev.shiftKey || ev.metaKey || ev.ctrlKey) {
      ev.preventDefault();
      document.querySelector('[data-action="chat-send"]')?.click();
      return;
    }
  }
  if (state.view !== 'home') return;
  if (ev.key === 'Escape' && (state.configOpen || state.guideOpen || state.openDropdown)) {
    state.configOpen = false; state.guideOpen = false; state.openDropdown = null; render(); return;
  }
  if (state.configOpen || state.guideOpen || /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target?.tagName || '')) return;
  if (ev.key === 'ArrowRight' && state.galleryIndex < activeHomeRooms().length) focusGallery(state.galleryIndex + 1);
  else if (ev.key === 'ArrowLeft' && state.galleryIndex > 0) focusGallery(state.galleryIndex - 1);
});

function updateModelSearchGrid() {
  const grid = document.getElementById('drawer-model-grid');
  if (!grid) { renderDrawerOnly(); return; }
  const q = state.modelSearch.trim().toLowerCase();
  const filtered = q
    ? state.models.filter((m) => m.name.toLowerCase().includes(q)
      || m.id.toLowerCase().includes(q)
      || (m.vendor || '').toLowerCase().includes(q)
      || (m.provider || '').toLowerCase().includes(q))
    : state.models;
  const selectedSet = new Set(state.draft.models);
  grid.innerHTML = filtered.length ? filtered.map((m) => {
    const on = selectedSet.has(m.id);
    return `<button type="button" class="drawer-model-chip ${on ? 'is-selected' : ''}" data-action="toggle-model" data-id="${esc(m.id)}">
      ${modelBadge(m, 'xs')}
      <span class="chip-text"><strong>${esc(m.name)}</strong><small>${esc(m.vendor || m.provider)}</small></span>
      <span class="chip-check">${on ? '✓' : '＋'}</span>
    </button>`;
  }).join('') : '<p class="muted" style="grid-column:1/-1;margin:6px 0">未找到匹配的模型，试试换个关键词。</p>';
}

/** 仅刷新配置抽屉内部，避免重绘背后 100vh 磨砂画廊导致卡顿。 */
function renderDrawerOnly() {
  const existing = document.querySelector('.drawer-backdrop');
  if (!existing || !state.configOpen) { render(); return; }
  const drawer = existing.querySelector('.drawer');
  const scrollPos = drawer ? drawer.scrollTop : 0;
  const tmp = document.createElement('div');
  tmp.innerHTML = renderConfigDrawer();
  const next = tmp.firstElementChild;
  if (next) {
    existing.replaceWith(next);
    const nextDrawer = next.querySelector('.drawer');
    if (nextDrawer) nextDrawer.scrollTop = scrollPos;
  }
}

/** 局部更新自动推进倒计时数字（不触发整页重绘）。 */
setInterval(() => {
  if (state.view !== 'room' || !state.room || state.room.status !== 'awaiting_prune') return;
  if (!state.room.autoAdvanceAt || state.room.autoAdvancePaused) return;
  const el = document.getElementById('auto-advance-sec');
  if (!el) return;
  const rem = Math.max(0, Math.ceil((state.room.autoAdvanceAt - Date.now()) / 1000));
  if (el.textContent !== String(rem)) el.textContent = String(rem);
}, 500);

function cancelAutoAdvanceSilently() {
  if (!state.room || state.room.status !== 'awaiting_prune') return;
  if (!state.room.autoAdvanceAt || state.room.autoAdvancePaused) return;
  state.room.autoAdvanceAt = null;
  state.room.autoAdvancePaused = true;
  document.querySelector('.auto-advance-bar')?.remove();
  api(`./api/rooms/${state.room.id}/auto-advance`, { method: 'POST', body: { action: 'cancel' } }).catch(() => {});
}

document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.id === 'idea') { state.draft.idea = t.value; localStorage.setItem(LS_IDEA, t.value); }
  else if (t.id === 'preset-name') state.draft.presetName = t.value;
  else if (t.id === 'new-persona-name') state.newPersona.name = t.value;
  else if (t.id === 'new-persona-badge') state.newPersona.badge = t.value;
  else if (t.id === 'new-persona-trait') state.newPersona.trait = t.value;
  else if (t.id === 'round1-prompt') state.draft.round1Prompt = t.value;
  else if (t.id === 'round2-prompt') state.draft.round2Prompt = t.value;
  else if (t.id === 'chat-first-prompt') state.draft.chatFirstPrompt = t.value;
  else if (t.id === 'chat-reply-prompt') state.draft.chatReplyPrompt = t.value;
  else if (t.id === 'model-search') {
    state.modelSearch = t.value;
    updateModelSearchGrid();
  } else if (t.id === 'constraints' && state.room) { roomDraft(state.room).constraints = t.value; cancelAutoAdvanceSilently(); }
  else if (t.id === 'final-decision' && state.room) roomDraft(state.room).finalDecision = t.value;
  else if (t.id === 'final-note' && state.room) roomDraft(state.room).finalNote = t.value;
  else if (t.id === 'chat-input') state.chatInput = t.value;
  else if (t.dataset.cardNote && state.room) {
    const d = roomDraft(state.room);
    const id = t.dataset.cardNote;
    d.decisions[id] = d.decisions[id] || { status: 'pending', note: '' };
    d.decisions[id].note = t.value;
    cancelAutoAdvanceSilently();
  } else if (t.dataset.agentIdx != null) {
    const i = Number(t.dataset.agentIdx);
    const f = t.dataset.agentField;
    if (state.draft.participants[i]) state.draft.participants[i][f] = t.value;
  }
});

document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.id === 'home-preset-select') {
    const p = state.presets.find((x) => x.id === t.value);
    if (p) { applyPreset(p); render(); }
    return;
  }
  if (t.dataset.agentPreset != null) {
    const i = Number(t.dataset.agentPreset);
    const val = t.value;
    const target = state.draft.participants[i];
    if (!target) return;
    target.personaId = val;
    if (val === 'none') { target.label = modelName(target.model); target.badge = ''; target.persona = ''; }
    else if (val === 'custom') {
      if (!target.label || target.label === modelName(target.model)) target.label = `自定义角色 #${i + 1}`;
      target.badge = '自定义';
    } else {
      const p = state.personas.find((x) => x.id === val);
      if (p) { target.label = p.name; target.badge = p.badge; target.persona = p.trait; }
    }
    render(); return;
  }
  if (t.id === 'host-model') state.draft.hostModel = t.value;
  else if (t.id === 'host-model-b') state.draft.hostModelB = t.value;
  else if (t.id === 'arbiter-model') state.draft.arbiterModel = t.value;
  else if (t.id === 'mutation-mode') state.draft.mutationMode = t.value;
  else if (t.id === 'base-model') { state.draft.baseModel = t.value; state.draft.participants = []; syncParticipantsFromDraft(); render(); }
  else if (t.id === 'dual-blind') { state.draft.dualBlindHost = t.checked; render(); }
  else if (t.id === 'timeout-sec') state.draft.timeoutSec = Number(t.value) || 300;
  else if (t.id === 'prune-countdown-sec') {
    state.draft.pruneCountdownSec = Math.max(3, Math.min(120, Math.round(Number(t.value) || 15)));
    renderDrawerOnly();
  }
  else if (t.id === 'chat-rounds') state.draft.chatRounds = Number(t.value) || 2;
});

function buildPresetPayload() {
  const d = state.draft;
  const base = selectedPreset() || {};
  return {
    name: d.presetName.trim() || '自定义模式',
    description: `${modeLabel(d.mode)} · ${d.diversityMode === 'same_model_agents' ? '同模型分饰多角' : `${d.models.length} 模型`}`,
    mode: d.mode,
    diversityMode: d.diversityMode,
    dualBlindHost: d.dualBlindHost,
    hostModel: d.hostModel,
    hostModelB: d.hostModelB,
    arbiterModel: d.arbiterModel,
    mutationMode: d.mutationMode,
    pruneGateMode: d.pruneGateMode,
    pruneCountdownSec: d.pruneCountdownSec,
    chatRounds: d.chatRounds,
    models: d.diversityMode === 'same_model_agents' ? [d.baseModel, d.hostModel].filter((v, i, a) => a.indexOf(v) === i) : d.models,
    timeoutSec: d.timeoutSec,
    round1: { ...(base.round1 || {}), promptTemplate: d.round1Prompt || base.round1?.promptTemplate },
    round2: { ...(base.round2 || {}), promptTemplate: d.round2Prompt || base.round2?.promptTemplate },
    prompts: {
      ...(base.prompts || {}),
      ...(d.chatFirstPrompt ? { chatFirst: d.chatFirstPrompt } : {}),
      ...(d.chatReplyPrompt ? { chatReply: d.chatReplyPrompt } : {}),
    },
  };
}

document.addEventListener('click', async (ev) => {
  if (state.openDropdown && !ev.target.closest('.glass-dropdown')) {
    state.openDropdown = null;
    render();
    if (!ev.target.closest('[data-action]')) return;
  }
  if (ev.target.dataset?.action === 'close-config-bg') { state.configOpen = false; state.openDropdown = null; render(); return; }
  if (ev.target.dataset?.action === 'close-guide-bg') { state.guideOpen = false; render(); return; }
  const el = ev.target.closest('[data-action]');
  if (!el || !el.dataset.action) return;
  const act = el.dataset.action;

  if (act === 'toggle-dd') {
    const id = el.dataset.ddId;
    state.openDropdown = state.openDropdown === id ? null : id;
    render(); return;
  }
  if (act === 'pick-dd') {
    const id = el.dataset.ddId;
    const val = el.dataset.val;
    state.openDropdown = null;
    if (id === 'home-preset') {
      const p = state.presets.find((x) => x.id === val);
      if (p) applyPreset(p);
    } else if (id === 'base-model') {
      state.draft.baseModel = val; state.draft.participants = []; syncParticipantsFromDraft();
    } else if (id === 'host-model') state.draft.hostModel = val;
    else if (id === 'host-model-b') state.draft.hostModelB = val;
    else if (id === 'arbiter-model') state.draft.arbiterModel = val;
    else if (id === 'mutation-mode') state.draft.mutationMode = val;
    else if (id === 'room-add-model') state.roomAddModel = val;
    else if (id === 'room-add-persona') state.roomAddPersona = val;
    else if (id === 'room-append-model') state.roomAppendModel = val;
    else if (id === 'room-host-model' && state.room) {
      api(`./api/rooms/${state.room.id}/roster`, { method: 'POST', body: { hostModel: val } })
        .then((updated) => { state.room = updated; toast(`已切换主持模型为 ${modelName(val)}`, 'ok'); render(); })
        .catch((e) => toast(e.message));
      render(); return;
    } else if (id === 'room-arbiter-model' && state.room) {
      api(`./api/rooms/${state.room.id}/roster`, { method: 'POST', body: { arbiterModel: val } })
        .then((updated) => { state.room = updated; toast(`已切换为 ${modelName(val)}`, 'ok'); render(); })
        .catch((e) => toast(e.message));
      render(); return;
    } else if (id.startsWith('room-member-model-') && state.room) {
      const agentId = id.slice('room-member-model-'.length);
      api(`./api/rooms/${state.room.id}/roster`, { method: 'POST', body: { updateParticipant: { agentId, model: val } } })
        .then((updated) => { state.room = updated; toast(`已切换底层模型为 ${modelName(val)}`, 'ok'); render(); })
        .catch((e) => toast(e.message));
      render(); return;
    } else if (id.startsWith('agent-persona-')) {
      const idx = Number(id.replace('agent-persona-', ''));
      const target = state.draft.participants[idx];
      if (target) {
        target.personaId = val;
        if (val === 'none') { target.label = modelName(target.model); target.badge = ''; target.persona = ''; }
        else if (val === 'custom') { if (!target.label || target.label === modelName(target.model)) target.label = `自定义角色 #${idx + 1}`; target.badge = '自定义'; }
        else { const pr = state.personas.find((x) => x.id === val); if (pr) { target.label = pr.name; target.badge = pr.badge; target.persona = pr.trait; } }
      }
    }
    render(); return;
  }
  if (act === 'toggle-persona-mgr') { state.personaMgrOpen = !state.personaMgrOpen; render(); return; }
  if (act === 'create-persona') {
    try {
      const res = await api('./api/personas', { method: 'POST', body: state.newPersona });
      state.personas = res.personas || state.personas;
      state.newPersona = { name: '', badge: '', trait: '' };
      toast(`已新增角色「${res.persona.name}」`, 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }
  if (act === 'delete-persona') {
    try {
      const res = await api(`./api/personas/${el.dataset.id}`, { method: 'DELETE' });
      state.personas = res.personas || state.personas;
      toast('角色已移除', 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }

  if (act === 'toggle-theme') { state.theme = applyTheme(state.theme === 'light' ? 'dark' : 'light'); render(); return; }
  if (act === 'open-config') { state.configOpen = true; render(); return; }
  if (act === 'close-config') { state.configOpen = false; render(); return; }
  if (act === 'open-guide') { state.guideOpen = true; render(); return; }
  if (act === 'close-guide') { state.guideOpen = false; render(); return; }
  if (act === 'set-draft-mode') { state.draft.mode = el.dataset.val; render(); return; }

  if (act === 'save-preset-new' || act === 'save-preset-update') {
    state.savingPreset = true; render();
    try {
      const payload = buildPresetPayload();
      const cur = selectedPreset();
      const res = act === 'save-preset-update' && cur
        ? await api(`./api/presets/${cur.id}`, { method: 'PUT', body: payload })
        : await api('./api/presets', { method: 'POST', body: payload });
      const pRes = await api('./api/presets');
      state.presets = pRes.presets || state.presets;
      if (res?.preset?.id) state.selectedPresetId = res.preset.id;
      toast(act === 'save-preset-update' ? `已保存「${res.preset.name}」` : `已新增模式「${res.preset.name}」`, 'ok');
    } catch (e) { toast(e.message); }
    state.savingPreset = false; render(); return;
  }
  if (act === 'delete-preset') {
    const cur = selectedPreset();
    if (!cur) return;
    try {
      await api(`./api/presets/${cur.id}`, { method: 'DELETE' });
      const pRes = await api('./api/presets');
      state.presets = pRes.presets || [];
      applyPreset(visiblePresets()[0] || state.presets[0]);
      toast('模式已删除（可随时点“恢复默认模板”找回内置模式）', 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }
  if (act === 'restore-presets') {
    try {
      const pRes = await api('./api/presets/restore', { method: 'POST' });
      state.presets = pRes.presets || state.presets;
      toast('已恢复所有默认模板', 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }

  if (act === 'open-archive') {
    closeSSE(); state.view = 'archive';
    api('./api/rooms').then((d) => { state.rooms = d.rooms || []; render(); });
    render(); return;
  }
  if (act === 'archive-filter') { state.archiveFilter = el.dataset.val; render(); return; }
  if (act === 'archive-date') {
    const dt = el.dataset.date;
    state.archiveDate = state.archiveDate === dt ? null : dt;
    render(); return;
  }
  if (act === 'archive-date-clear') { state.archiveDate = null; render(); return; }
  if (act === 'cal-prev') {
    if (state.calMonth === 0) { state.calYear--; state.calMonth = 11; } else state.calMonth--;
    render(); return;
  }
  if (act === 'cal-next') {
    if (state.calMonth === 11) { state.calYear++; state.calMonth = 0; } else state.calMonth++;
    render(); return;
  }
  if (act === 'cal-today') {
    const now = new Date(); state.calYear = now.getFullYear(); state.calMonth = now.getMonth();
    render(); return;
  }
  if (act === 'archive-room') {
    ev.stopPropagation();
    const id = el.dataset.id;
    const archived = el.dataset.archived === '1';
    try {
      const updated = await api(`./api/rooms/${id}/archive`, { method: 'POST', body: { archived } });
      if (state.room && state.room.id === id) state.room = updated;
      const d = await api('./api/rooms');
      state.rooms = d.rooms || [];
      toast(archived ? '已归档，可在「历史归档」中按日期找回' : '已移回首页画廊', 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }
  if (act === 'open-room') { openRoom(el.dataset.id); return; }

  if (act === 'poster-click') {
    const idx = Number(el.dataset.idx);
    if (idx !== state.galleryIndex) focusGallery(idx);
    else openRoom(el.dataset.id);
    return;
  }
  if (act === 'gallery-goto') { focusGallery(Number(el.dataset.idx)); return; }
  if (act === 'gallery-prev') { focusGallery(state.galleryIndex - 1); return; }
  if (act === 'gallery-next') { focusGallery(state.galleryIndex + 1); return; }

  if (act === 'go-home') {
    closeSSE(); state.view = 'home'; state.room = null; window.location.hash = '#/';
    refreshUsageOverview().then(() => api('./api/rooms').then((d) => { state.rooms = d.rooms || []; render(); }));
    render(); return;
  }
  if (act === 'open-global-usage') { closeSSE(); state.view = 'usage'; await refreshUsageOverview(); render(); return; }
  if (act === 'sync-models') {
    state.syncingModels = true; render();
    try {
      const info = await api('./api/models/sync', { method: 'POST' });
      state.models = info.models || state.models;
      state.personas = info.personas || state.personas;
      toast(`已同步 DSH 模型池（共 ${state.models.length} 个可用模型）`, 'ok');
    } catch (e) { toast(e.message); }
    state.syncingModels = false; render(); return;
  }
  if (act === 'set-diversity') { state.draft.diversityMode = el.dataset.val; syncParticipantsFromDraft(); renderDrawerOnly(); return; }
  if (act === 'set-prune-gate') { state.draft.pruneGateMode = el.dataset.val; renderDrawerOnly(); return; }
  if (act === 'toggle-model') {
    const id = el.dataset.id;
    const set = new Set(state.draft.models);
    if (set.has(id)) { if (set.size > 2) set.delete(id); else toast('至少保留 2 个模型'); }
    else set.add(id);
    state.draft.models = state.models.map((m) => m.id).filter((x) => set.has(x));
    syncParticipantsFromDraft(); renderDrawerOnly(); return;
  }
  if (act === 'add-agent') {
    const i = state.draft.participants.length + 1;
    state.draft.participants.push({ agentId: `${state.draft.baseModel}#${i}`, model: state.draft.baseModel, label: `成员 ${i}`, badge: '', persona: '', personaId: 'none' });
    render(); return;
  }
  if (act === 'remove-agent') {
    const i = Number(el.dataset.idx);
    if (state.draft.participants.length > 2) { state.draft.participants.splice(i, 1); render(); }
    else toast('至少保留 2 个角色槽位');
    return;
  }
  if (act === 'start') {
    const d = state.draft;
    if (!d.idea.trim()) { toast('请先写下议题'); return; }
    state.submitting = true; render();
    try {
      const preset = selectedPreset();
      const body = {
        idea: d.idea.trim(),
        presetId: preset?.id || (d.mode === 'chat' ? 'group-chat' : 'scheme-b'),
        diversityMode: d.diversityMode,
        models: d.diversityMode === 'same_model_agents' ? [d.baseModel] : d.models,
        participants: d.participants,
        hostModel: d.hostModel,
        hostModelB: d.hostModelB,
        arbiterModel: d.arbiterModel,
        dualBlindHost: d.dualBlindHost,
        mutationMode: d.mutationMode,
        pruneGateMode: d.pruneGateMode,
        pruneCountdownSec: d.pruneCountdownSec,
        chatRounds: d.chatRounds,
        timeoutSec: d.timeoutSec,
        prompts: d.mode === 'chat' ? {
          ...(d.chatFirstPrompt ? { chatFirst: d.chatFirstPrompt } : {}),
          ...(d.chatReplyPrompt ? { chatReply: d.chatReplyPrompt } : {}),
        } : undefined,
      };
      const room = await api('./api/rooms', { method: 'POST', body });
      state.draft.idea = '';
      localStorage.removeItem(LS_IDEA);
      state.submitting = false; openRoom(room.id);
    } catch (e) { state.submitting = false; render(); toast(e.message); }
    return;
  }

  if (act === 'room-tab') {
    state.roomTab = el.dataset.tab;
    if (state.roomTab === 'usage' && state.room) refreshRoomUsage(state.room.id);
    render(); return;
  }
  if (act === 'room-pause' && state.room) {
    try { state.room = await api(`./api/rooms/${state.room.id}/pause`, { method: 'POST' }); toast('已暂停', 'ok'); render(); }
    catch (e) { toast(e.message); }
    return;
  }
  if (act === 'room-stop' && state.room) {
    try { state.room = await api(`./api/rooms/${state.room.id}/stop`, { method: 'POST' }); toast('已终止讨论，已完成内容已保留', 'ok'); render(); }
    catch (e) { toast(e.message); }
    return;
  }
  if (act === 'cancel-auto-advance' && state.room) {
    try {
      state.room = await api(`./api/rooms/${state.room.id}/auto-advance`, { method: 'POST', body: { action: 'cancel' } });
      toast('已暂停自动推进，可慢慢挑选观点', 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }
  if (act === 'trigger-auto-advance' && state.room) {
    try {
      state.room = await api(`./api/rooms/${state.room.id}/auto-advance`, { method: 'POST', body: { action: 'now' } });
      toast('已启动下一阶段', 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }
  if (act === 'room-set-gate' && state.room) {
    const val = el.dataset.val;
    try {
      state.room = await api(`./api/rooms/${state.room.id}/auto-advance`, {
        method: 'POST',
        body: { action: 'update', pruneGateMode: val, pruneCountdownSec: state.room.pruneCountdownSec || 15 },
      });
      const label = val === 'auto' ? '免确认直通' : val === 'countdown' ? `${state.room.pruneCountdownSec || 15}s 倒计时自动推进` : '手动确认';
      toast(`已切换推进方式：${label}`, 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }

  if (act === 'node-layout') { state.nodeLayout = el.dataset.val; render(); return; }
  if (act === 'card-filter') { state.cardFilter = el.dataset.val; render(); return; }
  if (act === 'card-status' && state.room) {
    cancelAutoAdvanceSilently();
    const d = roomDraft(state.room);
    const id = el.dataset.cardId;
    d.decisions[id] = d.decisions[id] || { status: 'pending', note: '' };
    d.decisions[id].status = el.dataset.status;
    render(); return;
  }
  if (act === 'bulk-cards' && state.room) {
    cancelAutoAdvanceSilently();
    const d = roomDraft(state.room);
    const kind = el.dataset.kind, status = el.dataset.status;
    for (const c of state.room.round1?.summary?.cards || []) {
      if (isCardBlocked(state.room, c)) continue;
      if (kind === 'all' || c.kind === kind) d.decisions[c.id] = { ...(d.decisions[c.id] || {}), status };
    }
    render(); return;
  }
  if (['submit-mutate', 'submit-parallel', 'submit-end'].includes(act) && state.room) {
    const action = act === 'submit-mutate' ? 'mutate' : act === 'submit-parallel' ? 'parallel' : 'end';
    const d = roomDraft(state.room);
    state.busy = true; render();
    try {
      const updated = await api(`./api/rooms/${state.room.id}/prune`, { method: 'POST', body: { decisions: d.decisions, constraints: d.constraints, action } });
      state.room = updated;
      state.roomTab = action === 'mutate' || action === 'parallel' ? 'round2' : 'review';
      toast(action === 'mutate' ? '已启动跨视角重构' : action === 'parallel' ? '已切换为并列对照' : '讨论已结束', 'ok');
    } catch (e) { toast(e.message); }
    state.busy = false; render(); return;
  }
  if (act === 'save-decision' && state.room) {
    const d = roomDraft(state.room);
    state.busy = true; render();
    try {
      state.room = await api(`./api/rooms/${state.room.id}/decision`, { method: 'POST', body: { decision: d.finalDecision, note: d.finalNote } });
      toast('最终决定已记录', 'ok');
    } catch (e) { toast(e.message); }
    state.busy = false; render(); return;
  }
  if (act === 'insert-mention') {
    const alias = el.dataset.alias || '';
    if (!alias) return;
    const tag = `@${alias} `;
    if (!state.chatInput.includes(`@${alias}`)) {
      state.chatInput = (state.chatInput ? `${state.chatInput.trimEnd()} ` : '') + tag;
    }
    render();
    const inputEl = document.getElementById('chat-input');
    if (inputEl) {
      inputEl.focus();
      inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
    }
    return;
  }
  if (act === 'room-add-member' && state.room) {
    const model = state.roomAddModel || state.models.find((m) => !(state.room.models || []).includes(m.id))?.id || state.models[0]?.id;
    if (!model) return;
    const pr = state.roomAddPersona && state.roomAddPersona !== 'none'
      ? state.personas.find((x) => x.id === state.roomAddPersona)
      : null;
    try {
      state.room = await api(`./api/rooms/${state.room.id}/roster`, {
        method: 'POST',
        body: {
          addParticipant: {
            model,
            label: pr?.name || '',
            badge: pr?.badge || '',
            persona: pr?.trait || '',
          },
        },
      });
      toast('新成员已加入群聊，下一轮起参与讨论', 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }
  if (act === 'room-remove-member' && state.room) {
    const agentId = el.dataset.agentId;
    if (!agentId) return;
    try {
      state.room = await api(`./api/rooms/${state.room.id}/roster`, { method: 'POST', body: { removeAgentId: agentId } });
      toast('已移出该成员', 'ok');
      render();
    } catch (e) { toast(e.message); }
    return;
  }
  if (act === 'room-toggle-cross' && state.room) {
    const mid = el.dataset.id;
    const cur = new Set(state.room.crossModels || state.room.models || []);
    if (cur.has(mid)) {
      if (cur.size <= 1) { toast('第 2 轮模型池至少保留 1 个模型'); return; }
      cur.delete(mid);
    } else {
      cur.add(mid);
    }
    try {
      state.room = await api(`./api/rooms/${state.room.id}/roster`, { method: 'POST', body: { crossModels: [...cur] } });
      render();
    } catch (e) { toast(e.message); }
    return;
  }
  if (act === 'toggle-orig-idea') { state.origIdeaOpen = !state.origIdeaOpen; render(); return; }
  if (act === 'room-resummarize' && state.room) {
    state.busy = true; render();
    try {
      state.room = await api(`./api/rooms/${state.room.id}/resummarize`, { method: 'POST', body: {} });
      toast(`已使用 ${modelName(state.room.hostModel)} 重新汇总第 1 轮观点`, 'ok');
    } catch (e) { toast(e.message); }
    state.busy = false; render(); return;
  }
  if (act === 'room-append-r1' && state.room) {
    const model = state.roomAppendModel || state.models.find((m) => !(state.room.models || []).includes(m.id))?.id || state.models[0]?.id;
    if (!model) return;
    state.busy = true; render();
    try {
      state.room = await api(`./api/rooms/${state.room.id}/round1/append`, { method: 'POST', body: { model } });
      state.roomTab = 'round1';
      toast(`已派发 ${modelName(model)} 补答第 1 轮并重新汇总`, 'ok');
    } catch (e) { toast(e.message); }
    state.busy = false; render(); return;
  }
  if (act === 'chat-send' && state.room) {
    const content = state.chatInput.trim();
    if (!content) return;
    const wasRunning = state.room.status === 'chat_running';
    state.chatInput = '';
    const inputEl = document.getElementById('chat-input');
    if (inputEl) inputEl.value = '';
    try {
      state.room = await api(`./api/rooms/${state.room.id}/chat/message`, { method: 'POST', body: { content } });
      render();
      if (wasRunning) toast('已发送，下一位成员将立即看到并回应', 'ok');
    } catch (e) {
      state.chatInput = content;
      toast(e.message);
      render();
    }
    return;
  }
  if (act === 'chat-pause' && state.room) {
    try { state.room = await api(`./api/rooms/${state.room.id}/chat/control`, { method: 'POST', body: { action: 'pause' } }); render(); }
    catch (e) { toast(e.message); }
    return;
  }
  if (act === 'chat-step' && state.room) {
    try { state.room = await api(`./api/rooms/${state.room.id}/chat/control`, { method: 'POST', body: { action: 'step' } }); render(); }
    catch (e) { toast(e.message); }
    return;
  }
  if (act === 'chat-finish' && state.room) {
    try {
      state.room = await api(`./api/rooms/${state.room.id}/chat/control`, { method: 'POST', body: { action: 'finish' } });
      state.roomTab = 'review'; render();
    } catch (e) { toast(e.message); }
    return;
  }
});

async function boot() {
  try {
    const [mRes, pRes, rRes, uRes] = await Promise.all([
      api('./api/models'),
      api('./api/presets'),
      api('./api/rooms'),
      api('./api/usage').catch(() => null),
    ]);
    state.models = mRes.models || [];
    state.personas = mRes.personas || [];
    state.presets = pRes.presets || [];
    state.rooms = rRes.rooms || [];
    state.usageOverview = uRes;
    applyPreset(selectedPreset());
    state.loading = false;
    const match = window.location.hash.match(/^#\/room\/([^/]+)/);
    if (match) openRoom(match[1]);
    else render();
  } catch (e) {
    state.loading = false;
    state.loadError = String(e?.message || e);
    render();
  }
}

boot();
