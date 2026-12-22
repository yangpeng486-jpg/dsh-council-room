/**
 * Token 消耗估算与 WorkBuddy 积分只读采集。
 *
 * - 若 DSH / LLM 流式接口返回了真实 usage（inputTokens / outputTokens），直接采用并标为 measured。
 * - 若无真实 usage，按中英文字符启发式估算并明确标为 estimated（绝不冒充实测）。
 * - 只读解析 ~/.dsh/.workbuddy-pool.{cn,global}.json 中的积分余额（忽略一切鉴权/令牌字段）。
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** 启发式估算 token 数：中文约 1.6 字/token（≈0.625 token/字），英文约 4 字符/token。 */
export function estimateTokens(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk++;
  }
  const rest = s.length - cjk;
  return Math.max(1, Math.round(cjk * 0.7 + rest / 3.8));
}

export function normalizeUsage({ rawUsage = null, promptText = '', outputText = '', thinkingText = '' } = {}) {
  if (rawUsage && typeof rawUsage === 'object') {
    const inputTokens = Number(
      rawUsage.inputTokens ?? rawUsage.input_tokens ?? rawUsage.promptTokens ?? rawUsage.prompt_tokens ?? 0,
    );
    const outputTokens = Number(
      rawUsage.outputTokens ?? rawUsage.output_tokens ?? rawUsage.completionTokens ?? rawUsage.completion_tokens ?? 0,
    );
    const cacheReadTokens = Number(
      rawUsage.cacheReadTokens ?? rawUsage.cache_read_input_tokens ?? rawUsage.cachedTokens ?? 0,
    );
    const totalTokens = Number(rawUsage.totalTokens ?? rawUsage.total_tokens ?? (inputTokens + outputTokens));
    if (inputTokens > 0 || outputTokens > 0 || totalTokens > 0) {
      return {
        inputTokens: Math.max(0, Math.round(inputTokens)),
        outputTokens: Math.max(0, Math.round(outputTokens)),
        cacheReadTokens: Math.max(0, Math.round(cacheReadTokens)),
        totalTokens: Math.max(0, Math.round(totalTokens || (inputTokens + outputTokens))),
        source: 'measured',
      };
    }
  }
  const inputTokens = estimateTokens(promptText);
  const outputTokens = estimateTokens(outputText) + estimateTokens(thinkingText);
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens: 0,
    totalTokens: inputTokens + outputTokens,
    source: 'estimated',
  };
}

export function addUsageRecord(room, record) {
  if (!room) return;
  room.usageLog = Array.isArray(room.usageLog) ? room.usageLog : [];
  const u = record.usage || normalizeUsage({});
  room.usageLog.push({
    id: `u-${room.usageLog.length + 1}`,
    at: Date.now(),
    stage: record.stage || 'other',
    label: record.label || '',
    agentId: record.agentId || record.model || '',
    model: record.model || '',
    provider: record.provider || '',
    durationMs: Number(record.durationMs) || 0,
    inputTokens: Number(u.inputTokens) || 0,
    outputTokens: Number(u.outputTokens) || 0,
    cacheReadTokens: Number(u.cacheReadTokens) || 0,
    totalTokens: Number(u.totalTokens) || ((Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0)),
    source: u.source === 'measured' ? 'measured' : 'estimated',
    ok: record.ok !== false,
  });
}

export function summarizeRoomUsage(room) {
  const log = Array.isArray(room?.usageLog) ? room.usageLog : [];
  const byModel = {};
  const byStage = {};
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let totalTokens = 0;
  let measuredCount = 0;
  let estimatedCount = 0;
  let totalDurationMs = 0;

  // 兼容旧房间（没有 usageLog 时，从各节点与输出估算一次）
  const entries = log.length ? log : deriveLegacyUsage(room);

  for (const e of entries) {
    const inp = Number(e.inputTokens) || 0;
    const out = Number(e.outputTokens) || 0;
    const cache = Number(e.cacheReadTokens) || 0;
    const tot = Number(e.totalTokens) || (inp + out);
    inputTokens += inp;
    outputTokens += out;
    cacheReadTokens += cache;
    totalTokens += tot;
    totalDurationMs += Number(e.durationMs) || 0;
    if (e.source === 'measured') measuredCount++;
    else estimatedCount++;

    const mk = e.model || 'unknown';
    if (!byModel[mk]) byModel[mk] = { model: mk, calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, durationMs: 0 };
    byModel[mk].calls++;
    byModel[mk].inputTokens += inp;
    byModel[mk].outputTokens += out;
    byModel[mk].totalTokens += tot;
    byModel[mk].durationMs += Number(e.durationMs) || 0;

    const sk = e.stage || 'other';
    if (!byStage[sk]) byStage[sk] = { stage: sk, calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, durationMs: 0 };
    byStage[sk].calls++;
    byStage[sk].inputTokens += inp;
    byStage[sk].outputTokens += out;
    byStage[sk].totalTokens += tot;
    byStage[sk].durationMs += Number(e.durationMs) || 0;
  }

  return {
    calls: entries.length,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    totalTokens,
    totalDurationMs,
    measuredCount,
    estimatedCount,
    byModel: Object.values(byModel).sort((a, b) => b.totalTokens - a.totalTokens),
    byStage: Object.values(byStage),
    entries,
  };
}

