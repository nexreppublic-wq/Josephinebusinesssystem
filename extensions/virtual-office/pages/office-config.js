// 3D 虚拟办公室设定 / Virtual office settings
//
// 想换公司名称、颜色、房间、座位、员工名字、角色或外观，只改这个文件就好（可以请自己的 Codex / Claude Code 改）。
// To change the name, colors, rooms, seats, employee names, roles or looks, edit only this file.
//
// 员工会自动出现 Employees appear automatically：
// - 系统原有的 4 位 AI 员工，以及「扩展区」里每个扩展的 employees/*.json，都会自己出现在办公室。
//   The 4 built-in AI employees and every extension's employees/*.json show up by themselves.
// - 下面的 people 只是「怎么显示」：名字、角色、外观、坐哪个房间／哪个座位。没写到的员工用预设外观和系统里的名字。
//   `people` below only changes how someone looks and where they sit. Anyone not listed gets a default look.
// - people 里没有 agentId 的人（例如「你」）是额外加进来的，状态照 status 显示。
//
// 规则 Rules：
// - 只填文字、数字和颜色（#RRGGBB）。不要放网址、程序码、HTML 或 <script>。
// - 文字长度：名字 40、角色 60、负责事项每条 80、工具／下一步 120 个字以内。
// - 最多 8 个房间、40 个 people；每人最多 6 条负责事项。
// - 地板是 14 × 10 格。房间 area：x 0–13、y 0–9，宽 w、高 h 至少 2。座位 seat 是地板格子 {x, y}，要在该房间里面。
// - status："live"（已上岗）、"standby"（待命）、"planned"（规划中）。
// - 填错的项目会改用默认值，页面上方会显示提醒，不会让系统停摆。
// - 改完后在仓库根目录跑：node --test extensions/virtual-office/tests/office-config.test.mjs

