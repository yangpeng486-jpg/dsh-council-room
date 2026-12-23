/**
 * 对主持人模型的输出做“宽进严出”的解析：
 *  - 容忍代码围栏、前后解释文字、字段别名；
 *  - 所有卡片 / 分配 / 审阅包在这里归一化、编号、校验；
 *  - 主持输出不可解析时，用可解释的规则兜底，而不是让流程卡死。
 */
import { modelName, modelShort } from './models.mjs';

const MAX_CARDS = 24;

function clean(value) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim();
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null || value === '') return [];
  return [value];
}

function uniqueStrings(values) {
  const out = [];
  for (const raw of values) {
    const v = clean(raw);
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

function tryParseJsonLenient(raw) {
  try { return JSON.parse(raw); } catch {}
  // 容忍尾随逗号（如 GLM / 部分国模偶尔在最后一个字段后多写逗号）
  try { return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1')); } catch {}
  return null;
}

/** 从自由文本中找第一个可解析的 JSON 对象（容忍 ```json 围栏、尾随逗号与前后说明）。 */
export function extractJson(input) {
  if (input == null) return null;
  if (typeof input === 'object') return input;
  let text = String(input).trim();
  if (!text) return null;
  // 去掉最外层代码围栏
  const fence = text.match(/^```(?:json|JSON)?\s*\n?([\s\S]*?)\n?```\s*$/);
  if (fence) text = fence[1].trim();
  const direct = tryParseJsonLenient(text);
  if (direct && typeof direct === 'object') return direct;
  // 局部扫描：从每个 { 开始做括号匹配，跳过 {} 之外的文字
  const starts = [];
  for (let i = 0; i < text.length; i++) if (text[i] === '{') starts.push(i);
  for (const start of starts) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const candidate = text.slice(start, i + 1);
          try { return JSON.parse(candidate); } catch {}
          break;
        }
      }
    }
  }
  return null;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把主持人写的来源（id / 展示名 / 短编号）映射回模型池里的稳定 id。 */
export function matchModel(value, models) {
  let v = value;
  if (v && typeof v === 'object') {
    v = v.model || v.id || v.name || v.source || '';
  }
  if (typeof v !== 'string') return null;
  v = v.trim();
  if (!v) return null;
  const lower = v.toLowerCase();
  for (const id of models) if (id.toLowerCase() === lower) return id;
  for (const id of models) if (modelName(id).toLowerCase() === lower) return id;
  for (const id of models) if (modelShort(id).toLowerCase() === lower) return id;
  for (const id of models) {
    const name = modelName(id).toLowerCase();
    if (lower.includes(name) || name.includes(lower)) return id;
  }
  for (const id of models) if (lower.includes(id.toLowerCase())) return id;
  return null;
}

function normalizeSources(value, models) {
  const raw = asArray(value?.sources ?? value?.source ?? value?.models ?? value?.model ?? value);
  const out = [];
  for (const item of raw) {
    const m = matchModel(item, models);
    if (m && !out.includes(m)) out.push(m);
  }
  return out;
}