function deriveLegacyUsage(room) {
  if (!room) return [];
  const list = [];
  const topicLen = String(room.neutralTopic || room.originalIdea || '').length;
  for (const key of ['round1', 'round2']) {
    const nodes = Object.values(room[key]?.nodes || {});
    for (const n of nodes) {
      if (!n?.output && !n?.thinking) continue;
      const inp = estimateTokens('x'.repeat(Math.min(topicLen, 1200) + 250));
      const out = estimateTokens(n.output) + estimateTokens(n.thinking);
      list.push({
        stage: key,
        label: n.name || n.model,
        agentId: n.agentId || n.model,
        model: n.model,
        durationMs: Number(n.durationMs) || 0,
        inputTokens: inp,
        outputTokens: out,
        cacheReadTokens: 0,
        totalTokens: inp + out,
        source: 'estimated',
        ok: n.status === 'done',
      });
    }
  }
  if (room.round1?.summary?.raw) {
    const inp = estimateTokens(Object.values(room.round1?.nodes || {}).map((n) => n.output || '').join('\n'));
    const out = estimateTokens(room.round1.summary.raw);
    list.push({
      stage: 'summary',
      label: '主持人汇总',
      agentId: room.hostModel,
      model: room.hostModel,
      durationMs: Number(room.round1.summary.durationMs) || 0,
      inputTokens: inp,
      outputTokens: out,
      cacheReadTokens: 0,
      totalTokens: inp + out,
      source: 'estimated',
      ok: true,
    });
  }
  if (room.review?.raw) {
    const inp = estimateTokens(Object.values(room.round2?.nodes || {}).map((n) => n.output || '').join('\n'));
    const out = estimateTokens(room.review.raw);
    list.push({
      stage: 'review',
      label: '决策审阅包',
      agentId: room.arbiterModel || room.hostModel,
      model: room.arbiterModel || room.hostModel,
      durationMs: Number(room.review.durationMs) || 0,
      inputTokens: inp,
      outputTokens: out,
      cacheReadTokens: 0,
      totalTokens: inp + out,
      source: 'estimated',
      ok: true,
    });
  }
  for (const msg of room.chat?.messages || []) {
    if (msg.role !== 'agent') continue;
    const inp = estimateTokens(room.originalIdea || '') + 300;
    const out = estimateTokens(msg.content) + estimateTokens(msg.thinking);
    list.push({
      stage: 'chat',
      label: msg.name || msg.model,
      agentId: msg.agentId || msg.model,
      model: msg.model,
      durationMs: Number(msg.durationMs) || 0,
      inputTokens: inp,
      outputTokens: out,
      cacheReadTokens: 0,
      totalTokens: inp + out,
      source: 'estimated',
      ok: true,
    });
  }
  return list;
}

/** 读取本机 WorkBuddy 插件的只读积分余额（不读取任何 token/凭据）。 */
export async function readWorkBuddyCredits(dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')) {
  const root = resolve(dshHome);
  const regions = [
    { region: 'cn', label: '国内版', file: join(root, '.workbuddy-pool.cn.json') },
    { region: 'global', label: '国际版', file: join(root, '.workbuddy-pool.global.json') },
  ];
  const accounts = [];
  for (const r of regions) {
    try {
      const data = JSON.parse(await readFile(r.file, 'utf8'));
      const creditsMap = data?.credits && typeof data.credits === 'object' ? data.credits : {};
      for (const [accountKey, entry] of Object.entries(creditsMap)) {
        const c = entry?.credits;
        if (!c || typeof c.total !== 'number') continue;
        const packages = Array.isArray(c.packages)
          ? c.packages.map((p) => ({
            name: String(p.packageName || '积分包'),
            remain: Number(p.remain) || 0,
            size: Number(p.size) || 0,
            monthly: Boolean(p.monthly),
            expiresAtMs: Number(p.expiresAtMs) || null,
          }))
          : [];
        accounts.push({
          region: r.region,
          regionLabel: r.label,
          accountKey: `${r.region}-${String(accountKey).slice(0, 6)}`,
          total: Number(c.total.toFixed(2)),
          updatedAtMs: Number(entry.atMs) || null,
          packageCount: packages.length,
          packages: packages.slice(0, 6),
        });
      }
    } catch {
      // 文件不存在或无权限时静默跳过
    }
  }
  const totalCredits = Number(accounts.reduce((acc, a) => acc + (a.total || 0), 0).toFixed(2));
  return {
    available: accounts.length > 0,
    totalCredits,
    accounts,
    source: 'dsh-connect-workbuddy',
    readAt: Date.now(),
  };
}
