// Owner customer list: add, edit, delete, status, visible columns and CSV import.
// All customer text is escaped here (text and attributes); nothing is sent anywhere but this system.

const text = {
  zh: {
    add: "新增客户", import: "导入 CSV", settings: "显示栏位与状态", search: "搜寻姓名、电话或 Email", allStatuses: "全部状态",
    empty: "还没有客户。可以手动新增，或从 Google Sheet 下载 CSV 后导入。", edit: "修改", remove: "删除", save: "储存", cancel: "取消", back: "回到名单",
    confirmDelete: "确定删除这位客户？删除后无法还原。", saved: "已储存。", deleted: "已删除。", count: n => `共 ${n} 位客户`,
    columns: { name: "姓名", phone: "电话", email: "Email", submittedAt: "日期时间", status: "状态", notes: "备注", origin: "来源", createdAt: "建立时间", updatedAt: "更新时间" },
    origin: { CSV_IMPORT: "CSV 导入", MANUAL: "手动新增" },
    statuses: { NEW: "新报名", CONTACTED: "已联系", BOOKED: "已预约", WON: "已成交", LOST: "不成交" },
    datePlaceholder: "例如 2026-11-05 14:30", customFields: "自订栏位", addCustomField: "新增自订栏位名称", statusNames: "状态名称（留空＝用预设名称）",
    visibleColumns: "列表显示的栏位", step1: "1. 选择 CSV 文件", step2: "2. 对应栏位", step3: "3. 预览", chooseFile: "选择从 Google Sheet 下载的 CSV（UTF-8）",
    header: "CSV 标题", sample: "范例资料", target: "放到", dateOrder: "日期顺序", dmy: "日/月/年", mdy: "月/日/年", ymd: "年-月-日",
    duplicates: "电话或 Email 已存在时", skip: "跳过（不改已有资料）", update: "更新（用 CSV 的资料更新已有客户）", preview: "预览",
    previous: n => `这份文件在 ${n} 已导入过。再导入一次时，已存在的客户会依你的选择跳过或更新。`,
    targets: { name: "姓名", phone: "电话", email: "Email", submittedAt: "日期时间", notes: "备注", custom: "自订栏位", ignore: "略过" },
    summary: { CREATE: "新增", UPDATE: "更新已有客户", SKIP_DUPLICATE: "跳过（已存在）", DUPLICATE_IN_FILE: "文件内重复", CONFLICT: "冲突", INVALID: "资料有误" },
    line: "行号", result: "结果", detail: "原因", acceptSkipped: n => `我知道有 ${n} 列不会导入（资料有误、冲突或文件内重复）`, commit: "确认导入",
    downloadPreview: "下载预览结果 CSV", downloadResult: "下载导入结果 CSV", imported: "导入完成，所有资料在同一笔交易中写入。",
    matched: by => by === "phone" ? "电话相同" : "Email 相同", firstLine: n => `与第 ${n} 行重复`, onlyFirst: n => `只显示前 ${n} 列`,
    fileTooLarge: "文件超过 2 MB。请分成几份再导入。",
    filtered: (n, all) => `找到 ${n} 位（共 ${all} 位客户）`, noMatch: "没有符合的客户。", prev: "上一页", next: "下一页", pageOf: (p, n) => `第 ${p} / ${n} 页`,
  },
  en: {
    add: "Add customer", import: "Import CSV", settings: "Columns and statuses", search: "Search name, phone or email", allStatuses: "All statuses",
    empty: "No customers yet. Add one by hand, or download a CSV from Google Sheets and import it.", edit: "Edit", remove: "Delete", save: "Save", cancel: "Cancel", back: "Back to list",
    confirmDelete: "Delete this customer? This cannot be undone.", saved: "Saved.", deleted: "Deleted.", count: n => `${n} customers`,
    columns: { name: "Name", phone: "Phone", email: "Email", submittedAt: "Date and time", status: "Status", notes: "Notes", origin: "Source", createdAt: "Created", updatedAt: "Updated" },
    origin: { CSV_IMPORT: "CSV import", MANUAL: "Added by hand" },
    statuses: { NEW: "New", CONTACTED: "Contacted", BOOKED: "Booked", WON: "Won", LOST: "Lost" },
    datePlaceholder: "e.g. 2026-11-05 14:30", customFields: "Custom fields", addCustomField: "New custom field name", statusNames: "Status names (empty = default)",
    visibleColumns: "Columns shown in the list", step1: "1. Choose a CSV file", step2: "2. Map columns", step3: "3. Preview", chooseFile: "Choose the CSV downloaded from Google Sheets (UTF-8)",
    header: "CSV header", sample: "Sample", target: "Store as", dateOrder: "Date order", dmy: "Day/Month/Year", mdy: "Month/Day/Year", ymd: "Year-Month-Day",
    duplicates: "When the phone or email already exists", skip: "Skip (keep the existing customer)", update: "Update (overwrite with the CSV values)", preview: "Preview",
    previous: n => `This file was already imported at ${n}. Existing customers will be skipped or updated as you choose.`,
    targets: { name: "Name", phone: "Phone", email: "Email", submittedAt: "Date and time", notes: "Notes", custom: "Custom field", ignore: "Ignore" },
    summary: { CREATE: "New", UPDATE: "Update existing", SKIP_DUPLICATE: "Skip (exists)", DUPLICATE_IN_FILE: "Duplicate in file", CONFLICT: "Conflict", INVALID: "Invalid" },
    line: "Line", result: "Result", detail: "Reason", acceptSkipped: n => `I understand ${n} rows will not be imported (invalid, conflict or duplicate in file)`, commit: "Import",
    downloadPreview: "Download preview CSV", downloadResult: "Download result CSV", imported: "Import finished. All rows were written in one transaction.",
    matched: by => by === "phone" ? "same phone" : "same email", firstLine: n => `duplicate of line ${n}`, onlyFirst: n => `Showing the first ${n} rows`,
    fileTooLarge: "The file is larger than 2 MB. Split it and import the parts.",
    filtered: (n, all) => `${n} found (${all} customers in total)`, noMatch: "No matching customers.", prev: "Previous", next: "Next", pageOf: (p, n) => `Page ${p} of ${n}`,
  },
};

