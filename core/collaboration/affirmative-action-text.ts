// Negation steps, applied in order. "clause" removes a whole explicitly negative
// instruction clause (capture group 1 is the delimiter before it); "sentence"
// is a clause that starts a sentence and is cut by sentenceNegationScope;
// "phrase" removes a negated verb inside a clause.
const NEGATION_STEPS: readonly (readonly [RegExp, "clause" | "sentence" | "phrase"])[] = [
  // Remove a whole explicitly negative instruction clause first. This keeps
  // nouns such as "广告", "Meta", or "WhatsApp" inside that clause from
  // becoming a positive routing signal after the action verb was removed.
  [/(^|[；;。.!！?？])\s*(?:(?<!要)不要|不得|禁止|无需|无须|(?<!可)不可|(?<!能)不能|(?<!应)不应|不允许|(?<!会)不会)[^；;。.!！?？]*/giu, "sentence"],
  [/(^|[;.!?])\s*(?:do\s+not|don't|must\s+not|never|without|under\s+no\s+circumstances|in\s+no\s+circumstances|at\s+no\s+time|on\s+no\s+account|in\s+no\s+case)\b[^;.!?]*/giu, "sentence"],
  // A negative instruction after a comma, enumeration comma or colon is also
  // a whole clause ("…，不要创建或执行任何任务", "…，但请不要…执行任何任务").
  // Only that clause is removed, so an affirmative request in the next clause
  // keeps its meaning.
  // A clause that starts with a bare "别" ("别发给客户，先帮我…") is removed the same way;
  // "分别 / 区别 / 特别 / 级别 …" are ordinary words, not negations.
  [/(^|[，,、：:；;。.!！?？])\s*(?:(?:但是|但|不过|可是|请|也|并|先|暂时|暂且|千万|绝对|一律|都|还)\s*)*(?:(?<!要)不要|不得|禁止|无需|无须|(?<!可)不可|(?<!能)不能|(?<!应)不应|不允许|请勿|勿|(?<!用)不用|(?<!需)不需要|不必|暂不|先别|千万别|也别|(?<![分区特级类告差识辨鉴性个])别)[^；;。.!！?？，,、：:]*/giu, "clause"],
  [/(^|[,;:.!?])\s*(?:(?:please|also|and|but|just)\s+)*(?:do\s+not|don't|dont|must\s+not|never|without|no\s+need\s+to|under\s+no\s+circumstances|in\s+no\s+circumstances|at\s+no\s+time|on\s+no\s+account|in\s+no\s+case)\b[^,;:.!?]*/giu, "clause"],
  [/(?:(?<!要)不要|不得|禁止|无需|无须|(?<!可)不可|(?<!能)不能|(?<!应)不应|不允许|(?<!会)不会|并非|不是|请勿|(?<!用)不用|(?<!需)不需要|不必|(?<![分区特级类告差识辨鉴性个])别)\s*(?:立即|现在|直接|马上|再)?\s*(?:发布|发送|投放|执行|启动|激活|退款|调整|修改|增加|减少|创建|建立|新建|新增|生成|开始|开启|安排|制作|准备|运行|提交|推进|建(?!议))(?:\s*(?:、|，|,|和|或者|或|及|与|也|并)\s*(?:不(?:要|得|可|能|应|允许|用|需要|必)?\s*)?(?:立即|现在|直接|马上|再)?\s*(?:发布|发送|投放|执行|启动|激活|退款|调整|修改|增加|减少|创建|建立|新建|新增|生成|开始|开启|安排|制作|准备|运行|提交|推进|建(?!议)))*/gi, "phrase"],
  [/\b(?:do\s+not|don't|dont|must\s+not|never|without|no\s+need\s+to|under\s+no\s+circumstances|in\s+no\s+circumstances|at\s+no\s+time|on\s+no\s+account|in\s+no\s+case)(?:\s+(?:should|must|may|will|shall|can|could|would)(?:\s+(?:you|we|they|i|anyone|the\s+team))?)?(?:\s+ever)?\s+(?:immediately\s+|now\s+|directly\s+)?(?:publish|send|launch|execute|activate|issue|change|increase|decrease|set|create|start|run|make|prepare|build|schedule|open|submit)\b(?:\s*(?:,|and|or)\s*(?:publish|send|launch|execute|activate|issue|change|increase|decrease|set|create|start|run|make|prepare|build|schedule|open|submit)\b)*/gi, "phrase"],
];
const CLAUSE_END = /[，,、：:；;。.!！?？\n]/u;

// A negation that starts a sentence ends at a clause boundary (，,、：:) when
// all three hold (v2.3.3 A1, Console 2 NO-GO 11/07):
//   1. the negated part already names an action ("不要发给客户", "Do not send it");
//   2. that clause is not a time / condition lead-in ("不要在提交审批之前，…",
//      "Do not, under any circumstances, …"), which still governs the next clause;
//   3. the next clause opens as a new request ("先帮我…", "请…", "但…",
//      "please …", "but …", "you / we …").
// Otherwise the negation keeps the whole sentence as before, so
// "不要发布、投放广告" or "Do not publish, launch or run anything" stay negated.
const NEGATION_SCOPE_BOUNDARY = /[，,、：:]/gu;
const NEGATION_SCOPE_ACTION = /发|送|投放|执行|启动|激活|退款|调整|修改|改|增加|减少|创建|建立|新建|新增|生成|开始|开启|安排|制作|准备|运行|提交|推进|建(?!议)|告诉|通知|联系|回复|打电话|写|做|删|上传|付款|支付|花|用|公开|分享|转发|上线|推广|报价|承诺|答应|透露|泄露|等|\b(?:publish|send|launch|execute|activate|issue|change|increase|decrease|set|create|start|run|make|prepare|build|schedule|open|submit|tell|e-?mail|contact|reply|post|share|pay|spend|delete|remove|use|write|call|wait|edit|update|upload|forward|reveal|promise|quote|show|give|mention|commit|book|buy|go)\b/iu;
const NEGATION_SCOPE_CONTINUES = /(?:之前|以前|之后|以后|前|后|时|时候|情况下|之下|为止|以内|之内|期间|的话)\s*$|^\s*(?:ever|before|until|unless|after|under|in|at|on|for|without|even|while|when|if|whatever|no\s+matter)\b/iu;
const NEGATION_SCOPE_NEXT_REQUEST = /^\s*(?:(?:但是|但|不过|可是|而是|然后|接着|那就|那么|另外|同时|就|只)\s*)*(?:先|请(?!问|教)|帮我|帮忙|麻烦|给我|替我|你|您|我们|咱们|我)|^\s*(?:但是|但|不过|可是|而是)|^\s*(?:(?:but|and|then|instead|just|only|also|rather|first)\s+)*(?:please|kindly|can\s+you|could\s+you|would\s+you|go\s+ahead|let'?s|let\s+us|you|we|i)\b|^\s*(?:but|instead|rather)\b/iu;

/** The part of a sentence-start negation that the negation governs (see above). */
function sentenceNegationScope(body: string): string {
  let segmentStart = 0;
  for (const boundary of body.matchAll(NEGATION_SCOPE_BOUNDARY)) {
    const end = boundary.index ?? 0;
    const scope = body.slice(0, end), segment = body.slice(segmentStart, end);
    if (NEGATION_SCOPE_ACTION.test(scope) && !NEGATION_SCOPE_CONTINUES.test(segment)
      && NEGATION_SCOPE_NEXT_REQUEST.test(body.slice(end + 1))) return scope;
    segmentStart = end + 1;
  }
  return body;
}

/** Applies the negation steps once and also returns every negated span: a whole
 * removed clause, or a removed phrase plus the rest of its clause (so the object
 * of "不要创建 … 任务" stays with its verb). */
function scanNegations(message: string): { text: string; negatedSpans: string[] } {
  const negatedSpans: string[] = [];
  let text = message;
  for (const [pattern, kind] of NEGATION_STEPS) {
    text = text.replace(pattern, (...args: unknown[]) => {
      const match = args[0] as string;
      if (kind === "sentence") {
        const lead = args[1] as string, body = match.slice(lead.length);
        const scope = sentenceNegationScope(body);
        negatedSpans.push(scope);
        return `${lead} [NEGATED_ACTION_CLAUSE] ${body.slice(scope.length)}`;
      }
      if (kind === "clause") {
        const lead = args[1] as string;
        negatedSpans.push(match.slice(lead.length));
        return `${lead} [NEGATED_ACTION_CLAUSE] `;
      }
      const offset = args[args.length - 2] as number, whole = args[args.length - 1] as string;
      const rest = whole.slice(offset + match.length), end = rest.search(CLAUSE_END);
      negatedSpans.push(match + (end < 0 ? rest : rest.slice(0, end)));
      return " [NEGATED_ACTION] ";
    });
  }
  return { text, negatedSpans };
}

/** Removes explicitly negated action phrases before deterministic routing.
 * This never creates authorization; it only prevents a denial such as
 * "do not publish" / "不要发布" from being read as an affirmative command. */
export function affirmativeActionText(message: string): string {
  return scanNegations(message).text;
}

// A negated span is a negated work instruction when it names a create / submit
// verb and a work object, e.g. "不要创建或执行任何任务", "不要建任何任务",
// "绝对不要…提交审批", "never … create or start a task".
// Negating only execution ("但不要执行", "do not execute any task", "不要开始执行
// 任何任务") is not a stop for the whole message (v2.3.3 A1, Owner 11/07): only
// that clause is removed, and a Task created by the rest of the message still
// waits for Human Approval before anything is executed.
const NEGATED_WORK_VERB = /创建|建立|新建|新增|生成|建(?!议)|安排|提交|\b(?:create|make|open|prepare|build|schedule|submit|set\s+up)\b/i;
const NEGATED_WORK_OBJECT = /任务|营销活动|活动|工作流|流程|审批|草案|草稿|简报|\b(?:tasks?|campaigns?|workflows?|approvals?|drafts?|briefs?)\b/i;
// Negations inside a clause that affirmativeActionText leaves in place
// ("我们无需在今天之内创建任务"). Kept as extra coverage only; the whole-clause
// spans above are the main detection. The window stays inside one clause, so a
// negation in one clause never reaches the verb of the next one.
const NEGATED_WORK_NEARBY_PATTERNS: readonly RegExp[] = [
  /(?:(?<!要)不要|不得|禁止|无需|无须|(?<!可)不可|(?<!能)不能|(?<!应)不应|不允许|请勿|勿|(?<![分区特级类告差识辨鉴性个])别|(?<!用)不用|(?<!需)不需要|不必|暂不)[^；;。.!！?？\n，,、：:]{0,6}?(?:创建|建立|新建|新增|生成|建(?!议)|安排|提交)[^；;。.!！?？\n，,、：:]{0,12}?(?:任务|营销活动|活动|工作流|流程|审批|草案|草稿|简报|campaign|task|brief)/iu,
  /\b(?:do\s+not|don't|dont|never|no\s+need\s+to|without|under\s+no\s+circumstances|in\s+no\s+circumstances|at\s+no\s+time|on\s+no\s+account|in\s+no\s+case)\s+(?:\w+\s+){0,3}?(?:create|make|open|prepare|build|schedule|submit)\b[^.;!?\n]{0,30}?\b(?:tasks?|campaigns?|workflows?|approvals?|drafts?|briefs?)\b/i,
];

/** True when the Human negates creating work (or submitting it for approval)
 * anywhere in the message, however long the negated clause is. That negation
 * always wins: nothing else in the same message can lift it. */
export function negatedWorkInstruction(message: string): boolean {
  const text = message.normalize("NFKC");
  if (scanNegations(text).negatedSpans.some((span) => NEGATED_WORK_VERB.test(span) && NEGATED_WORK_OBJECT.test(span))) return true;
  return NEGATED_WORK_NEARBY_PATTERNS.some((pattern) => pattern.test(text));
}

// Broad labels: the Human calls the message a test, discussion only, or "just
// asking". They keep a message read-only only when the same message does not
// also contain an explicit affirmative work request.
const DISCUSSION_LABEL_PATTERNS: readonly RegExp[] = [
  /(?:测试问题|只是(?:一个)?测试|仅(?:供|作|用于)?测试|这是(?:一个)?测试(?:问题|而已|一下)?|(?:只|仅)(?:是)?(?:讨论|聊聊|问问|想问)|先(?:讨论|聊聊)(?:一下)?(?:就好|就行|而已))/u,
  /\bthis\s+is\s+(?:only|just)\s+a\s+test\b|\b(?:just|only)\s+(?:a\s+)?(?:test(?:ing)?|discuss(?:ion|ing)?|brainstorm(?:ing)?|asking)\b/i,
];

const ZH_WORK_VERB = "(?:创建|建立|新建|新增|生成|制作|准备|整理|执行|启动|开启|安排|推进|提交|开始|发布|投放|上线|建(?!议))";
const ZH_WORK_OBJECT = "[^；;。.!！?？\\n，,]{0,16}?(?:任务|营销活动|活动|营销方案|方案|计划|工作流|流程|审批|草案|草稿|简报|广告|campaign|brief|task)";
const EN_WORK_VERB = "(?:create|start|run|execute|launch|make|prepare|build|schedule|generate|draft|submit|publish|activate|set\\s+up)";
const EN_WORK_OBJECT = "[^.;!?\\n]{0,40}?\\b(?:tasks?|campaigns?|workflows?|approvals?|drafts?|briefs?|plans?|proposals?|ads?)\\b";

// A polite or direct request marker followed by a work verb and a work object:
// "请帮我创建一个正式营销方案", "please create a formal campaign brief".
// "请问" / "请教" are questions, not requests.
const MARKED_WORK_REQUEST_PATTERNS: readonly RegExp[] = [
  new RegExp(`(?:请(?!问|教)|麻烦(?:你|您)?|帮(?:我|忙)|替我|给我|需要你|你来)\\s*(?:你|您)?\\s*(?:帮(?:我|忙)\\s*)?(?:(?:直接|现在|马上|立即|立刻|正式|再|先|来|去|就|一下)\\s*)*${ZH_WORK_VERB}${ZH_WORK_OBJECT}`, "iu"),
  new RegExp(`\\b(?:please|kindly|can\\s+you|could\\s+you|would\\s+you|go\\s+ahead\\s+and|i\\s+need\\s+you\\s+to|i\\s+want\\s+you\\s+to)\\s+(?:(?:now|just|then|also|directly|immediately)\\s+)*${EN_WORK_VERB}\\b${EN_WORK_OBJECT}`, "i"),
];

// Polite yes/no requests: "能不能创建一个营销活动？", "可不可以…", "能否…", "可否…",
// "可以…吗", "能…吗" ("不能" / "不可以" / "可能" / "功能" / "智能" are not markers).
const POLITE_WORK_REQUEST_PATTERN = new RegExp(`(?:能不能|可不可以|能否|可否|(?<![不可])可以|(?<![不可功智技])能(?![否不]))\\s*(?:请你|你|您)?\\s*(?:帮(?:我|忙)\\s*)?(?:(?:直接|现在|马上|立即|立刻|正式|再|先|来|就|一下)\\s*)*${ZH_WORK_VERB}${ZH_WORK_OBJECT}`, "giu");
// When the subject right before the marker is the system itself ("这个系统可以创建
// 营销活动吗？", "AI能创建营销活动吗？") it is a capability question, not a request.
// A request addressed to it ("系统能不能帮我创建…", "请你创建…") is still matched by
// MARKED_WORK_REQUEST_PATTERNS.
const CAPABILITY_SUBJECT_BEFORE_MARKER = /(?:系统|平台|软件|工具|程序|机器人|人工智能|AI)\s*(?:本身|目前|现在|也|是否|到底|究竟|还)?\s*$/iu;

function politeWorkRequest(clause: string): boolean {
  for (const match of clause.matchAll(POLITE_WORK_REQUEST_PATTERN)) {
    if (!CAPABILITY_SUBJECT_BEFORE_MARKER.test(clause.slice(0, match.index))) return true;
  }
  return false;
}

// A bare imperative at the start of a clause ("…，然后创建一个正式营销方案",
// "just asking: create a formal campaign brief"). It only counts when the clause
// is not a question, so "创建营销活动需要多久？" stays a question.
const BARE_WORK_IMPERATIVE_PATTERNS: readonly RegExp[] = [
  new RegExp(`^\\s*(?:然后|接着|那就|那么|就)?\\s*(?:(?:直接|现在|马上|立即|立刻|正式)\\s*)*${ZH_WORK_VERB}${ZH_WORK_OBJECT}`, "iu"),
  new RegExp(`^\\s*(?:(?:then|and|now|so)\\s+)*${EN_WORK_VERB}\\b${EN_WORK_OBJECT}`, "i"),
];
const QUESTION_CLAUSE_PATTERN = /[?？]\s*$|吗|呢|多久|多少|怎么|怎样|如何|什么|为什么|能否|是否|可不可以|能不能|\b(?:how|what|why|when|whether|which)\b/i;

/** True when the message contains an explicit affirmative request to create or
 * execute work. Negated clauses are removed first, so "不要创建任务" never counts. */
function explicitAffirmativeWorkRequest(text: string): boolean {
  const actionText = affirmativeActionText(text);
  if (MARKED_WORK_REQUEST_PATTERNS.some((pattern) => pattern.test(actionText))) return true;
  const clauses = actionText.match(/[^，,、：:；;。.!！?？\n—–]+[，,、：:；;。.!！?？\n—–]*/gu) ?? [];
  if (clauses.some(politeWorkRequest)) return true;
  return clauses.some((clause) => !QUESTION_CLAUSE_PATTERN.test(clause)
    && BARE_WORK_IMPERATIVE_PATTERNS.some((pattern) => pattern.test(clause)));
}

/** True when the Human explicitly asks for no Task / Campaign / workflow work.
 * A negated work instruction always counts. A broad "test / discussion only /
 * just asking" label counts only when the same message has no explicit
 * affirmative work request. It can only keep a message in read-only
 * discussion; it never authorizes. */
export function explicitNoActionRequest(message: string): boolean {
  const text = message.normalize("NFKC");
  if (negatedWorkInstruction(text)) return true;
  return DISCUSSION_LABEL_PATTERNS.some((pattern) => pattern.test(text))
    && !explicitAffirmativeWorkRequest(text);
}

// Work verbs that the deterministic routes treat as a work command.
const ANY_WORK_VERB = /创建|建立|新建|新增|生成|建(?!议)|制作|准备|整理|执行|启动|开启|开始|安排|推进|提交|发布|投放|上线|推广|推出|\b(?:create|start|run|execute|launch|make|prepare|build|schedule|generate|draft|submit|publish|activate|set\s+up)\b/i;
// A sentence asks for information when it ends with a question mark or uses an
// information-question word. "when" / "where" are left out on purpose: they
// also appear in plain instructions ("create a campaign when the budget allows").
const INFORMATION_QUESTION_PATTERN = /[?？]\s*$|怎么|怎样|如何|为什么|什么|多久|多长时间|多少|哪些|哪个|是否|要不要|需不需要|\b(?:how|what|why|which|whether)\b/i;
// Instructions the existing routes already treat as explicit work, in addition
// to explicitAffirmativeWorkRequest: "我要推广…", "明确授权创建…",
// "按照这个方向准备…", "let's create…" (polite yes/no requests are in
// MARKED_WORK_REQUEST_PATTERNS).
const ZH_WORK_COMMAND_VERB = "(?:推广|推出|创建|建立|新建|生成|制作|准备|开始|启动|执行|投放|发布|上线)";
const ADDITIONAL_WORK_INSTRUCTION_PATTERNS: readonly RegExp[] = [
  new RegExp(`我要\\s*${ZH_WORK_COMMAND_VERB}`, "u"),
  new RegExp(`(?:明确授权|确认授权|正式授权|批准)[^；;。.!！?？\\n]{0,32}?${ZH_WORK_COMMAND_VERB}`, "u"),
  new RegExp(`(?:^|[，,、：:；;。.!！?？\\n])\\s*(?:好的?[，,]?\\s*)?(?:那就|就)?\\s*(?:按照?|照)这个方向[^；;。.!！?？\\n]{0,12}?(?:做|准备|生成|制作|创建|建立)`, "u"),
  new RegExp(`\\blet'?s\\s+(?:(?:now|just|then)\\s+)*${EN_WORK_VERB}\\b${EN_WORK_OBJECT}`, "i"),
];

/** True when the message only asks for information about work ("请问创建营销活动
 * 需要什么资料？", "How do I create a campaign brief?"): every sentence that names
 * a work verb is a question, and nothing in the message is an explicit work
 * instruction. Negated clauses are ignored. It can only keep a message out of
 * the Draft / Execution routes; it never authorizes. */
export function workInformationQuestionOnly(message: string): boolean {
  const text = message.normalize("NFKC");
  if (explicitAffirmativeWorkRequest(text)) return false;
  const actionText = affirmativeActionText(text);
  if (ADDITIONAL_WORK_INSTRUCTION_PATTERNS.some((pattern) => pattern.test(actionText))) return false;
  const sentences = (actionText.match(/[^。.!！?？;；\n]+[。.!！?？;；\n]*/gu) ?? [])
    .filter((sentence) => ANY_WORK_VERB.test(sentence));
  return sentences.length > 0 && sentences.every((sentence) => INFORMATION_QUESTION_PATTERN.test(sentence.trim()));
}