function nextId(prefix, used) {
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

function baseId(rawId, pattern, prefix, used) {
  const candidate = clean(rawId).replace(/\s+/g, '');
  if (candidate && pattern.test(candidate) && !used.has(candidate)) return candidate;
  return nextId(prefix, used);
}

/**
 * 归一化主持人汇总。
 * 输出卡片：{ id, kind:'consensus'|'unique', statement, sources[], coreLogic, premise, status:'pending', note:'' }
 */
export function normalizeSummary(raw, { models }) {
  if (!raw || typeof raw !== 'object') return null;
  const consensusRaw = asArray(raw.consensus);
  const uniqueRaw = asArray(raw.unique ?? raw.uniqueViews ?? raw.outliers ?? raw.points);
  if (!consensusRaw.length && !uniqueRaw.length) return null;
  const used = new Set();
  const cards = [];
  const pushCard = (item, kind) => {
    if (!item || cards.length >= MAX_CARDS) return;
    if (typeof item === 'string') item = { statement: item };
    const statement = clean(item.statement ?? item.text ?? item.summary ?? item.claim ?? item.title);
    if (!statement) return;
    const sources = normalizeSources(item, models);
    const id = kind === 'consensus'
      ? baseId(item.id, /^C\d+$/i, 'C', used)
      : baseId(item.id, new RegExp(`^${escapeRegExp(sources[0] ? modelShort(sources[0]) : 'X')}\\d+$`, 'i'),
        sources[0] ? modelShort(sources[0]) : 'X', used);
    used.add(id);
    cards.push({
      id,
      kind,
      statement,
      sources,
      coreLogic: clean(item.coreLogic ?? item.logic ?? item.reason ?? ''),
      premise: clean(item.premise ?? item.keyPremise ?? item.assumption ?? item.conditions ?? ''),
      status: 'pending',
      note: '',
    });
  };
  for (const item of consensusRaw) pushCard(item, 'consensus');
  for (const item of uniqueRaw) pushCard(item, 'unique');
  return cards.length ? cards : null;
}

/** 兜底：把每个模型输出拆成独立要点；用于主持 JSON 解析失败时仍能人工剪枝。 */
export function fallbackSummaryCards(nodes, models) {
  const used = new Set();
  const cards = [];
  for (const node of (Array.isArray(nodes) ? nodes : Object.values(nodes || {}))) {
    if (node.status !== 'done' || !node.output) continue;
    const model = node.model;
    if (!models.includes(model)) continue;
    const points = splitOutputPoints(node.output).slice(0, 5);
    for (const point of points) {
      if (cards.length >= MAX_CARDS) break;
      const id = nextId(modelShort(model), used);
      used.add(id);
      cards.push({
        id,
        kind: 'unique',
        statement: point,
        sources: [model],
        coreLogic: '',
        premise: '',
        status: 'pending',
        note: '',
      });
    }
  }
  return cards;
}

function splitOutputPoints(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const marker = /^\s*(?:[-*•·]|\d{1,2}[.、)]|[（(]\d{1,2}[)）]|[一二三四五六七八九十]+[、.])\s*(.*)$/;
  const blocks = [];
  let current = null;
  for (const line of lines) {
    const m = line.match(marker);
    if (m) {
      if (current) blocks.push(current.trim());
      current = m[1] ?? '';
    } else if (current != null) {
      current += (current ? '\n' : '') + line.trim();
    } else {
      // 没有列表标记时按段落切
      if (line.trim()) blocks.push(line.trim());
    }
  }
  if (current) blocks.push(current.trim());
  let cleaned = blocks
    .map((s) => s.replace(/^\*\*|\*\*$/g, '').trim())
    .filter((s) => s.length >= 12);
  if (cleaned.length === 0) {
    const whole = String(text).trim();
    if (whole) cleaned = [whole];
  }
  return cleaned.map((s) => (s.length > 700 ? s.slice(0, 697) + '…' : s));
}

export const LENSES = [
  '挑刺重构',
  '对手打击 / 极端约束',
  '跨界嫁接 / 放大',
  '反向推演 / 第三方案',
];

const LENS_TASKS = {
  '挑刺重构': '揪出这些种子最致命的落地漏洞，并给出反脆弱的重构方案。',
  '对手打击 / 极端约束': '站在最挑剔对手的立场，或假设资源被砍掉 80%，推导降维打击路径或更狠的第三方案。',
  '跨界嫁接 / 放大': '把不同种子嫁接起来，或从用户感知侧把其中一个方向推向极致。',
  '反向推演 / 第三方案': '从失败终局反向推演，找出被忽略的前提，并提出一个不同于现有种子的第三方案。',
};

function seedAllowed(card, model) {
  // 来源未标注时无法校验“非原作者”，允许但由调用方给出 warning。
  return !card.sources?.length || !card.sources.includes(model);
}

function defaultTask(role, seedIds) {
  const base = LENS_TASKS[role]
    || `用「${role || '交叉变异'}」这个功能视角处理种子 ${seedIds.map((id) => `[${id}]`).join('、')}，给出新的判断、反例或重构方案。`;
  return base;
}

/** 程序化兜底分配：保证非原作者 + 尽量覆盖全部种子 + 尽量凑到 3–4 个节点。 */
export function fallbackAssignments({ seeds, models, desiredCount = 4 }) {
  return completeAssignments([], { seeds, models, desiredCount });
}