const reasonText = {
  zh: { NAME_MISSING: "缺少姓名", NO_CONTACT: "电话和 Email 都没有", PHONE_INVALID: "电话格式不对", EMAIL_INVALID: "Email 格式不对", TOO_LONG: "内容太长",
    CONTROL_CHARS: "含有不允许的控制字元", SHEET_ERROR_CELL: "格子内容是 Sheet 的错误值（例如 #ERROR!）", TOO_MANY_CELLS: "这一列的格子比标题多",
    DUPLICATE_IN_FILE: "文件内重复", PHONE_AND_EMAIL_BELONG_TO_DIFFERENT_CUSTOMERS: "电话和 Email 分别属于两位不同的客户",
    PHONE_LEADING_ZERO_RESTORED: "已补回电话开头的 0", DATE_NOT_READ: "看不懂日期，已保留原文" },
  en: { NAME_MISSING: "Name missing", NO_CONTACT: "No phone and no email", PHONE_INVALID: "Phone format invalid", EMAIL_INVALID: "Email format invalid", TOO_LONG: "Too long",
    CONTROL_CHARS: "Contains control characters", SHEET_ERROR_CELL: "Cell holds a Sheets error (e.g. #ERROR!)", TOO_MANY_CELLS: "More cells than headers",
    DUPLICATE_IN_FILE: "Duplicate in file", PHONE_AND_EMAIL_BELONG_TO_DIFFERENT_CUSTOMERS: "Phone and email belong to two different customers",
    PHONE_LEADING_ZERO_RESTORED: "Restored the leading 0 of the phone", DATE_NOT_READ: "Date not understood; original text kept" },
};

