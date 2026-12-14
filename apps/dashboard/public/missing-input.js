const copy={zh:{title:"需要补充资料",ads:"AI 广告投手需要你补充资料",status:"等待你补充资料",intro:"在继续准备广告设置方案之前，还需要以下资料：",cta_destination:"CTA / 转化落地点",campaign_schedule:"活动 / 推广日期",creative_paid_ads_authorization:"素材授权",tracking_configuration:"追踪方式",continue:"补充资料并继续",saved:"资料已保存；真实运行仍需你另行授权，本次不会调用 AI。",partial:"资料已保存，仍有未完成的项目。",validation:"请检查资料。",ctaRequired:"转化目的地不能为空。",ctaWhatsapp:"WhatsApp目的地只能填写电话号码，例如 +12025550143。",ctaWebsite:"Website目的地必须填写完整的 http/https URL。",scheduleRequired:"开始与结束时间都必须填写。",scheduleOrder:"结束时间必须晚于开始时间。",rightsRequired:"请勾选素材授权。",assetsRequired:"素材引用至少填写一项，每行一项。",scopeRequired:"授权范围必须填写。",trackingType:"追踪方式不能选择“尚未配置”。",trackingDetails:"追踪目的地或配置详情必须填写。",development:"隔离 Development Test Data · 不影响正式活动",start:"开始日期与时间",end:"结束日期与时间",authorization:"我确认这些素材可以用于付费广告",assets:"素材引用（每行一项）",scope:"授权范围 / 权利依据",details:"目的地 / 配置详情",advanced:"高级详情",notConfigured:"尚未配置",other:"其他",ready:"资料已保存，等待你授权真实运行"},en:{title:"Additional information required",ads:"AI Ads Specialist needs additional information",status:"Waiting for your input",intro:"Before preparing the Ads Setup Package, provide the following information:",cta_destination:"CTA / conversion destination",campaign_schedule:"Campaign / event dates",creative_paid_ads_authorization:"Creative authorization",tracking_configuration:"Tracking method",continue:"Provide information and continue",saved:"Information saved. A real run requires separate Human authorization; no AI call was made.",partial:"Information saved. Some required items remain incomplete.",validation:"Check the submitted information.",ctaRequired:"The conversion destination is required.",ctaWhatsapp:"A WhatsApp destination must contain a phone number only, for example +12025550143.",ctaWebsite:"A Website destination must be a complete http/https URL.",scheduleRequired:"Both start and end times are required.",scheduleOrder:"The end time must be later than the start time.",rightsRequired:"Confirm the creative authorization.",assetsRequired:"Provide at least one asset reference, one per line.",scopeRequired:"Provide the authorization scope.",trackingType:"The tracking method cannot remain Not configured.",trackingDetails:"Provide the tracking destination or configuration details.",development:"Isolated Development Test Data · no production impact",start:"Start date and time",end:"End date and time",authorization:"I confirm these assets may be used in paid ads",assets:"Asset references (one per line)",scope:"Authorization scope / rights evidence",details:"Destination / configuration details",advanced:"Advanced details",notConfigured:"Not configured yet",other:"Other",ready:"Information saved; waiting for real-run authorization"}};
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function localDateValue(value){if(!value)return "";const date=new Date(value),pad=v=>String(v).padStart(2,"0");return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;}
export function missingInputText(language,key){return copy[language==="en"?"en":"zh"][key]??key;}
export function missingInputMarkup(view,language){const t=key=>missingInputText(language,key),a=view.answers??{};
  const select=(name,values,current)=>`<select class="form-control" name="${name}">${values.map(([value,label])=>`<option value="${value}" ${current===value?"selected":""}>${esc(label)}</option>`).join("")}</select>`;
  const cards=view.request.fields.map(key=>{let fields="";
    if(key==="cta_destination")fields=select("ctaType",[["WHATSAPP","WhatsApp"],["WEBSITE","Website"],["META_LEAD_FORM","Meta Lead Form"],["OTHER",t("other")]],a[key]?.type)+`<label>${t("details")}<input class="form-control" name="ctaValue" value="${esc(a[key]?.value)}"></label>`;
    if(key==="campaign_schedule")fields=["start","end"].map(part=>`<label>${t(part)}<input class="form-control" type="datetime-local" name="${part}" value="${esc(localDateValue(a[key]?.[part]))}"></label>`).join("");
    if(key==="creative_paid_ads_authorization")fields=`<label><input type="checkbox" name="rights" ${a[key]?.confirmed?"checked":""}> ${t("authorization")}</label><label>${t("assets")}<textarea class="form-control" name="assets">${esc(a[key]?.assetReferences?.join("\n"))}</textarea></label><label>${t("scope")}<input class="form-control" name="scope" value="${esc(a[key]?.scope)}"></label>`;
    if(key==="tracking_configuration")fields=select("trackingType",[["NOT_CONFIGURED_YET",t("notConfigured")],["META_PIXEL","Meta Pixel"],["LEAD_FORM","Lead Form"],["WHATSAPP","WhatsApp"]],a[key]?.type??"NOT_CONFIGURED_YET")+`<label>${t("details")}<input class="form-control" name="trackingDetails" value="${esc(a[key]?.details)}"></label>`;
    return `<section class="card missing-input-card"><h2>${esc(t(key))}</h2>${fields}</section>`;
  }).join("");
  return `<header class="page-head"><h1>${esc(view.agentId==="ads-specialist"?t("ads"):t("title"))}</h1><p>${esc(view.campaignName)}</p><p>${t(view.request.resolved?"ready":"status")}</p></header>${view.developmentTest?`<p class="notice">${t("development")}</p>`:""}<p>${t("intro")}</p><form id="missing-input-form" novalidate><div class="missing-input-grid">${cards}</div><p role="alert" id="missing-input-error" class="notice warn" hidden></p><button class="button accent" type="submit">${t("continue")}</button></form><details class="json-details"><summary>${t("advanced")}</summary><pre>${esc(JSON.stringify({reason:view.request.reason,missingFields:view.request.fields,sourceRunId:view.request.sourceRunId,taskId:view.taskId,validation:view.request.resolved},null,2))}</pre></details>`;
}
const safeDateIso=value=>{const raw=String(value??"").trim();if(!raw)return "";const date=new Date(raw);return Number.isNaN(date.getTime())?"":date.toISOString();};
export function missingInputAnswers(form,view){const data=new FormData(form),result={};
  for(const key of view.request.fields){
    if(key==="cta_destination")result[key]={type:data.get("ctaType"),value:String(data.get("ctaValue")??"").trim()};
    if(key==="campaign_schedule")result[key]={start:safeDateIso(data.get("start")),end:safeDateIso(data.get("end"))};
    if(key==="creative_paid_ads_authorization")result[key]={confirmed:data.get("rights")==="on",assetReferences:String(data.get("assets")??"").split("\n").map(v=>v.trim()).filter(Boolean),scope:String(data.get("scope")??"").trim()};
    if(key==="tracking_configuration")result[key]={type:data.get("trackingType"),details:String(data.get("trackingDetails")??"").trim()};
  }return result;
}
export function missingInputValidationIssues(answers,view,language){const issues=[],t=key=>missingInputText(language,key),requested=new Set(view.request.fields);
  const cta=answers.cta_destination;if(requested.has("cta_destination")){
    if(!cta?.value)issues.push({field:"cta_destination",code:"CTA_REQUIRED",message:t("ctaRequired")});
    else if(cta.type==="WHATSAPP"&&!/^\+?[0-9 ()-]{7,25}$/.test(cta.value))issues.push({field:"cta_destination",code:"WHATSAPP_PHONE_ONLY",message:t("ctaWhatsapp")});
    else if(cta.type==="WEBSITE"&&!/^https?:\/\/[^\s]+$/i.test(cta.value))issues.push({field:"cta_destination",code:"WEBSITE_URL_REQUIRED",message:t("ctaWebsite")});
  }
  const schedule=answers.campaign_schedule;if(requested.has("campaign_schedule")){
    if(!schedule?.start||!schedule?.end)issues.push({field:"campaign_schedule",code:"SCHEDULE_REQUIRED",message:t("scheduleRequired")});
    else if(Date.parse(schedule.end)<Date.parse(schedule.start))issues.push({field:"campaign_schedule",code:"SCHEDULE_ORDER_INVALID",message:t("scheduleOrder")});
  }
  const creative=answers.creative_paid_ads_authorization;if(requested.has("creative_paid_ads_authorization")){
    if(creative?.confirmed!==true)issues.push({field:"creative_paid_ads_authorization",code:"CREATIVE_RIGHTS_REQUIRED",message:t("rightsRequired")});
    if(!creative?.assetReferences?.length)issues.push({field:"creative_paid_ads_authorization",code:"ASSET_REFERENCE_REQUIRED",message:t("assetsRequired")});
    if(!creative?.scope)issues.push({field:"creative_paid_ads_authorization",code:"CREATIVE_SCOPE_REQUIRED",message:t("scopeRequired")});
  }
  const tracking=answers.tracking_configuration;if(requested.has("tracking_configuration")){
    if(!tracking?.type||tracking.type==="NOT_CONFIGURED_YET")issues.push({field:"tracking_configuration",code:"TRACKING_NOT_CONFIGURED",message:t("trackingType")});
    else if(!tracking.details)issues.push({field:"tracking_configuration",code:"TRACKING_DETAILS_REQUIRED",message:t("trackingDetails")});
  }
  return issues;
}
export function bindMissingInput({root,view,language,api,endpoint,refresh}){const form=root.querySelector("#missing-input-form"),error=root.querySelector("#missing-input-error");
  form.addEventListener("submit",async event=>{event.preventDefault();const button=form.querySelector("button");if(button.disabled)return;button.disabled=true;
    try{const answers=missingInputAnswers(form,view),issues=missingInputValidationIssues(answers,view,language);if(issues.length){error.textContent=issues.map(issue=>issue.message).join(" ");error.hidden=false;return;}const result=await api(endpoint,{method:"POST",body:JSON.stringify(answers)});await refresh();const notice=root.querySelector("#missing-input-error");notice.textContent=missingInputText(language,result.ready?"saved":"partial");notice.hidden=false;}
    catch(caught){const serverIssues=Array.isArray(caught?.validation)?caught.validation:[];const messages=serverIssues.map(issue=>issue?.message?.[language==="en"?"en":"zh"]??issue?.message).filter(value=>typeof value==="string");error.textContent=messages.length?messages.join(" "):missingInputText(language,"validation");error.hidden=false;}finally{button.disabled=false;}
  });
}
