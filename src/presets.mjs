/**
 * 内置规则模板（方案 B / 轻量单轮碰撞）。
 * 规则编辑器会把当前预设的深拷贝交给界面；房间创建时再冻结一份快照，
 * 这样之后修改预设不会污染已经在跑的讨论。
 */
import { DEFAULT_MODEL_IDS } from './models.mjs';

const ROUND1_PROMPT = `你正在参加一场多 Agent 同台头脑风暴。本轮是【盲写隔离轮】：你看不到其他参与者的回答，也不会看到其他人的倾向。请只依据下面的原始议题独立作答。

<原始议题>
{{topic}}
</原始议题>

{{personaBlock}}
输出要求：
- 只给出你心中最本质、最有区分度的 2–3 个判断/方向，不要面面俱到。
- 每条判断写清：①一句话判断；②核心逻辑；③成立的最大前提（或最脆弱假设）。
- 禁止万金油套话，不要写“需要综合考虑”“取决于具体情况”这类没有信息量的内容。
- 篇幅：全文不超过 600 字；每条判断约 80–150 字，不要写引言、方法论或客套话。
- 直接基于议题独立思考；不要调用任何工具（包括 bash、文件、搜索），不要请求澄清，不要复述题目。
- 用中文输出，可用简短 Markdown 编号。`;

const ROUND2_PROMPT = `你正在参加一场多 Agent 同台头脑风暴的【交叉变异轮】。本轮不再是盲写：你拿到的是用户从上一轮中剪枝保留的种子（含核心逻辑、前提与原文摘录），以及用户补充的真实约束。种子来自其他成员，你的任务不是复述或夸奖它们，而是进攻、拆解并推进。

<原始议题>
{{topic}}
</原始议题>

<用户新增约束>
{{constraints}}
</用户新增约束>

<剪枝后保留的种子（仅这些内容被允许作为起点）>
{{seeds}}
</剪枝后保留的种子>

{{personaBlock}}
<你本轮的功能视角>
角色：{{role}}
任务：{{task}}
</你本轮的功能视角>

<此前公开输出（仅当规则设置为公开可见时才有）>
{{prior}}
</此前公开输出>

输出要求：
- 只做四类动作之一或组合：挑刺找致命漏洞、拆掉最脆弱假设、嫁接不同种子、反向推演或极端约束改造。禁止互相夸奖、禁止礼貌性铺垫。
- 给出 2–3 个最锋利的产出；每条写清：①新判断/方案；②你具体改了什么、为什么（一次尽量只改一个关键维度，保留与原种子的差异）；③成立的最大前提。
- 篇幅：全文不超过 700 字；每条产出约 120–180 字，不要写引言、方法论或客套话。
- 不要调用任何工具（包括 bash、文件、搜索）；不要请求澄清。
- 用中文输出，可用简短 Markdown 编号。`;

const CHAT_FIRST_PROMPT = `你正在参加一场多人实时群聊讨论。群里的其他人都是与你平等讨论的真实参与者。

<讨论议题>
{{topic}}
</讨论议题>

<目前群聊记录>
{{history}}
</目前群聊记录>

{{personaBlock}}
现在轮到你首次发言，请直接围绕主议题提出你最核心、最独到的判断；若前面已有成员发言，尽量切入尚未被覆盖的角度，不要重复别人已说过的结论，也不要顺着某个细枝末节钻牛角尖。

输出严格 JSON（不要代码围栏、不要多余解释、不要调用工具）：
{
  "replyTo": null,
  "stance": "观点",
  "content": "你的发言（120–240字，像真实群聊里的深度讨论者，口语自然但有锋芒，不要写套话、不要列大纲标题，也不要提及AI或模型）"
}`;