const errorText = {
  zh: { CUSTOMER_DUPLICATE: "这个电话或 Email 已属于另一位客户，没有储存。", CUSTOMER_REVISION_CONFLICT: "这位客户刚被改过，请重新整理后再改。",
    SETTINGS_REVISION_CONFLICT: "设定刚被改过，请重新整理后再改。", CUSTOMER_NOT_FOUND: "找不到这位客户，可能已被删除。", NAME_MISSING: "请填写姓名。",
    NO_CONTACT: "请至少填写电话或 Email。", PHONE_INVALID: "电话格式不对。马来西亚号码可写 012-3456789 或 +60123456789。", EMAIL_INVALID: "Email 格式不对。",
    IMPORT_PREVIEW_STALE: "资料在预览之后有变化，这次没有写入任何资料。请重新预览。", IMPORT_HAS_SKIPPED_ROWS: "请先勾选确认有资料不会导入。",
    IMPORT_NOT_UTF8: "文件不是 UTF-8。请从 Google Sheet 用「下载 → CSV」重新下载。", IMPORT_CSV_MALFORMED: "CSV 格式有误（可能有没有闭合的引号）。",
    IMPORT_TOO_MANY_ROWS: "超过 5,000 列。请分成几份再导入。", IMPORT_TOO_MANY_COLUMNS: "超过 60 个栏位。", IMPORT_FILE_TOO_LARGE: "文件超过 2 MB。",
    IMPORT_EMPTY: "文件是空的。", IMPORT_MAPPING_INVALID: "栏位对应不完整：要有姓名，以及电话或 Email；每个栏位只能对应一次。",
    CUSTOMER_LIMIT_REACHED: "客户数量已达上限 10,000。", CUSTOM_FIELD_LIMIT_REACHED: "自订栏位已达上限 40 个。", CUSTOM_FIELD_NAME_INVALID: "自订栏位名称不对。",
    CUSTOMER_OWNER_REQUIRED: "请先以 Owner 登录。", CUSTOMER_INPUT_INVALID: "资料格式不对。", TOO_LONG: "内容太长。", CONTROL_CHARS: "含有不允许的字元。" },
  en: { CUSTOMER_DUPLICATE: "This phone or email already belongs to another customer. Nothing was saved.", CUSTOMER_REVISION_CONFLICT: "This customer was just changed. Refresh and try again.",
    SETTINGS_REVISION_CONFLICT: "Settings were just changed. Refresh and try again.", CUSTOMER_NOT_FOUND: "Customer not found; it may have been deleted.", NAME_MISSING: "Enter a name.",
    NO_CONTACT: "Enter a phone or an email.", PHONE_INVALID: "Phone format invalid. Use 012-3456789 or +60123456789.", EMAIL_INVALID: "Email format invalid.",
    IMPORT_PREVIEW_STALE: "Data changed after the preview. Nothing was written. Preview again.", IMPORT_HAS_SKIPPED_ROWS: "Tick the box to confirm some rows will not be imported.",
    IMPORT_NOT_UTF8: "The file is not UTF-8. Download it again from Google Sheets as CSV.", IMPORT_CSV_MALFORMED: "The CSV is malformed (maybe an unclosed quote).",
    IMPORT_TOO_MANY_ROWS: "More than 5,000 rows. Split the file.", IMPORT_TOO_MANY_COLUMNS: "More than 60 columns.", IMPORT_FILE_TOO_LARGE: "The file is larger than 2 MB.",
    IMPORT_EMPTY: "The file is empty.", IMPORT_MAPPING_INVALID: "Mapping incomplete: map a name and a phone or email; each field only once.",
    CUSTOMER_LIMIT_REACHED: "The 10,000 customer limit is reached.", CUSTOM_FIELD_LIMIT_REACHED: "The 40 custom field limit is reached.", CUSTOM_FIELD_NAME_INVALID: "Invalid custom field name.",
    CUSTOMER_OWNER_REQUIRED: "Sign in as the Owner first.", CUSTOMER_INPUT_INVALID: "Invalid input.", TOO_LONG: "Too long.", CONTROL_CHARS: "Contains characters that are not allowed." },
};

