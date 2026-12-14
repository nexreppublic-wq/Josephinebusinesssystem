// 范本 AI 员工设定 / Sample employee settings
//
// 想做自己的员工：复制整个 sample-employee 文件夹、改名，再改这个文件（可以请自己的 Codex / Claude Code 照 README 做）。
// To make your own employee: copy the whole sample-employee folder, rename it, then edit this file (see README.md).
//
// 这个范本「不调用 AI」：它按下面的常见问答回答，并用系统里的预约资料出报告（只读）。
// This sample does NOT call any AI: it answers from the FAQ below and builds a report from booking data (read-only).
//
// 规则 Rules：只填文字和数字；不要放网址、程序码、HTML、<script>、密码或 API Key。
// 名字 40 字、角色 60 字、每条回答 800 字以内；最多 50 条问答，每条最多 10 个关键字。
// 改完后在仓库根目录跑：node --test extensions/sample-employee/tests/sample-employee.test.mjs

export default {
  version: 1,
  // 员工代号：要和 employees/ 里那个 json 的 id 一样（复制成新员工时一起改）。
  employeeId: "sample-helper",
  language: "zh",

  name: { zh: "小帮手", en: "Helper" },
  role: { zh: "范本 AI 员工 · 回答常见问题、出预约报告", en: "Sample AI employee · FAQ answers and booking reports" },
  duties: {
    zh: ["回答设定好的常见问题", "整理接下来 7 天的预约报告", "不会发消息、不会建广告、不会改任何资料"],
    en: ["Answer the FAQs set up here", "Summarise bookings for the next 7 days", "Never sends messages, creates ads or changes data"],
  },

  // 说话方式 Voice
  voice: {
    greeting: { zh: "你好！我是小帮手。可以问我常见问题，或按「出预约报告」。", en: "Hi! I'm Helper. Ask me a common question, or tap \"Booking report\"." },
    signOff: { zh: "还需要别的吗？", en: "Anything else?" },
    fallback: { zh: "这个问题我的设定里还没有答案。请老板在 api/settings.js 的常见问答里加上，或直接问真人。", en: "I don't have an answer for that yet. Add it to the FAQ in api/settings.js, or ask a person." },
  },

  // 建议问题（聊天页上的快捷按钮）
  suggestions: {
    zh: ["你会做什么？", "营业时间", "怎么预约？"],
    en: ["What can you do?", "Opening hours", "How do I book?"],
  },

  // 常见问答：问题里出现任何一个关键字，就用这条回答（关键字越多吻合越优先）。
  faq: [
    { keywords: ["你会做什么", "你能做什么", "功能", "what can you do", "help"],
      answer: { zh: "我会回答这里设定好的常见问题，也会整理接下来 7 天的预约报告。我不会发消息、不会建广告，也不会改任何资料。", en: "I answer the FAQs set up here and summarise bookings for the next 7 days. I never send messages, create ads or change data." } },
    { keywords: ["营业时间", "几点", "开门", "opening", "hours"],
      answer: { zh: "【请填写你的营业时间】例如：星期一至五 10:00–19:00。", en: "[Fill in your opening hours] e.g. Mon–Fri 10:00–19:00." } },
    { keywords: ["预约", "订位", "怎么约", "book", "booking", "appointment"],
      answer: { zh: "可以在系统的「预约」页面新增预约；我只能看、不能替你确认或修改。", en: "Add bookings on the Bookings page. I can only read them; I never confirm or change one." } },
  ],

  // 报告 Report（只读：预约资料）
  report: {
    days: 7,
    title: { zh: "接下来 7 天的预约", en: "Bookings in the next 7 days" },
    empty: { zh: "接下来 7 天没有预约。", en: "No bookings in the next 7 days." },
  },
};