const CHAT_REPLY_PROMPT = `你正在参加一场多人实时群聊讨论。群里的其他人都是与你平等讨论的真实参与者。

<讨论议题>
{{topic}}
</讨论议题>

<目前群聊记录（含消息编号）>
{{history}}
</目前群聊记录>

{{personaBlock}}
请先对照 <讨论议题> 主线，再阅读群聊记录，从以下三种发言方式中自主选择当下最有价值的一种：
1. **提出新视角 / 开新维度**（将 replyTo 设为 null，stance 填 "新视角"）：当你觉得主议题里还有关键维度没被谈到，或大家都陷在局部细节里时，主动跳出来提出一个全新判断。
2. **拉回主线**（将 replyTo 设为 null，stance 填 "拉回主线"）：当群里围绕同一个细枝末节连续争论超过 2 条、已经偏离核心议题时，帮大家把讨论拉回主问题。
3. **回应 / 反驳 / 补充某条发言**（replyTo 填对应消息编号，如 "m2"）：仅当某条观点存在明显漏洞、关键分歧，或群主刚刚发了言 / @了你时，针对性回应。

原则：若群主刚发了言优先回应群主；不要为了反驳而反驳，也不要在同一局部细节上死磕超过两轮，始终服务于 <讨论议题> 本身。

输出严格 JSON（不要代码围栏、不要多余解释、不要调用工具）：
{
  "replyTo": "若选择回应某条发言则填目标消息编号（例如 m2，必须真实存在）；若提出新视角或拉回主线则填 null",
  "stance": "新视角 | 拉回主线 | 反驳 | 补充 | 追问 | 转向",
  "content": "你的发言（100–220字，像真人讨论一样自然犀利，不要客套寒暄，不要重复已说过的结论，不要提及AI或模型）"
}`;

const CHAT_SUMMARY_PROMPT = `你是这场【多轮实时群聊】的独立裁决/纪要整理者。请基于完整群聊记录（含人类主导者的定性引导）整理一份清晰、客观、保留分歧的会议纪要。

<讨论议题>
{{topic}}
</讨论议题>

<完整群聊记录>
{{history}}
</完整群聊记录>

输出严格 JSON（不要代码围栏、不要解释、不要调用工具）：
{
  "tradeoffs": [
    {"title":"核心分歧点","sideA":"一侧立场及代表发言","sideB":"另一侧立场及代表发言","implication":"为什么产生分歧 / 在什么条件下选边"}
  ],
  "options": [
    {"name":"讨论浮现的可行方向","summary":"一两句话","strengths":["优势"],"assumptions":["未验证假设"],"mvp":"下一步最小验证"}
  ],
  "hostView": {"preferred":"独立裁决者的观察倾向（仅供参考）","reason":"理由","counterexample":"反例 / 何时会错"},
  "decisions": ["待人类最终拍板的事项"]
}`;

const NEUTRALIZE_PROMPT = `你是一场多模型头脑风暴的主持人。你的唯一任务是把下面的原始想法改写成一份中立、无倾向的《原始议题》，供所有模型在完全相同的条件下独立作答。

规则：
- 保留原始想法中的目标、背景、关键约束和未知点；把“主张”改写成“待讨论的问题”，不预设结论，不站队。
- 不添加用户没有给出的假设；如果缺少关键前提，单列“待确认前提”，不要自行补全。
- 输出一份简洁的纯文本/Markdown（不超过 600 字），包含：①问题陈述；②背景与约束；③待确认前提（如有）。
- 不要给出你的建议，不要评价任何模型，不要调用任何工具。

<原始想法>
{{idea}}
</原始想法>`;

const SUMMARY_PROMPT = `你是主持汇总者。下面有 {{modelCount}} 个模型对同一份《原始议题》的独立盲写。它们彼此不可见，没有任何交流。

请去重、压缩，区分两类：
A. 高频共识：≥2 个模型不约而同提出的同一判断；标注来源模型。
B. 独特/异类视角：只有一家提出、或明显非主流的切入点；保留其尖锐性。

输出严格 JSON（不要代码围栏、不要解释、不要调用工具）：
{
  "consensus": [
    {"id":"C1","statement":"...","sources":["模型id1","模型id2"],"coreLogic":"...","premise":"..."}
  ],
  "unique": [
    {"id":"G1","statement":"...","sources":["模型id"],"coreLogic":"...","premise":"..."}
  ]
}

硬性规则：
- sources 只能使用下面列出的模型 id，不要编造模型。
- unique 的 id 必须使用来源模型的编号前缀 + 序号（如 G1、G2、D1、K2）；consensus 使用 C1、C2...
- 每条 statement 是 1–2 句可被人工剪枝的独立观点，不要把多个观点揉在一起。
- 每个模型原始回答中的每个本质判断都必须出现在 consensus 或 unique 中；相同判断合并进 consensus，不要重复列出。
- 宁少勿滥：consensus 与 unique 合计不超过 18 条。
- 必须保留尖锐、异类的观点，不要只保留平均意见。

模型与编号前缀：
{{modelMap}}

<原始议题>
{{topic}}
</原始议题>

<各模型原始回答>
{{rawOutputs}}
</各模型原始回答>`;