function completeAssignments(initial, { seeds, models, desiredCount }) {
  const seedMap = new Map(seeds.map((card) => [card.id, card]));
  const warnings = [];
  const countByModel = new Map();
  const byModel = new Map();
  const normalizeModel = (raw) => matchModel(raw, models);
  const allowedSeedsFor = (model) => seeds.filter((card) => seedAllowed(card, model));

  const ensure = (model) => {
    if (!byModel.has(model)) {
      byModel.set(model, {
        model,
        role: LENSES[byModel.size % LENSES.length],
        seedIds: [],
        task: '',
        reason: '',
      });
      countByModel.set(model, 0);
    }
    return byModel.get(model);
  };

  const addSeeds = (assignment, ids, roleOverride) => {
    for (const id of ids) {
      const card = seedMap.get(id);
      if (!card) continue;
      if (!seedAllowed(card, assignment.model)) {
        warnings.push(`种子 [${id}] 的原作者包含 ${modelName(assignment.model)}，已从该节点的分配中移除。`);
        continue;
      }
      if (!assignment.seedIds.includes(id)) assignment.seedIds.push(id);
    }
    if (roleOverride && assignment.seedIds.length && !assignment.role) assignment.role = roleOverride;
    countByModel.set(assignment.model, assignment.seedIds.length);
  };

  // 先吸收主持人给出的分配，并按“非原作者”硬约束删除非法种子
  for (const item of initial) {
    const model = normalizeModel(item?.model);
    if (!model) {
      warnings.push(`主持人分配了一个模型池外的节点「${clean(item?.model)}」，已忽略。`);
      continue;
    }
    let ids = uniqueStrings(asArray(item?.seedIds ?? item?.seeds));
    ids = ids.filter((id) => seedMap.has(id));
    const valid = ids.filter((id) => seedAllowed(seedMap.get(id), model));
    if (valid.length !== ids.length) {
      for (const id of ids) if (!valid.includes(id)) {
        warnings.push(`纠正主持人分配：种子 [${id}] 不得交回原作者 ${modelName(model)}。`);
      }
    }
    if (!valid.length) continue;
    const a = ensure(model);
    addSeeds(a, valid);
    if (a.seedIds.length === valid.length) {
      a.role = clean(item?.role ?? item?.lens) || a.role;
      a.task = clean(item?.task ?? item?.instructions) || a.task;
      a.reason = clean(item?.reason) || a.reason;
    }
  }

  // 来源未标注的种子：无法校验作者，给出 warning
  for (const card of seeds) {
    if (!card.sources?.length) warnings.push(`种子 [${card.id}] 未标注来源，无法校验“绝不交回原作者”约束。`);
  }

  // 覆盖所有保留种子：优先交给一个尚未领取它的非作者节点
  const coverage = () => {
    const m = new Map(seeds.map((card) => [card.id, 0]));
    for (const a of byModel.values()) for (const id of a.seedIds) m.set(id, (m.get(id) || 0) + 1);
    return m;
  };

  for (const card of seeds) {
    const cov = coverage();
    if ((cov.get(card.id) || 0) > 0) continue;
    const eligible = models.filter((model) => seedAllowed(card, model));
    if (!eligible.length) {
      warnings.push(`种子 [${card.id}] 没有可用的非作者节点，未被分配。`);
      continue;
    }
    // 优先塞进一个还没满且目前负载最小的已选节点；否则新建一个（未达上限时）
    let targetModel = null;
    const existingEligible = [...byModel.values()]
      .filter((a) => seedAllowed(card, a.model))
      .sort((a, b) => a.seedIds.length - b.seedIds.length)[0];
    const newcomer = eligible.find((m) => !byModel.has(m));
    if (newcomer && byModel.size < desiredCount) targetModel = newcomer;
    else if (existingEligible) targetModel = existingEligible.model;
    else if (newcomer) targetModel = newcomer;
    if (!targetModel) {
      warnings.push(`种子 [${card.id}] 没有可用的非作者节点，未被分配。`);
      continue;
    }
    const a = ensure(targetModel);
    addSeeds(a, [card.id]);
  }

  // 补足到 3–4 个节点（desiredCount），每个新节点领取它可处理的、当前覆盖较少的种子
  const preferred = [...models].sort((a, b) => {
    const weight = (id) => (id === 'gemini-4-hydrogen' ? 0 : 1);
    return weight(a) - weight(b);
  });
  let lensIndex = byModel.size;
  for (const model of preferred) {
    if (byModel.size >= desiredCount) break;
    if (byModel.has(model)) continue;
    const eligible = allowedSeedsFor(model);
    if (!eligible.length) continue;
    const cov = coverage();
    const picks = [...eligible]
      .sort((a, b) => {
        const d = (cov.get(a.id) || 0) - (cov.get(b.id) || 0);
        return d !== 0 ? d : seeds.indexOf(a) - seeds.indexOf(b);
      })
      .slice(0, 2)
      .map((card) => card.id);
    if (!picks.length) continue;
    const role = LENSES[lensIndex % LENSES.length];
    lensIndex++;
    const a = ensure(model);
    a.role = role;
    addSeeds(a, picks);
    if (a.seedIds.length) {
      a.task = defaultTask(role, a.seedIds);
      a.reason = '规则兜底：按非原作者 + 种子覆盖优先分配。';
    } else {
      byModel.delete(model);
      countByModel.delete(model);
    }
  }

  // 清理空分配、补默认 task；保持模型池顺序
  const order = new Map(models.map((m, i) => [m, i]));
  const assignments = [...byModel.values()]
    .filter((a) => a.seedIds.length > 0)
    .sort((a, b) => (order.get(a.model) ?? 99) - (order.get(b.model) ?? 99))
    .map((a) => ({
      model: a.model,
      role: a.role || LENSES[0],
      seedIds: [...a.seedIds],
      task: a.task || defaultTask(a.role, a.seedIds),
      reason: a.reason || '',
    }));

  return { assignments, warnings: uniqueStrings(warnings), seedMap };
}

