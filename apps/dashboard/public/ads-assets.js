import {escapeHtml as esc} from './approval-renderers/shared.js';
import {assetErrorText} from './asset-errors.js';
const copy={
 title:['广告素材','Advertising Creative'],select:['选择并确认广告素材','Select and confirm advertising creative'],
 version:['版本','Version'],type:['素材类型','Asset type'],rights:['使用权已确认','Usage rights confirmed'],
 consent:['所需同意已取得','Required consent obtained'],notRequired:['无需真人同意','Identity consent not required'],
 paid:['允许付费广告','Paid ads allowed'],eligible:['素材已审核，可用于广告准备；广告本身仍需审批。','Asset approved for advertising preparation; the ad still requires approval.'],
 blocked:['尚不能用于广告：请先完成独立素材审核，并确认广告使用权。','Not eligible for advertising yet: complete independent asset review and confirm paid-ad rights first.'],
 view:['查看素材','View Asset'],image:['图片','Image'],video:['视频','Video'],yes:['是','Yes'],no:['否','No'],
 task:['广告方案任务','Ads Setup Task'],choose:['请主动选择','Choose explicitly'],confirm:['我确认此任务使用上述素材版本','I confirm this task will use the asset version shown above'],
 save:['确认素材','Confirm Asset'],saved:['素材引用已保存；未执行 AI 或 Meta。','Asset reference saved; no AI or Meta execution occurred.'],
 empty:['尚无可选择的 Ads Task。需先完成同一活动的 Brief／Creative Package 审批；本页不会运行员工。','No selectable Ads Task. Complete Brief/Creative Package approval in the same campaign first; this page does not run an employee.'],
 link:['稍后关联营销活动（素材审核不需要关联）','Optional later campaign link (not needed for asset review)'],linkConfirm:['我确认将此独立素材关联到所选营销活动','I confirm linking this standalone asset to the selected campaign'],
 linkSave:['确认关联','Confirm Link'],linkSaved:['已关联。请提交素材审核；不会自动批准。','Linked. Submit asset review; approval is not automatic.'],
 workflow:['关联不会创建活动或任务；确认素材不会运行 AI、上传 Meta 或发布广告。','Linking creates no campaign/task. Asset confirmation does not run AI, upload to Meta or launch ads.'],
 review:['查看广告方案审批','Review Ads Setup Approval'],library:['从内容素材库选择现有素材','Choose an existing Content Library Asset'],
};
export const adsAssetText=(key,language)=>copy[key]?.[language==='zh'?0:1]??key;
export function advertisingCreativeMarkup(a,language){const t=k=>adsAssetText(k,language),yes=v=>t(v?'yes':'no');
 const eligible=a.status==='APPROVED'&&a.approvalStatus==='APPROVED'&&a.rights_confirmed&&a.paid_ads_allowed&&(!a.consent_required||a.consent_confirmed);
 const url=`/api/assets/${encodeURIComponent(a.id)}/file${a.status==='ARCHIVED'?'?audit=true':''}`;
 return `<section class="advertising-creative"><h3>${esc(t('title'))}</h3><div class="asset-preview">${a.kind==='VIDEO'?`<video controls preload="metadata" playsinline src="${url}"></video>`:`<img loading="lazy" src="${url}" alt="${esc(a.filename)}">`}</div><h4>${esc(a.filename)}</h4><p>${esc(t('type'))}: ${esc(t(a.kind==='VIDEO'?'video':'image'))} · ${esc(t('version'))}: ${esc(a.version)}</p><p>${esc(t('rights'))}: ${esc(yes(a.rights_confirmed))}</p><p>${esc(a.consent_required?t('consent')+': '+yes(a.consent_confirmed):t('notRequired'))}</p><p>${esc(t('paid'))}: ${esc(yes(a.paid_ads_allowed))}</p><p class="notice">${esc(t(eligible?'eligible':'blocked'))}</p><a href="#/asset/${esc(a.id)}">${esc(t('view'))} →</a></section>`;
}
async function request(path,value,language){const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)}),data=await r.json();if(!r.ok)throw new Error(assetErrorText(data.code,language));return data;}
export async function bindContentLibraryAds({app,api,language,notify},a){
 const t=k=>adsAssetText(k,language),tasks=(await api('/api/tasks')).filter(x=>x.assignedAgentId==='ads-specialist'&&['TODO','READY','BLOCKED'].includes(x.status)&&(!a.campaignId||x.campaignId===a.campaignId));
 for(const task of tasks)task.title=[task.campaignName,task.title].filter(Boolean).join(' · ');
 const host=document.createElement('section');host.className='card ads-asset-selection';
 host.innerHTML=`${advertisingCreativeMarkup(a,language)}<p>${esc(t('workflow'))}</p>${tasks.length?`<form id="confirm-ads-asset" novalidate><label>${esc(t('task'))}<select name="taskId"><option value="">${esc(t('choose'))}</option>${tasks.map(x=>`<option value="${esc(x.id)}">${esc(x.title)}</option>`).join('')}</select></label><label class="asset-check"><input type="checkbox" name="confirmed"> ${esc(t('confirm'))}</label><button class="button accent">${esc(t('save'))}</button><p role="alert" hidden></p></form>`:`<p>${esc(t('empty'))}</p>`}`;
 app.querySelector('.asset-ui').append(host);
 const form=host.querySelector('form');if(form)form.onsubmit=async e=>{e.preventDefault();const warn=form.querySelector('[role=alert]');try{if(!form.elements.taskId.value||!form.elements.confirmed.checked)throw new Error(t('confirm'));await request(`/api/assets/${a.id}/ads-selection`,{taskId:form.elements.taskId.value,confirmed:true},language);notify(t('saved'));}catch(error){warn.hidden=false;warn.textContent=error.message;}};
 if(!a.campaignId&&a.is_current&&['UPLOADED','REVISION_REQUIRED'].includes(a.status)){
  const campaigns=await api('/api/campaigns'),section=document.createElement('section');section.className='card ads-asset-selection';
  section.innerHTML=`<h3>${esc(t('link'))}</h3><form novalidate><select name="campaignId"><option value="">${esc(t('choose'))}</option>${campaigns.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select><label class="asset-check"><input type="checkbox" name="confirmed"> ${esc(t('linkConfirm'))}</label><button class="button accent">${esc(t('linkSave'))}</button><p role="alert" hidden></p></form>`;
  host.after(section);const link=section.querySelector('form');link.onsubmit=async e=>{e.preventDefault();try{if(!link.elements.campaignId.value||!link.elements.confirmed.checked)throw new Error(t('linkConfirm'));await request(`/api/assets/${a.id}/campaign`,{campaignId:link.elements.campaignId.value,confirmed:true},language);notify(t('linkSaved'));location.reload();}catch(error){const p=link.querySelector('[role=alert]');p.hidden=false;p.textContent=error.message;}};
 }
 const approvals=(await api('/api/approvals')).filter(x=>x.outputType==='ads-setup-package'&&x.advertisingAssets?.some(v=>v.id===a.id));
 for(const approval of approvals){const link=document.createElement('a');link.href=`#/approvals/${approval.id}`;link.textContent=t('review');host.append(link);}
}
export function mountAdsAssetEntry(app,language){const card=document.createElement('section');card.className='card ads-asset-selection';card.innerHTML=`<h3>${esc(adsAssetText('title',language))}</h3><p>${esc(adsAssetText('workflow',language))}</p><a class="button ghost" href="#/content-library">${esc(adsAssetText('library',language))} →</a>`;app.append(card);}