const ASSIGN_PROMPT = `你是主持人，正在安排【交叉变异轮】。用户已经从上一轮观点中剪枝保留了下面的种子，并补充了约束。

<原始议题>
{{topic}}
</原始议题>

<用户新增约束>
{{constraints}}
</用户新增约束>

<保留的种子（JSON）>
{{seedsJson}}
</保留的种子>

<可用节点>
{{modelMap}}
</可用节点>

硬性约束：
- 核心规则：绝不能把任何种子分配给它的原作者。判断依据是种子的 sources 字段；如果 sources 中包含某个 model，该 model 就不得领取这个种子。
- 选 {{assignmentCount}} 个节点（不超过可用节点数；通常包含 Gemini Hydrogen 和 2–3 个国模），每个节点分配一个动态功能性任务，例如“挑刺重构”“对手打击 / 极端约束”“跨界嫁接 / 放大”“反向推演 / 第三方案”，也可根据当前议题自拟更合适的角色。不要套固定模板。
- 每个节点只能领取它不是作者的种子；一个节点可以领取多个种子；要让每个保留的种子至少被一个非作者节点处理（如果因作者限制确实做不到，在 warnings 中说明）。
- 只输出严格 JSON（不要代码围栏、不要解释）：
{
  "assignments": [
    {"model":"模型id","role":"功能性视角","seedIds":["G1","K2"],"task":"具体要它做什么（结合议题和种子，不要泛泛）","reason":"为什么选它"}
  ],
  "warnings": []
}`;

const REVIEW_PROMPT = `你是主持人。交叉变异轮已完成。请把全部变异结果整理成一份给用户最终拍板的【决策审阅包】。你可以给出倾向建议，但不能替用户决定。

<原始议题>
{{topic}}
</原始议题>

<用户新增约束>
{{constraints}}
</用户新增约束>

<保留的种子>
{{seeds}}
</保留的种子>

<变异结果>
{{mutations}}
</变异结果>

输出严格 JSON（不要代码围栏、不要解释、不要调用工具）：
{
  "tradeoffs": [
    {"title":"取舍标题","sideA":"选择 A 意味着……","sideB":"选择 B 意味着……","implication":"为什么不可兼得 / 在什么条件下必须选边"}
  ],
  "options": [
    {"name":"幸存方案名","summary":"一两句话","strengths":["核心优势"],"assumptions":["最大未验证假设"],"mvp":"最小验证动作"}
  ],
  "hostView": {"preferred":"如果必须选，主持人更倾向……","reason":"理由","counterexample":"在什么情况下这个倾向会错 / 反例"},
  "decisions": ["待用户拍板的具体选择项"]
}

要求：
- tradeoffs 2–3 条，必须是真实不可兼得的取舍，不要写“既要又要”。
- options 2–3 个，每个都必须有 core strength、biggest unverified assumption、minimal validation MVP。
- hostView 仅供参考，必须同时给出反例。
- 不要编造变异结果中没有依据的优势；不要调用工具。`;