/**
 * 校验 / 补全主持人的交叉分配。
 * 返回 { assignments, warnings, uncoveredSeedIds }。
 */
export function normalizeAssignments(raw, { seeds, models, desiredCount = 4 }) {
  const items = asArray(raw?.assignments ?? raw?.tasks ?? raw);
  const { assignments, warnings, seedMap } = completeAssignments(
    items.filter((item) => item && typeof item === 'object'),
    { seeds, models, desiredCount: Math.max(1, Math.min(Number(desiredCount) || 4, models.length)) },
  );
  if (raw && typeof raw === 'object') {
    for (const w of asArray(raw.warnings)) {
      const t = clean(w);
      if (t) warnings.push(t);
    }
  }
  const covered = new Set(assignments.flatMap((a) => a.seedIds));
  const uncoveredSeedIds = seeds.map((c) => c.id).filter((id) => seedMap.has(id) && !covered.has(id));
  return { assignments, warnings: uniqueStrings(warnings), uncoveredSeedIds };
}

/** 归一化决策审阅包；字段缺失时尽量保留可用信息。 */
export function normalizeReview(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const tradeoffs = asArray(raw.tradeoffs ?? raw.tensions).map((item) => {
    if (typeof item === 'string') return { title: '取舍', sideA: item, sideB: '', implication: '' };
    return {
      title: clean(item.title ?? item.name ?? '取舍'),
      sideA: clean(item.sideA ?? item.a ?? item.left ?? ''),
      sideB: clean(item.sideB ?? item.b ?? item.right ?? ''),
      implication: clean(item.implication ?? item.why ?? item.tradeoff ?? item.reason ?? ''),
    };
  }).filter((x) => x.title || x.sideA || x.sideB || x.implication);

  const options = asArray(raw.options ?? raw.survivors ?? raw.proposals).map((item) => {
    if (typeof item === 'string') return { name: '候选方案', summary: item, strengths: [], assumptions: [], mvp: '' };
    return {
      name: clean(item.name ?? item.title ?? '候选方案'),
      summary: clean(item.summary ?? item.description ?? item.core ?? ''),
      strengths: uniqueStrings(asArray(item.strengths ?? item.strength ?? item.coreStrength)),
      assumptions: uniqueStrings(asArray(item.assumptions ?? item.assumption ?? item.biggestAssumption ?? item.unverifiedAssumption)),
      mvp: clean(item.mvp ?? item.minimumValidation ?? item.minimalTest ?? item.validation ?? ''),
    };
  }).filter((x) => x.name || x.summary || x.strengths.length || x.assumptions.length || x.mvp);

  const hv = raw.hostView ?? raw.host_view ?? raw.observation ?? {};
  const hostView = typeof hv === 'string'
    ? { preferred: clean(hv), reason: '', counterexample: '' }
    : {
      preferred: clean(hv.preferred ?? hv.preference ?? hv.choice ?? hv.option ?? ''),
      reason: clean(hv.reason ?? hv.why ?? hv.rationale ?? ''),
      counterexample: clean(hv.counterexample ?? hv.counterExample ?? hv.risk ?? hv.reversal ?? ''),
    };

  const decisions = asArray(raw.decisions ?? raw.openQuestions ?? raw.questions).map((item) => {
    if (typeof item === 'string') return item;
    return clean(item.question ?? item.decision ?? item.text ?? item.title ?? '');
  }).filter(Boolean);

  const usable = tradeoffs.length || options.length || hostView.preferred || hostView.reason || decisions.length;
  if (!usable) return null;
  return { tradeoffs, options, hostView, decisions };
}

export function hasUsableSummary(raw) {
  if (!raw || typeof raw !== 'object') return false;
  return asArray(raw.consensus).length + asArray(raw.unique ?? raw.uniqueViews ?? raw.outliers).length > 0;
}
