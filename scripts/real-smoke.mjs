/**
 * 真实端到端冒烟（不参与 npm test）：
 *   node scripts/real-smoke.mjs
 * 依赖本机已启动的众议厅服务（默认 http://127.0.0.1:3090）与可用的 council profile。
 * 会真实调用 Gemini Hydrogen + 3 个 WorkBuddy 模型，产生模型调用费用。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = process.env.COUNCIL_ROOM_URL || 'http://127.0.0.1:3090';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const MODELS = (process.env.SMOKE_MODELS || 'gemini-4-hydrogen,deepseek-v4.1-flash,kimi-k3-1,glm-5.4').split(',').map((s) => s.trim()).filter(Boolean);
const PRESET_ID = process.env.SMOKE_PRESET || 'lite';
const IDEA = '我们想做一个面向非技术用户的 AI 知识库，预算有限，团队只有 3 个人。应该先做个人版、团队版，还是先做某个垂直行业版？';

async function api(path, options = {}) {
  const res = await fetch(base + path, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  if (!res.ok) throw new Error(`${res.status}: ${data?.error || text.slice(0, 300)}`);
  return data;
}

async function waitFor(id, targets, timeoutMs, label) {
  const started = Date.now();
  let last = '';
  let lastPrint = 0;
  for (;;) {
    const room = await api(`/api/rooms/${id}`);
    if (room.status !== last || Date.now() - lastPrint > 20000) {
      console.log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${label}: ${room.status}`);
      last = room.status;
      lastPrint = Date.now();
    }
    if (targets.includes(room.status)) return room;
    if (['error', 'interrupted'].includes(room.status) && !targets.includes(room.status)) return room;
    if (Date.now() - started > timeoutMs) throw new Error(`等待 ${targets.join('/')} 超时；当前 ${room.status}`);
    await delay(3000);
  }
}

function printNodes(stage) {
  for (const node of Object.values(stage?.nodes || {})) {
    console.log(`  - ${node.model}: ${node.status} ${Math.round(node.durationMs || 0)}ms${node.error ? ` | ${String(node.error).slice(0, 240)}` : ''}`);
  }
}

function dumpFailure(room) {
  console.log('\nFAILED ROOM:', room.id);
  console.log('status:', room.status, 'error:', room.error);
  console.log('warnings:', room.warnings);
  console.log('round1:', room.round1?.status, room.round1?.summary?.status, room.round1?.summary?.error);
  printNodes(room.round1);
  console.log('round2:', room.round2?.status, room.round2?.assignmentSource, room.round2?.assignmentError);
  printNodes(room.round2);
  console.log('review:', room.review?.status, room.review?.error);
  console.log('URL:', `${base}/#/room/${room.id}`);
}

const report = { startedAt: new Date().toISOString(), base, models: MODELS };

try {
  const created = await api('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({
      idea: IDEA, presetId: PRESET_ID, models: MODELS,
      hostModel: 'deepseek-v4.1-flash', timeoutSec: 240,
    }),
  });
  console.log('created room:', created.id, `${base}/#/room/${created.id}`);
  report.roomId = created.id;

  const paused = await waitFor(created.id, ['awaiting_prune', 'error', 'interrupted'], 600_000, 'wait');
  if (paused.status !== 'awaiting_prune') { dumpFailure(paused); report.failure = paused; throw new Error('did not reach awaiting_prune'); }
  console.log('\n— 审阅点 1 —');
  console.log('neutral topic:', paused.neutralTopic?.slice(0, 300).replace(/\n/g, ' / '));
  printNodes(paused.round1);
  console.log('wallMs:', paused.round1.wallMs, 'summary:', paused.round1.summary.status, 'fallback:', paused.round1.summary.usedFallback);
  for (const card of paused.round1.summary.cards) {
    console.log(`  [${card.id}] ${card.kind} (${card.sources.join(', ')}) ${card.statement.slice(0, 110)}`);
  }
  report.round1 = {
    wallMs: paused.round1.wallMs,
    nodeCount: Object.keys(paused.round1.nodes || {}).length,
    summaryCards: paused.round1.summary.cards,
    summaryUsedFallback: paused.round1.summary.usedFallback,
    summaryError: paused.round1.summary.error,
    nodes: Object.values(paused.round1.nodes || {}).map((n) => ({ model: n.model, status: n.status, durationMs: n.durationMs, error: n.error })),
  };

  const cards = paused.round1.summary.cards;
  const kept = [];
  // 优先保留“署名来源最多”的观点，用来检验全员共识能否被交给非原作者。
  const primary = [...cards].sort((a, b) => (b.sources?.length || 0) - (a.sources?.length || 0))[0];
  if (primary) kept.push(primary.id);
  const second = cards.find((c) => c.id !== kept[0] && c.kind === 'unique') || cards.find((c) => c.id !== kept[0]);
  if (second) kept.push(second.id);
  const decisions = Object.fromEntries(cards.map((c) => [c.id, {
    status: kept.includes(c.id) ? 'keep' : 'drop',
    note: kept.includes(c.id) ? '端到端测试保留' : '',
  }]));
  console.log('keep:', kept);
  await api(`/api/rooms/${created.id}/prune`, {
    method: 'POST',
    body: JSON.stringify({
      decisions,
      constraints: '团队只有 3 人，预算不超过 20 万，必须在 8 周内上线可售版本。',
      action: 'mutate',
    }),
  });

  const decided = await waitFor(created.id, ['awaiting_decision', 'error', 'interrupted'], 900_000, 'cross');
  if (decided.status !== 'awaiting_decision') { dumpFailure(decided); report.failure = decided; throw new Error('did not reach awaiting_decision'); }
  console.log('\n— 审阅点 2 —');
  console.log('assignments:', decided.round2.assignments.map((a) => `${a.model}${JSON.stringify(a.seedIds)}(${a.role})`).join(' | '));
  console.log('assignmentSource:', decided.round2.assignmentSource, 'warnings:', decided.round2.warnings);
  printNodes(decided.round2);
  console.log('review:', decided.review.status, 'structured:', Boolean(decided.review.structured), 'error:', decided.review.error);
  if (decided.review.structured) {
    console.log('tradeoffs:', decided.review.structured.tradeoffs.length,
      'options:', decided.review.structured.options.length,
      'decisions:', decided.review.structured.decisions.length);
  } else {
    console.log('review raw head:', String(decided.review.raw || '').slice(0, 300));
  }
  report.round2 = {
    assignments: decided.round2.assignments,
    assignmentSource: decided.round2.assignmentSource,
    assignmentError: decided.round2.assignmentError,
    warnings: decided.round2.warnings,
    uncoveredSeedIds: decided.round2.uncoveredSeedIds,
    wallMs: decided.round2.wallMs,
    nodes: Object.values(decided.round2.nodes || {}).map((n) => ({ model: n.model, status: n.status, durationMs: n.durationMs, error: n.error })),
  };
  for (const assignment of decided.round2.assignments) {
    for (const seedId of assignment.seedIds) {
      const card = cards.find((c) => c.id === seedId);
      if (card && card.sources?.includes(assignment.model)) {
        throw new Error(`非原作者约束被破坏：${assignment.model} 领取了自己署名的 ${seedId}`);
      }
    }
  }
  if (decided.round2.uncoveredSeedIds?.length) {
    throw new Error(`保留了未被任何非原作者处理的种子：${decided.round2.uncoveredSeedIds.join(', ')}`);
  }
  report.review = {
    status: decided.review.status, error: decided.review.error,
    tradeoffs: decided.review.structured?.tradeoffs,
    options: decided.review.structured?.options,
    hostView: decided.review.structured?.hostView,
    decisions: decided.review.structured?.decisions,
    rawLength: String(decided.review.raw || '').length,
  };

  const exportRes = await fetch(`${base}/api/rooms/${created.id}/export`);
  const markdown = await exportRes.text();
  await mkdir(join(root, '.preview'), { recursive: true });
  await writeFile(join(root, '.preview', 'real-smoke.md'), markdown, 'utf8');
  console.log('export bytes:', markdown.length, 'saved:', join(root, '.preview', 'real-smoke.md'));
  report.exportBytes = markdown.length;

  report.final = null;
  if (decided.status === 'awaiting_decision') {
    const finished = await api(`/api/rooms/${created.id}/decision`, {
      method: 'POST',
      body: JSON.stringify({
        decision: '先做窄切口个人版 MVP，8 周后用 20 位真实用户验证付费意愿。',
        note: '由真实端到端冒烟测试写入。',
      }),
    });
    console.log('final status:', finished.status);
    report.final = { status: finished.status, decision: finished.finalDecision };
  }
  report.ok = true;
  report.finishedAt = new Date().toISOString();
  await writeFile(join(root, '.preview', 'real-smoke.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('PASS');
} catch (error) {
  report.ok = false;
  report.error = String(error?.stack || error);
  await mkdir(join(root, '.preview'), { recursive: true }).catch(() => {});
  await writeFile(join(root, '.preview', 'real-smoke.json'), JSON.stringify(report, null, 2), 'utf8').catch(() => {});
  console.error('\nFAIL:', error);
  process.exitCode = 1;
}
