import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractJson, fallbackAssignments, fallbackSummaryCards, normalizeAssignments, normalizeReview, normalizeSummary,
} from '../src/parse.mjs';

const MODELS = ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'hy4std', 'kimi-k3-1', 'minimax-m4', 'glm-5.4'];

test('extractJson tolerates code fences and surrounding prose', () => {
  const parsed = extractJson('好的，结果如下：\n```json\n{"a":1,"text":"带 } 的字符串"}\n```\n以上。');
  assert.deepEqual(parsed, { a: 1, text: '带 } 的字符串' });
});

test('normalizeSummary maps display names to model ids and normalizes ids', () => {
  const raw = {
    consensus: [{ id: 'x', statement: '共识', sources: ['Gemini Hydrogen', 'deepseek-v4.1-flash'] }],
    unique: [
      { id: 'Z9', statement: 'GLM 的独特观点', sources: ['智谱 GLM-5.4'] },
      { id: 'G1', statement: 'Gemini 的独特观点', sources: ['gemini-4-hydrogen'] },
    ],
  };
  const cards = normalizeSummary(raw, { models: MODELS });
  assert.equal(cards.length, 3);
  const consensus = cards.find((c) => c.kind === 'consensus');
  assert.equal(consensus.id, 'C1');
  assert.deepEqual(consensus.sources, ['gemini-4-hydrogen', 'deepseek-v4.1-flash']);
  const glm = cards.find((c) => c.statement.includes('GLM'));
  assert.match(glm.id, /^Z\d+$/);
  assert.ok(cards.some((c) => c.id === 'G1'));
  assert.equal(new Set(cards.map((c) => c.id)).size, cards.length);
});

test('fallbackSummaryCards splits modelOutput into source-labeled cards', () => {
  const nodes = {
    'gemini-4-hydrogen': { model: 'gemini-4-hydrogen', status: 'done', output: '1. 观点 A 核心逻辑内容足够长\n2. 观点 B 另一条足够长的判断' },
    'kimi-k3-1': { model: 'kimi-k3-1', status: 'error', output: '' },
  };
  const cards = fallbackSummaryCards(nodes, MODELS);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((c) => c.id), ['G1', 'G2']);
  assert.ok(cards.every((c) => c.kind === 'unique' && c.sources[0] === 'gemini-4-hydrogen'));
});

test('normalizeAssignments enforces non-author and covers unassigned seeds', () => {
  const seeds = [
    { id: 'C1', statement: '共识', sources: ['gemini-4-hydrogen', 'deepseek-v4.1-flash'], status: 'keep' },
    { id: 'G1', statement: 'Gemini 独特', sources: ['gemini-4-hydrogen'], status: 'keep' },
    { id: 'K1', statement: 'Kimi 独特', sources: ['kimi-k3-1'], status: 'keep' },
  ];
  const raw = {
    assignments: [
      { model: 'gemini-4-hydrogen', role: '挑刺', seedIds: ['G1', 'C1'], task: 't1' },
      { model: 'kimi-k3-1', role: '极端', seedIds: ['K1'], task: 't2' },
      { model: 'deepseek-v4.1-flash', role: '嫁接', seedIds: ['C1'], task: 't3' },
    ],
  };
  const result = normalizeAssignments(raw, { seeds, models: MODELS, desiredCount: 4 });
  assert.ok(result.assignments.length >= 3 && result.assignments.length <= 4);
  for (const a of result.assignments) {
    for (const id of a.seedIds) {
      const seed = seeds.find((s) => s.id === id);
      assert.ok(!seed.sources.includes(a.model), `${a.model} should not receive its own seed ${id}`);
    }
  }
  const covered = new Set(result.assignments.flatMap((a) => a.seedIds));
  assert.deepEqual([...covered].sort(), ['C1', 'G1', 'K1']);
  assert.ok(result.warnings.some((w) => w.includes('不得交回原作者')));
  assert.deepEqual(result.uncoveredSeedIds, []);
});

test('fallbackAssignments distributes seeds only to non-authors', () => {
  const seeds = [{ id: 'G1', statement: 'x', sources: ['gemini-4-hydrogen'], status: 'keep' }];
  const { assignments } = fallbackAssignments({ seeds, models: MODELS, desiredCount: 4 });
  assert.equal(assignments.length, 4);
  assert.ok(assignments.every((a) => a.model !== 'gemini-4-hydrogen'));
  assert.ok(assignments.every((a) => a.seedIds.includes('G1')));
});

test('normalizeReview accepts aliases and rejects empty output', () => {
  assert.equal(normalizeReview({ foo: 1 }), null);
  const review = normalizeReview({
    tradeoffs: [{ title: 'T', a: 'A', b: 'B', why: 'W' }],
    options: [{ name: 'O', strength: 'S', biggestAssumption: 'U', minimalTest: 'M' }],
    host_view: { preference: 'P', reason: 'R', counterexample: 'C' },
    decisions: ['D1'],
  });
  assert.equal(review.tradeoffs[0].sideA, 'A');
  assert.deepEqual(review.options[0].strengths, ['S']);
  assert.deepEqual(review.options[0].assumptions, ['U']);
  assert.equal(review.options[0].mvp, 'M');
  assert.equal(review.hostView.preferred, 'P');
  assert.deepEqual(review.decisions, ['D1']);
});
