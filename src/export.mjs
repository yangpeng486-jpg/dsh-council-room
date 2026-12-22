/** 把一场讨论完整导出为 Markdown（原始输出、剪枝记录、审阅包、最终拍板）。 */
import { modelName, modelShort } from './models.mjs';

const TZ = process.env.COUNCIL_TZ || 'Asia/Shanghai';

export function fmtTime(ms) {
  if (!ms) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).format(new Date(ms)).replace(/\//g, '-');
  } catch {
    return new Date(ms).toISOString();
  }
}

export function fmtDuration(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}m ${s}s`;
}

function escCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function fence(text, lang = '') {
  const value = String(text ?? '');
  const runs = value.match(/`+/g) || [];
  const max = runs.reduce((n, s) => Math.max(n, s.length), 2);
  const f = '`'.repeat(Math.max(3, max + 1));
  return `${f}${lang}\n${value}\n${f}`;
}

const STATUS_LABEL = {
  queued: '排队中', running: '进行中', done: '完成', error: '失败', timeout: '超时',
  interrupted: '中断', pending: '未开始', complete: '完成', complete_with_errors: '完成（部分节点失败）',
};

function nodeBlock(node) {
  const name = node.name || modelName(node.model);
  const lines = [];
  lines.push(`#### ${modelShort(node.model)} · ${name}（${node.model}）`);
  const state = STATUS_LABEL[node.status] || node.status || '未知';
  lines.push(`- 状态：${state}${node.role ? ` · 视角：${node.role}` : ''}${node.durationMs != null ? ` · 耗时：${fmtDuration(node.durationMs)}` : ''}`);
  if (node.error) lines.push(`- 错误：${node.error}`);
  lines.push('');
  lines.push(node.output ? fence(node.output, 'markdown') : '（没有可用的原始输出）');
  lines.push('');
  return lines.join('\n');
}

function cardsBlock(cards, kind) {
  const list = cards.filter((c) => c.kind === kind);
  if (!list.length) return '（无）\n';
  return list.map((card) => {
    const sources = card.sources?.length
      ? card.sources.map((id) => `${modelName(id)}（${id}）`).join(' / ')
      : '未标注';
    const lines = [`- **[${card.id}]** ${card.statement}`];
    if (card.coreLogic) lines.push(`  - 核心逻辑：${card.coreLogic}`);
    if (card.premise) lines.push(`  - 最大前提：${card.premise}`);
    if (kind === 'consensus') lines.push(`  - 来源：${sources}`);
    return lines.join('\n');
  }).join('\n') + '\n';
}


/**
 * @param {object} room
 * @returns {string}
 */