export default {
  version: 1,
  language: "zh", // 默认语言 "zh" 或 "en"（页面上也可以切换）

  brand: {
    name: { zh: "我的 AI 总部", en: "My AI HQ" },
    tagline: { zh: "一支不下班的 AI 团队", en: "An AI team that never clocks off" },
    kicker: { zh: "虚拟总部", en: "Virtual Headquarters" },
    motto: { zh: "一个大脑 · 一支 AI 团队 · 由你掌控", en: "One brain · One AI team · You stay in control" },
  },

  // 颜色 Colors（深胡桃木＋琥珀灯光）
  theme: {
    void: "#120D09", stage: "#1A120C", ink: "#F7EFE4", muted: "#C2B3A0",
    amber: "#F5B547", gold: "#FFD447", holo: "#8FCFE6", violet: "#A98BFF",
    live: "#4ADE9A", standby: "#FFB86B", planned: "#A39886",
    floor: "#BFAE97", wall: "#968A7C", wood: "#B98556", walnut: "#5E3B26",
  },

  // 房间 Rooms。kind 决定摆设："sales" 销售柜台、"command" 指挥大屏、"brain" 发光大脑、"marketing" 白板、
  // "studio" 摄影棚、"ads" 数据墙、"meeting" 会议桌、"lounge" 休息区。
  // welcome: true 的房间是「新员工」默认坐的地方（扩展新增的员工会先坐这里）。
  rooms: [
    { id: "command", kind: "command", name: { zh: "指挥中心", en: "Command" }, sign: "COMMAND", color: "#3A2A1E", area: { x: 0, y: 0, w: 5, h: 4 } },
    { id: "brain", kind: "brain", name: { zh: "公司大脑", en: "Company Brain" }, sign: "BRAIN", color: "#2A2440", area: { x: 5, y: 0, w: 4, h: 4 } },
    { id: "ads", kind: "ads", name: { zh: "广告部", en: "Ads" }, sign: "ADS ROOM", color: "#33291C", area: { x: 9, y: 0, w: 5, h: 4 } },
    { id: "marketing", kind: "marketing", name: { zh: "营销部", en: "Marketing" }, sign: "MARKETING", color: "#3B2B20", area: { x: 0, y: 4, w: 5, h: 3 } },
    { id: "studio", kind: "studio", name: { zh: "品牌工作室", en: "Brand Studio" }, sign: "STUDIO", color: "#2E2230", area: { x: 0, y: 7, w: 5, h: 3 } },
    { id: "sales", kind: "sales", name: { zh: "销售部", en: "Sales" }, sign: "SALES", color: "#2C3324", area: { x: 5, y: 4, w: 5, h: 6 } },
    { id: "extensions", kind: "lounge", welcome: true, name: { zh: "扩展区", en: "Extensions" }, sign: "NEW TEAM", color: "#3A3022", area: { x: 10, y: 4, w: 4, h: 6 } },
  ],

  // 显示设定 How people look and where they sit.
  // character.accessory："headset" 耳机、"tablet" 平板、"camera" 相机、"chart" 图表、"pen" 笔、"glasses" 眼镜、"none"
  people: [
    { id: "owner", human: true, room: "command", status: "live", name: { zh: "你", en: "You" }, role: { zh: "老板 · 最后决定", en: "Owner · Final say" },
      tasks: { zh: ["审批外发、付费与广告写入", "随时接管或交还 AI 对话", "看每日 AI 花费上限"], en: ["Approve sends, spend and ad writes", "Take over or hand back any AI chat", "Watch the daily AI spend cap"] },
      tool: { zh: "Dashboard 总控台", en: "Dashboard" }, next: { zh: "看今天待审批的事项", en: "Review today's approvals" },
      character: { body: "#F26A3D", skin: "#F1C6A5", hair: "#2B211B", accessory: "glasses" } },
    { id: "sage", agentId: "company-brain", room: "brain", name: { zh: "Sage", en: "Sage" }, role: { zh: "Company Brain 管理员", en: "Company Brain keeper" },
      tasks: { zh: ["产品与课程资料", "常见问题与标准答案", "品牌语气与禁区"], en: ["Products and offers", "FAQs and approved answers", "Brand voice and no-go topics"] },
      tool: { zh: "Company Brain", en: "Company Brain" }, next: { zh: "补齐缺少的资料", en: "Fill in missing facts" },
      character: { body: "#7A5CF0", skin: "#F1C6A5", hair: "#3B2A20", accessory: "glasses" } },
    { id: "mika", agentId: "marketing-manager", room: "marketing", name: { zh: "Mika", en: "Mika" }, role: { zh: "AI 营销经理", en: "AI Marketing Manager" },
      tasks: { zh: ["营销计划与选题", "文案与贴文草稿", "对齐品牌语气"], en: ["Marketing plan and topics", "Copy and post drafts", "Keep the brand voice"] },
      tool: { zh: "Company Brain + 营销计划", en: "Company Brain + plan" }, next: { zh: "写本周营销任务", en: "Set this week's tasks" },
      character: { body: "#FF7A45", skin: "#F6C9A8", hair: "#3B2A20", accessory: "pen" } },
    { id: "aria", agentId: "brand-ambassador", room: "studio", name: { zh: "Aria", en: "Aria" }, role: { zh: "AI 品牌大使", en: "AI Brand Ambassador" },
      tasks: { zh: ["品牌故事与口播脚本", "个人 IP 形象"], en: ["Brand story and scripts", "Personal brand image"] },
      tool: { zh: "Company Brain", en: "Company Brain" }, next: { zh: "定下一支视频主题", en: "Pick the next video topic" },
      character: { body: "#B36BE0", skin: "#EBC3A0", hair: "#6B3E26", accessory: "camera" } },
    { id: "max", agentId: "ads-specialist", room: "ads", name: { zh: "Max", en: "Max" }, role: { zh: "AI 广告投手", en: "AI Ads Specialist" },
      tasks: { zh: ["读取广告数据", "分析与优化建议", "建广告一律先经你批准"], en: ["Read ad performance", "Suggest improvements", "Every new ad waits for your approval"] },
      tool: { zh: "Meta Ads", en: "Meta Ads" }, next: { zh: "看本周广告成效", en: "Review this week's ads" },
      character: { body: "#2FB5C9", skin: "#D9A883", hair: "#1E1E28", accessory: "chart" } },
    { id: "luna", agentId: "sales-consultant", room: "sales", name: { zh: "Luna", en: "Luna" }, role: { zh: "AI 销售顾问", en: "AI Sales Consultant" },
      tasks: { zh: ["回复客户咨询", "资料不够就转给你", "你随时可以接管"], en: ["Answer customer questions", "Hand over when facts are missing", "You can take over anytime"] },
      tool: { zh: "WhatsApp + Company Brain", en: "WhatsApp + Company Brain" }, next: { zh: "先用一个测试号码验收", en: "Test with one number first" },
      character: { body: "#3CB371", skin: "#F1C6A5", hair: "#4A2F1E", accessory: "headset" } },
    { id: "bea", agentId: "booking-assistant", room: "sales", name: { zh: "Bea", en: "Bea" }, role: { zh: "AI 预约助理", en: "AI Booking Assistant" },
      tasks: { zh: ["回答预约问题", "建议时间，不替你确认"], en: ["Answer booking questions", "Suggest times; never confirms for you"] },
      tool: { zh: "预约", en: "Bookings" }, next: { zh: "看今天的预约", en: "Check today's bookings" },
      character: { body: "#FFC83D", skin: "#E8B996", hair: "#2B2B2B", accessory: "tablet" } },
    { id: "atlas", room: "command", status: "planned", name: { zh: "Atlas", en: "Atlas" }, role: { zh: "AI 总裁助理（规划中）", en: "AI Chief of Staff (planned)" },
      tasks: { zh: ["每周老板报告", "汇总各部门进度"], en: ["Weekly owner report", "Roll up team progress"] },
      character: { body: "#6C7A89", skin: "#E8B996", hair: "#1E1E28", accessory: "tablet" } },
  ],
};