export const BUILTIN_PRESETS = [
  {
    id: 'scheme-b',
    builtin: true,
    name: '深度碰撞',
    description: '双盲提炼 → 隔离盲写 → 人工剪枝 → 三态变异（交叉变异 / 并列 / 跳过）→ 独立裁决。',
    mode: 'full',
    diversityMode: 'multi_model',
    dualBlindHost: true,
    hostModelB: 'glm-5.4',
    arbiterModel: 'hy4std',
    mutationMode: 'mutate',
    models: [...DEFAULT_MODEL_IDS],
    hostModel: 'deepseek-v4.1-flash',
    timeoutSec: 300,
    round1: {
      label: '全员盲写发散（纯裸考）',
      order: 'parallel',
      groups: [],
      relayOrder: [],
      visibility: 'isolated',
      pauseAfter: true,
      useRoles: false,
      promptTemplate: ROUND1_PROMPT,
    },
    round2: {
      label: '交叉变异',
      order: 'parallel',
      groups: [],
      relayOrder: [],
      visibility: 'selected',
      pauseAfter: false,
      enabled: true,
      assignmentCount: 4,
      pool: [...DEFAULT_MODEL_IDS],
      useRoles: true,
      promptTemplate: ROUND2_PROMPT,
    },
    prompts: {
      neutralize: NEUTRALIZE_PROMPT,
      summary: SUMMARY_PROMPT,
      assign: ASSIGN_PROMPT,
      review: REVIEW_PROMPT,
    },
  },
  {
    id: 'lite',
    builtin: true,
    hidden: true,
    name: '快速碰撞',
    description: '4 节点隔离盲写 + 汇总；审阅点可按三态开关选择变异、并列呈现或直接结束。',
    mode: 'lite',
    diversityMode: 'multi_model',
    dualBlindHost: true,
    hostModelB: 'glm-5.4',
    arbiterModel: 'hy4std',
    mutationMode: 'mutate',
    models: ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'],
    hostModel: 'deepseek-v4.1-flash',
    timeoutSec: 300,
    round1: {
      label: '核心节点盲写碰撞',
      order: 'parallel',
      groups: [],
      relayOrder: [],
      visibility: 'isolated',
      pauseAfter: true,
      useRoles: false,
      promptTemplate: ROUND1_PROMPT,
    },
    round2: {
      label: '按需进入 · 交叉变异',
      order: 'parallel',
      groups: [],
      relayOrder: [],
      visibility: 'selected',
      pauseAfter: false,
      enabled: true,
      assignmentCount: 4,
      pool: [...DEFAULT_MODEL_IDS],
      useRoles: true,
      promptTemplate: ROUND2_PROMPT,
    },
    prompts: {
      neutralize: NEUTRALIZE_PROMPT,
      summary: SUMMARY_PROMPT,
      assign: ASSIGN_PROMPT,
      review: REVIEW_PROMPT,
    },
  },
  {
    id: 'group-chat',
    builtin: true,
    name: '实时群聊',
    description: '成员匿名串行发言，自主挑选最想反驳/补充的观点引用回复；你可随时介入定性牵引。',
    mode: 'chat',
    diversityMode: 'multi_model',
    dualBlindHost: false,
    hostModelB: 'glm-5.4',
    arbiterModel: 'deepseek-v4.1-flash',
    mutationMode: 'skip',
    chatRounds: 2,
    models: ['deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4', 'hy4std'],
    hostModel: 'deepseek-v4.1-flash',
    timeoutSec: 180,
    round1: {
      label: '多轮群聊',
      order: 'relay',
      groups: [],
      relayOrder: [],
      visibility: 'all',
      pauseAfter: true,
      useRoles: true,
      promptTemplate: ROUND1_PROMPT,
    },
    round2: {
      label: '群聊纪要',
      order: 'parallel',
      groups: [],
      relayOrder: [],
      visibility: 'all',
      pauseAfter: false,
      enabled: false,
      assignmentCount: 4,
      pool: [...DEFAULT_MODEL_IDS],
      useRoles: true,
      promptTemplate: ROUND2_PROMPT,
    },
    prompts: {
      neutralize: NEUTRALIZE_PROMPT,
      summary: SUMMARY_PROMPT,
      assign: ASSIGN_PROMPT,
      review: REVIEW_PROMPT,
      chatFirst: CHAT_FIRST_PROMPT,
      chatReply: CHAT_REPLY_PROMPT,
      chatSummary: CHAT_SUMMARY_PROMPT,
    },
  },
];

export const PROMPT_DEFAULTS = {
  neutralize: NEUTRALIZE_PROMPT,
  summary: SUMMARY_PROMPT,
  assign: ASSIGN_PROMPT,
  review: REVIEW_PROMPT,
  round1: ROUND1_PROMPT,
  round2: ROUND2_PROMPT,
  chatFirst: CHAT_FIRST_PROMPT,
  chatReply: CHAT_REPLY_PROMPT,
  chatSummary: CHAT_SUMMARY_PROMPT,
};

export function builtinPreset(id) {
  const p = BUILTIN_PRESETS.find((x) => x.id === id);
  return p ? structuredClone(p) : null;
}

export function builtinPresets() {
  return structuredClone(BUILTIN_PRESETS);
}

/** 模板里可用的占位符（供界面提示与校验使用）。 */
export const TEMPLATE_VARS = [
  'idea', 'topic', 'constraints', 'seeds', 'role', 'task', 'prior', 'personaBlock', 'history',
  'modelMap', 'rawOutputs', 'seedsJson', 'mutations', 'modelCount', 'assignmentCount',
];