export function buildMarkdown(room) {
  const preset = room.preset || {};
  const out = [];
  out.push(`# 众议厅 · ${room.title || '未命名讨论'}`);
  out.push('');
  out.push(`> 讨论 ID：\`${room.id}\` · 模式：${preset.name || room.mode} · 状态：${room.status}`);
  out.push(`> 创建：${fmtTime(room.createdAt)} · 更新：${fmtTime(room.updatedAt)} · 总耗时：${fmtDuration(room.endedAt && room.createdAt ? room.endedAt - room.createdAt : (room.updatedAt || 0) - (room.createdAt || 0))}`);
  out.push(`> 主持模型：${modelName(room.hostModel)}（${room.hostModel}） · 首轮参与：${(room.models || []).map((id) => `${modelName(id)}（${id}）`).join('、')}`);
  const crossModels = (room.crossModels?.length ? room.crossModels : room.models) || [];
  out.push(`> 交叉变异候选池：${crossModels.map((id) => `${modelName(id)}（${id}）`).join('、')}`);
  out.push('');

  out.push('## 原始想法');
  out.push('');
  out.push(room.originalIdea || '（空）');
  out.push('');
  out.push('## 原始议题（主持人中立化）');
  out.push('');
  out.push(room.neutralTopic || '（尚未生成）');
  out.push('');

  // 阶段 1
  const r1 = room.round1 || {};
  out.push(`## 阶段 1 · ${preset.round1?.label || '首轮盲写'}`);
  out.push('');
  out.push(`- 执行规则：${preset.round1?.order || 'parallel'} · 可见性：${preset.round1?.visibility || 'isolated'} · ${preset.round1?.useRoles ? '启用角色视角' : '不绑定静态人设'}`);
  out.push(`- 阶段耗时：${fmtDuration(r1.wallMs)}（开始 ${fmtTime(r1.startedAt)}）`);
  if (r1.summary?.status) out.push(`- 主持人汇总状态：${STATUS_LABEL[r1.summary.status] || r1.summary.status}`);
  out.push('');
  out.push('### 各模型原始输出（盲写隔离轮）');
  out.push('');
  const r1Nodes = Object.values(r1.nodes || {});
  out.push(r1Nodes.length ? r1Nodes.map(nodeBlock).join('\n') : '_（尚未开始）_\n');

  out.push('### 主持人汇总');
  out.push('');
  if (r1.summary?.cards?.length) {
    out.push('#### 高频共识');
    out.push('');
    out.push(cardsBlock(r1.summary.cards, 'consensus'));
    out.push('#### 独特 / 异类视角');
    out.push('');
    out.push(cardsBlock(r1.summary.cards, 'unique'));
    if (r1.summary.usedFallback) out.push('> 注意：主持人汇总未能按结构化 JSON 解析，以上卡片由规则兜底生成（直接拆分各模型要点），未做共识/作者校验。');
  } else {
    out.push('（尚无汇总）\n');
  }
  if (r1.summary?.raw) {
    out.push('#### 主持人原始汇总输出');
    out.push('');
    out.push(fence(r1.summary.raw, 'text'));
    out.push('');
  }

  // 审阅点 1
  out.push('## 审阅点 1 · 人工剪枝记录');
  out.push('');
  const cards = r1.summary?.cards || [];
  if (cards.length) {
    out.push('| 编号 | 类型 | 来源 | 观点 | 决定 | 批注 |');
    out.push('|---|---|---|---|---|---|');
    for (const card of cards) {
      const decision = card.status === 'keep' ? '保留' : card.status === 'drop' ? '淘汰' : '未处理';
      const sources = (card.sources || []).map((id) => modelName(id)).join(' / ') || '未标注';
      out.push(`| ${escCell(card.id)} | ${card.kind === 'consensus' ? '共识' : '独特'} | ${escCell(sources)} | ${escCell(card.statement)} | ${decision} | ${escCell(card.note || '')} |`);
    }
  } else {
    out.push('（尚未汇总出可剪枝的观点）');
  }
  out.push('');
  out.push('**用户补充的真实约束**');
  out.push('');
  out.push(room.userConstraints?.trim() ? room.userConstraints.trim() : '（无）');
  out.push('');

  // 阶段 2
  const r2 = room.round2 || {};
  if (r2.assignments?.length || r2.nodes) {
    out.push(`## 阶段 2 · ${preset.round2?.label || '交叉变异'}`);
    out.push('');
    out.push(`- 执行规则：${preset.round2?.order || 'parallel'} · ${preset.round2?.useRoles ? '启用功能性视角' : '不预设角色'} · 非原作者约束：强制`);
    out.push(`- 分配来源：${r2.assignmentSource === 'host' ? '主持人动态分配 + 程序校验' : '程序兜底分配'}${r2.assignmentError ? `（主持人分配失败：${r2.assignmentError}）` : ''}`);
    out.push(`- 阶段耗时：${fmtDuration(r2.wallMs)}（开始 ${fmtTime(r2.startedAt)}）`);
    out.push('');
    out.push('### 非原作者任务分配');
    out.push('');
    if (r2.assignments?.length) {
      out.push('| 节点 | 视图 | 领取种子 | 具体任务 |');
      out.push('|---|---|---|---|');
      for (const a of r2.assignments) {
        out.push(`| ${escCell(modelName(a.model))}（${a.model}） | ${escCell(a.role || '')} | ${escCell(a.seedIds?.join('、') || '')} | ${escCell(a.task || '')} |`);
      }
      out.push('');
      out.push('校验结果：所有已分配种子均不包含其原作者（或来源未标注的种子已在 warnings 记录）。');
    } else {
      out.push('（尚未分配）');
    }
    if (r2.warnings?.length) {
      out.push('');
      out.push('**分配校验 warnings**');
      out.push('');
      for (const w of r2.warnings) out.push(`- ${w}`);
    }
    out.push('');
    out.push('### 各节点变异输出');
    out.push('');
    const r2Nodes = Object.values(r2.nodes || {});
    out.push(r2Nodes.length ? r2Nodes.map(nodeBlock).join('\n') : '_（尚未开始）_\n');
  }

  // 审阅点 2
  const review = room.review || {};
  if (review.status === 'complete' && review.structured) {
    out.push('## 审阅点 2 · 决策审阅包');
    out.push('');
    out.push('### 核心分歧与真实权衡（Trade-offs）');
    out.push('');
    if (review.structured.tradeoffs?.length) {
      for (const t of review.structured.tradeoffs) {
        out.push(`#### ${t.title || '取舍'}`);
        out.push('');
        if (t.sideA) out.push(`- **一侧**：${t.sideA}`);
        if (t.sideB) out.push(`- **另一侧**：${t.sideB}`);
        if (t.implication) out.push(`- **为什么不可兼得**：${t.implication}`);
        out.push('');
      }
    } else out.push('（无）\n');

    out.push('### 幸存方案对比');
    out.push('');
    if (review.structured.options?.length) {
      for (const option of review.structured.options) {
        out.push(`#### ${option.name || '候选方案'}`);
        out.push('');
        if (option.summary) out.push(`${option.summary}\n`);
        out.push(`- **核心优势**：${option.strengths?.length ? option.strengths.join('；') : '（未给出）'}`);
        out.push(`- **最大未验证假设**：${option.assumptions?.length ? option.assumptions.join('；') : '（未给出）'}`);
        out.push(`- **最小验证动作 MVP**：${option.mvp || '（未给出）'}`);
        out.push('');
      }
    } else out.push('（无）\n');

    out.push('### 主持人观察与倾向建议（仅供参考）');
    out.push('');
    const hv = review.structured.hostView || {};
    out.push(hv.preferred ? `- **倾向**：${hv.preferred}` : '- **倾向**：（未给出）');
    if (hv.reason) out.push(`- **理由**：${hv.reason}`);
    if (hv.counterexample) out.push(`- **反例 / 何时会错**：${hv.counterexample}`);
    out.push('');
    out.push('### 待用户拍板项');
    out.push('');
    if (review.structured.decisions?.length) {
      for (const item of review.structured.decisions) out.push(`- [ ] ${item}`);
    } else out.push('（无）');
    out.push('');
  } else if (review.raw) {
    out.push('## 审阅点 2 · 决策审阅包（主持人原文）');
    out.push('');
    if (review.error) out.push(`> ${review.error}`);
    else out.push('> 主持人未按结构化 JSON 输出，以下为原文，供人工阅读。');
    out.push('');
    out.push(review.raw);
    out.push('');
  } else if (review.error) {
    out.push('## 审阅点 2 · 决策审阅包');
    out.push('');
    out.push(`> 主持人整理失败：${review.error}`);
    out.push('');
  }

  // 人工拍板
  out.push('## 人工最终拍板');
  out.push('');
  if (room.finalDecision?.decision || room.finalDecision?.note) {
    if (room.finalDecision.decision) out.push(`${room.finalDecision.decision}\n`);
    if (room.finalDecision.note) out.push(`> 备注：${room.finalDecision.note}\n`);
    out.push(`> 记录时间：${fmtTime(room.finalDecision.at)}`);
  } else {
    out.push('（尚未记录最终决定）');
  }
  out.push('');

  // 附录
  out.push('## 附录 · 过程与元数据');
  out.push('');
  if (room.warnings?.length) {
    out.push('**流程警告**');
    out.push('');
    for (const w of room.warnings) out.push(`- ${w}`);
    out.push('');
  }
  out.push('**规则快照**');
  out.push('');
  out.push(fence(JSON.stringify({
    presetId: room.preset?.id,
    name: room.preset?.name,
    mode: room.preset?.mode,
    models: room.models,
    hostModel: room.hostModel,
    timeoutSec: room.timeoutSec,
    round1: {
      order: preset.round1?.order, visibility: preset.round1?.visibility,
      pauseAfter: preset.round1?.pauseAfter, useRoles: preset.round1?.useRoles,
    },
    round2: {
      order: preset.round2?.order, visibility: preset.round2?.visibility,
      useRoles: preset.round2?.useRoles, assignmentCount: preset.round2?.assignmentCount,
      pool: preset.round2?.pool,
    },
    crossModels: room.crossModels,
  }, null, 2), 'json'));
  out.push('');
  if (review.raw && review.structured) {
    out.push('**主持人原始审阅包输出**');
    out.push('');
    out.push(fence(review.raw, 'text'));
    out.push('');
  }
  out.push('---');
  out.push('');
  out.push('_由众议厅（DSH 多 Agent 头脑风暴聊天室）生成。最终决定权始终属于人。_');
  out.push('');
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