/** Escapes for both element text and quoted attributes. */
function h(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]);
}

/** CSV for download; cells that a spreadsheet would treat as a formula are prefixed with '. */
function toCsv(rows) {
  const cell = value => {
    let output = String(value ?? "");
    if (/^[=+\-@\t\r]/.test(output)) output = `'${output}`;
    return /[",\r\n]/.test(output) ? `"${output.replace(/"/g, "\"\"")}"` : output;
  };
  return rows.map(row => row.map(cell).join(",")).join("\r\n");
}

function download(name, rows) {
  const blob = new Blob([`﻿${toCsv(rows)}`], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob); link.download = name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const style = `<style>
.cust-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0}.cust-bar input,.cust-bar select{min-width:180px}
.cust-table{width:100%;border-collapse:collapse;font-size:14px}.cust-table th,.cust-table td{border-bottom:1px solid rgba(127,127,127,.25);padding:8px;text-align:left;vertical-align:top}
.cust-table td.cust-actions{white-space:nowrap}.cust-wrap{overflow-x:auto}.cust-msg{margin:8px 0;padding:8px 12px;border-radius:8px;background:rgba(127,127,127,.12)}
.cust-msg.error{background:rgba(220,53,69,.14)}.cust-form{display:grid;gap:10px;max-width:640px}.cust-form label{display:grid;gap:4px}
.cust-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}.cust-summary{display:flex;flex-wrap:wrap;gap:12px;margin:8px 0}
</style>`;

export async function mountCustomers({ root, api, fmtDate, zh }) {
  const lang = zh ? "zh" : "en", L = text[lang];
  const state = { data: null, view: "list", editing: null, search: "", status: "", page: 1, message: null, importing: null };
  const pageSize = 50;
  let loadSeq = 0, searchTimer = null;
  const fail = error => ({ kind: "error", text: errorText[lang][error?.code] ?? (error?.message || (zh ? "操作失败。" : "The request failed.")) });
  const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body) });
  const statusName = key => state.data.settings.statusLabels?.[key] || L.statuses[key] || key;
  const columnName = key => key.startsWith("custom:") ? key.slice(7) : L.columns[key] ?? key;
  const reasons = list => (list ?? []).map(code => reasonText[lang][code] ?? code).join("；");

  // The server pages, filters and counts; only the newest answer is shown when requests overlap.
  async function reload(message = null) {
    const seq = ++loadSeq;
    const fetchPage = page => api(`/api/customers?${new URLSearchParams({ page: String(page), pageSize: String(pageSize), q: state.search.trim(), status: state.status })}`);
    let data = await fetchPage(state.page);
    if (!data.customers.length && data.page > 1 && data.total > 0) data = await fetchPage(data.pageCount);
    if (seq !== loadSeq) return false;
    state.data = data; state.page = data.page; state.message = message;
    render();
    return true;
  }

  function cell(customer, column) {
    if (column.startsWith("custom:")) return h(customer.custom?.[column.slice(7)] ?? "");
    if (column === "status") return `<select data-status="${h(customer.id)}" aria-label="${h(L.columns.status)}">${state.data.statuses.map(key =>
      `<option value="${h(key)}"${key === customer.status ? " selected" : ""}>${h(statusName(key))}</option>`).join("")}</select>`;
    if (column === "origin") return h(L.origin[customer.origin] ?? customer.origin);
    if (column === "createdAt" || column === "updatedAt") return h(fmtDate(customer[column]));
    if (column === "submittedAt") return h(customer.submittedAtText ?? customer.submittedAt ?? "");
    return h(customer[column] ?? "");
  }

  function listView() {
    const { customers, settings, total, totalAll, page, pageCount } = state.data;
    const filtering = Boolean(state.search.trim() || state.status);
    const columns = settings.visibleColumns.length ? settings.visibleColumns : ["name", "phone", "email", "submittedAt", "status"];
    const bar = `<div class="cust-bar"><button class="button" data-act="add">${h(L.add)}</button><button class="button ghost" data-act="import">${h(L.import)}</button>
      <button class="button ghost" data-act="settings">${h(L.settings)}</button>
      <input type="search" data-search value="${h(state.search)}" placeholder="${h(L.search)}" aria-label="${h(L.search)}">
      <select data-filter aria-label="${h(L.columns.status)}"><option value="">${h(L.allStatuses)}</option>${state.data.statuses.map(key =>
        `<option value="${h(key)}"${key === state.status ? " selected" : ""}>${h(statusName(key))}</option>`).join("")}</select>
      <span>${h(filtering ? L.filtered(total, totalAll) : L.count(totalAll))}</span></div>`;
    if (!totalAll) return `${bar}<p>${h(L.empty)}</p>`;
    if (!customers.length) return `${bar}<p>${h(L.noMatch)}</p>`;
    const pager = pageCount > 1 ? `<div class="cust-bar"><button class="button ghost" data-act="prev"${page <= 1 ? " disabled" : ""}>${h(L.prev)}</button>
      <span>${h(L.pageOf(page, pageCount))}</span><button class="button ghost" data-act="next"${page >= pageCount ? " disabled" : ""}>${h(L.next)}</button></div>` : "";
    return `${bar}<div class="cust-wrap"><table class="cust-table"><thead><tr>${columns.map(column => `<th>${h(columnName(column))}</th>`).join("")}<th></th></tr></thead>
      <tbody>${customers.map(customer => `<tr>${columns.map(column => `<td>${cell(customer, column)}</td>`).join("")}
        <td class="cust-actions"><button class="button ghost" data-edit="${h(customer.id)}">${h(L.edit)}</button>
        <button class="button ghost" data-delete="${h(customer.id)}">${h(L.remove)}</button></td></tr>`).join("")}</tbody></table></div>${pager}`;
  }

  function formView() {
    const item = state.editing ?? { name: "", phone: "", email: "", submittedAtText: "", notes: "", status: "NEW", custom: {} };
    const custom = state.data.settings.customFields.map(label => `<label>${h(label)}<input data-custom="${h(label)}" value="${h(item.custom?.[label] ?? "")}" maxlength="1000"></label>`).join("");
    return `<form class="cust-form" data-form>
      <label>${h(L.columns.name)} *<input name="name" required maxlength="120" value="${h(item.name)}"></label>
      <label>${h(L.columns.phone)}<input name="phone" maxlength="40" value="${h(item.phone ?? "")}" inputmode="tel"></label>
      <label>${h(L.columns.email)}<input name="email" maxlength="254" value="${h(item.email ?? "")}" type="email"></label>
      <label>${h(L.columns.submittedAt)}<input name="submittedAt" maxlength="100" value="${h(item.submittedAtText ?? item.submittedAt ?? "")}" placeholder="${h(L.datePlaceholder)}"></label>
      <label>${h(L.columns.status)}<select name="status">${state.data.statuses.map(key => `<option value="${h(key)}"${key === item.status ? " selected" : ""}>${h(statusName(key))}</option>`).join("")}</select></label>
      <label>${h(L.columns.notes)}<textarea name="notes" maxlength="2000" rows="3">${h(item.notes ?? "")}</textarea></label>
      ${custom ? `<fieldset class="cust-form"><legend>${h(L.customFields)}</legend>${custom}</fieldset>` : ""}
      <div class="cust-bar"><button class="button" type="submit">${h(L.save)}</button><button class="button ghost" type="button" data-act="list">${h(L.cancel)}</button></div></form>`;
  }

  function settingsView() {
    const { settings, standardColumns } = state.data;
    const columns = [...standardColumns, ...settings.customFields.map(label => `custom:${label}`)];
    return `<form class="cust-form" data-settings>
      <fieldset class="cust-form"><legend>${h(L.statusNames)}</legend><div class="cust-grid">${state.data.statuses.map(key =>
        `<label>${h(L.statuses[key])}<input data-label="${h(key)}" maxlength="30" value="${h(settings.statusLabels?.[key] ?? "")}" placeholder="${h(L.statuses[key])}"></label>`).join("")}</div></fieldset>
      <fieldset class="cust-form"><legend>${h(L.visibleColumns)}</legend><div class="cust-grid">${columns.map(column =>
        `<label><span><input type="checkbox" data-column="${h(column)}"${settings.visibleColumns.includes(column) ? " checked" : ""}${column === "name" ? " disabled checked" : ""}> ${h(columnName(column))}</span></label>`).join("")}</div></fieldset>
      <label>${h(L.addCustomField)}<input data-new-field maxlength="60"></label>
      <div class="cust-bar"><button class="button" type="submit">${h(L.save)}</button><button class="button ghost" type="button" data-act="list">${h(L.cancel)}</button></div></form>`;
  }

  function importView() {
    const job = state.importing;
    let body = `<h3>${h(L.step1)}</h3><p><input type="file" accept=".csv,text/csv" data-file aria-label="${h(L.chooseFile)}"> ${h(L.chooseFile)}</p>`;
    if (job?.headers) {
      body += `<h3>${h(L.step2)}</h3>${job.headers.previouslyImportedAt ? `<p class="cust-msg">${h(L.previous(fmtDate(job.headers.previouslyImportedAt)))}</p>` : ""}
        <div class="cust-wrap"><table class="cust-table"><thead><tr><th>${h(L.header)}</th><th>${h(L.sample)}</th><th>${h(L.target)}</th></tr></thead><tbody>
        ${job.headers.headers.map((header, index) => `<tr><td>${h(header)}</td><td>${job.headers.sample.slice(0, 3).map(row => h(row[index] ?? "")).join("<br>")}</td>
          <td><select data-target="${index}">${Object.keys(L.targets).map(target => `<option value="${h(target)}"${job.targets[index] === target ? " selected" : ""}>${h(L.targets[target])}</option>`).join("")}</select></td></tr>`).join("")}
        </tbody></table></div>
        <div class="cust-bar"><label>${h(L.dateOrder)} <select data-date-order>${[["DMY", L.dmy], ["MDY", L.mdy], ["YMD", L.ymd]].map(([value, label]) =>
          `<option value="${value}"${job.dateOrder === value ? " selected" : ""}>${h(label)}</option>`).join("")}</select></label></div>
        <fieldset><legend>${h(L.duplicates)}</legend>
          <label><input type="radio" name="dup" value="SKIP"${job.duplicateMode === "SKIP" ? " checked" : ""}> ${h(L.skip)}</label><br>
          <label><input type="radio" name="dup" value="UPDATE"${job.duplicateMode === "UPDATE" ? " checked" : ""}> ${h(L.update)}</label></fieldset>
        <div class="cust-bar"><button class="button" data-act="preview">${h(L.preview)}</button></div>`;
    }
    if (job?.preview) {
      const summary = job.result?.summary ?? job.preview.summary;
      const skipped = summary.INVALID + summary.CONFLICT + summary.DUPLICATE_IN_FILE;
      const rows = [...(job.result ?? job.preview).rows].sort((a, b) => (a.status === "CREATE") - (b.status === "CREATE") || a.line - b.line);
      const limit = 300;
      body += `<h3>${h(L.step3)}</h3><div class="cust-summary">${Object.keys(L.summary).map(key => `<span><strong>${h(summary[key] ?? 0)}</strong> ${h(L.summary[key])}</span>`).join("")}</div>
        <div class="cust-wrap"><table class="cust-table"><thead><tr><th>${h(L.line)}</th><th>${h(L.columns.name)}</th><th>${h(L.result)}</th><th>${h(L.detail)}</th></tr></thead><tbody>
        ${rows.slice(0, limit).map(row => `<tr><td>${h(row.line)}</td><td>${h(row.name ?? "")}</td><td>${h(L.summary[row.status] ?? row.status)}</td>
          <td>${h([reasons(row.reasons), reasons(row.warnings), row.matchedBy ? L.matched(row.matchedBy) : "", row.firstLine ? L.firstLine(row.firstLine) : ""].filter(Boolean).join("；"))}</td></tr>`).join("")}
        </tbody></table></div>${rows.length > limit ? `<p>${h(L.onlyFirst(limit))}</p>` : ""}
        <div class="cust-bar"><button class="button ghost" data-act="download">${h(job.result ? L.downloadResult : L.downloadPreview)}</button></div>`;
      if (job.result) body += `<p class="cust-msg">${h(L.imported)}</p><div class="cust-bar"><button class="button" data-act="list-reload">${h(L.back)}</button></div>`;
      else body += `${skipped ? `<p><label><input type="checkbox" data-accept${job.accept ? " checked" : ""}> ${h(L.acceptSkipped(skipped))}</label></p>` : ""}
        <div class="cust-bar"><button class="button" data-act="commit"${skipped && !job.accept ? " disabled" : ""}>${h(L.commit)}</button></div>`;
    }
    return `${body}<div class="cust-bar"><button class="button ghost" data-act="list">${h(L.back)}</button></div>`;
  }

  function render() {
    const message = state.message ? `<p class="cust-msg${state.message.kind === "error" ? " error" : ""}" role="status">${h(state.message.text)}</p>` : "";
    const view = state.view === "form" ? formView() : state.view === "settings" ? settingsView() : state.view === "import" ? importView() : listView();
    root.innerHTML = `${style}${message}${view}`;
    bind();
  }

  const guarded = work => async event => {
    event?.preventDefault?.();
    try { await work(event); } catch (error) { state.message = fail(error); render(); }
  };

  function readForm(form) {
    const value = name => form.querySelector(`[name="${name}"]`).value;
    const custom = {};
    form.querySelectorAll("[data-custom]").forEach(input => { if (input.value.trim()) custom[input.dataset.custom] = input.value; });
    return { name: value("name"), phone: value("phone"), email: value("email"), submittedAt: value("submittedAt"), notes: value("notes"), status: value("status"), custom };
  }

  const editable = customer => ({ name: customer.name, phone: customer.phone ?? "", email: customer.email ?? "",
    submittedAt: customer.submittedAtText ?? customer.submittedAt ?? "", notes: customer.notes ?? "", status: customer.status, custom: customer.custom ?? {} });

  function bind() {
    root.querySelectorAll("[data-act]").forEach(button => button.addEventListener("click", guarded(async () => {
      const act = button.dataset.act;
      if (act === "add") { state.editing = null; state.view = "form"; state.message = null; render(); }
      else if (act === "import") { state.importing = { targets: [], dateOrder: "DMY", duplicateMode: "SKIP", accept: false }; state.view = "import"; state.message = null; render(); }
      else if (act === "settings") { state.view = "settings"; state.message = null; render(); }
      else if (act === "list") { state.view = "list"; state.message = null; render(); }
      else if (act === "list-reload") { state.view = "list"; state.importing = null; await reload(); }
      else if (act === "prev" || act === "next") { state.page = Math.max(1, state.page + (act === "next" ? 1 : -1)); await reload(); }
      else if (act === "preview") {
        const job = state.importing;
        job.preview = await post("/api/customers/import/preview", { csv: job.csv, mapping: { targets: job.targets, dateOrder: job.dateOrder, duplicateMode: job.duplicateMode } });
        job.accept = false; job.result = null; state.message = null; render();
      } else if (act === "commit") {
        const job = state.importing;
        job.result = await post("/api/customers/import/commit", { csv: job.csv, mapping: { targets: job.targets, dateOrder: job.dateOrder, duplicateMode: job.duplicateMode },
          previewDigest: job.preview.previewDigest, acceptSkippedRows: Boolean(job.accept) });
        state.message = null; render();
      } else if (act === "download") {
        const job = state.importing, source = job.result ?? job.preview;
        download(job.result ? "customer-import-result.csv" : "customer-import-preview.csv",
          [[L.line, L.columns.name, L.result, L.detail], ...source.rows.map(row => [row.line, row.name ?? "", L.summary[row.status] ?? row.status,
            [reasons(row.reasons), reasons(row.warnings)].filter(Boolean).join("；")])]);
      }
    })));
    root.querySelector("[data-search]")?.addEventListener("input", event => {
      state.search = event.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(guarded(async () => {
        const position = root.querySelector("[data-search]")?.selectionStart ?? state.search.length;
        state.page = 1;
        if (!await reload()) return;
        const input = root.querySelector("[data-search]");
        if (input) { input.focus(); input.setSelectionRange(position, position); }
      }), 300);
    });
    root.querySelector("[data-filter]")?.addEventListener("change", guarded(async event => { state.status = event.target.value; state.page = 1; await reload(); }));
    root.querySelectorAll("[data-status]").forEach(select => select.addEventListener("change", guarded(async () => {
      const customer = state.data.customers.find(item => item.id === select.dataset.status);
      await post(`/api/customers/${customer.id}/update`, { ...editable(customer), status: select.value, revision: customer.revision });
      await reload({ kind: "ok", text: L.saved });
    })));
    root.querySelectorAll("[data-edit]").forEach(button => button.addEventListener("click", () => {
      state.editing = state.data.customers.find(item => item.id === button.dataset.edit); state.view = "form"; state.message = null; render();
    }));
    root.querySelectorAll("[data-delete]").forEach(button => button.addEventListener("click", guarded(async () => {
      const customer = state.data.customers.find(item => item.id === button.dataset.delete);
      if (!confirm(L.confirmDelete)) return;
      await post(`/api/customers/${customer.id}/delete`, { revision: customer.revision });
      await reload({ kind: "ok", text: L.deleted });
    })));
    root.querySelector("[data-form]")?.addEventListener("submit", guarded(async event => {
      const body = readForm(event.target);
      if (state.editing) await post(`/api/customers/${state.editing.id}/update`, { ...body, revision: state.editing.revision });
      else await post("/api/customers", body);
      state.view = "list"; state.editing = null; await reload({ kind: "ok", text: L.saved });
    }));
    root.querySelector("[data-settings]")?.addEventListener("submit", guarded(async event => {
      const form = event.target, statusLabels = {};
      form.querySelectorAll("[data-label]").forEach(input => { statusLabels[input.dataset.label] = input.value.trim() || null; });
      const visibleColumns = [...form.querySelectorAll("[data-column]")].filter(input => input.checked).map(input => input.dataset.column);
      const added = form.querySelector("[data-new-field]").value.trim();
      await post("/api/customers/settings", { revision: state.data.settings.revision, statusLabels, visibleColumns, ...(added ? { addCustomFields: [added] } : {}) });
      state.view = "list"; await reload({ kind: "ok", text: L.saved });
    }));
    root.querySelector("[data-file]")?.addEventListener("change", guarded(async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      if (file.size > 2_000_000) { state.message = { kind: "error", text: L.fileTooLarge }; render(); return; }
      const csv = await file.text();
      const headers = await post("/api/customers/import/headers", { csv });
      state.importing = { csv, headers, targets: [...headers.suggestedTargets], dateOrder: "DMY", duplicateMode: "SKIP", accept: false, preview: null, result: null };
      state.message = null; render();
    }));
    root.querySelectorAll("[data-target]").forEach(select => select.addEventListener("change", () => {
      state.importing.targets[Number(select.dataset.target)] = select.value; state.importing.preview = null; render();
    }));
    root.querySelector("[data-date-order]")?.addEventListener("change", event => { state.importing.dateOrder = event.target.value; state.importing.preview = null; render(); });
    root.querySelectorAll("input[name=dup]").forEach(radio => radio.addEventListener("change", () => { state.importing.duplicateMode = radio.value; state.importing.preview = null; render(); }));
    root.querySelector("[data-accept]")?.addEventListener("change", event => { state.importing.accept = event.target.checked; render(); });
  }

  root.innerHTML = `<div class="loading"><span></span></div>`;
  try { await reload(); } catch (error) { state.data = null; root.innerHTML = `${style}<p class="cust-msg error">${h(fail(error).text)}</p>`; }
}
