import {escapeHtml as esc} from './approval-renderers/shared.js';
import {advertisingCreativeMarkup} from './ads-assets.js';
import {assetErrorText} from './asset-errors.js';
const copy={use:['用于营销活动','Use for Campaign'],existing:['选择现有营销活动','Select existing Campaign'],create:['创建最小营销活动','Create minimal Campaign'],name:['营销活动名称','Campaign Name'],goal:['目标','Objective / Goal'],choose:['请选择','Choose explicitly'],createButton:['创建营销活动','Create Campaign'],confirm:['我确认此营销活动使用上述素材版本','I confirm this Campaign uses the asset version shown above'],save:['确认素材版本','Confirm Asset Version'],send:['交给 AI 广告投手','Send to AI Ads Specialist'],open:['打开营销活动','Open Campaign'],prepared:['广告任务已准备；未调用 AI。真实生成需另获授权，缺少上游审批时仍保持阻断。','Ads Task prepared; no AI call. Real generation needs separate authorization and remains blocked until upstream approvals exist.'],notice:['创建、确认和交接只保存资料；不会运行 AI 或 Meta，也不会批准广告。','Create, confirm and send only save context; no AI/Meta execution or ad approval.'],required:['请填写活动名称和目标，或选择活动，并明确确认素材版本。','Provide the Campaign name/goal or select a Campaign, and explicitly confirm its asset version.'],count:['所选素材','Selected Assets'],empty:['尚未选择广告素材。可从已批准素材详情开始。','No advertising Asset selected. Start from an approved Asset Detail.']};
export const campaignAssetText=(key,language)=>copy[key]?.[language==='zh'?0:1]??key;
export function eligibleAssetAction(a){return a.status==='APPROVED'&&a.approvalStatus==='APPROVED'&&a.rights_confirmed&&a.paid_ads_allowed&&(!a.consent_required||(a.consent_confirmed&&a.rights_notes?.trim()));}
async function post(path,value,language){const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)}),data=await r.json();if(!r.ok)throw new Error(data.code?assetErrorText(data.code,language):campaignAssetText('required',language));return data;}
export async function bindApprovedAssetCampaign({app,api,language},a){
 if(!eligibleAssetAction(a))return;
 const t=k=>campaignAssetText(k,language),host=document.createElement('section');host.className='card ads-asset-selection';
 host.innerHTML=`<button class="button accent" data-use-campaign>${esc(t('use'))}</button><div data-campaign-flow hidden></div>`;
 app.querySelector('.asset-ui').append(host);
 host.querySelector('button').onclick=async()=>{
  const slot=host.querySelector('[data-campaign-flow]'),campaigns=(await api('/api/campaigns')).filter(c=>['DRAFT','ACTIVE'].includes(c.status));
  slot.hidden=false;slot.innerHTML=`${advertisingCreativeMarkup(a,language)}<p>${esc(t('notice'))}</p><form novalidate><label>${esc(t('existing'))}<select name="campaignId"><option value="">${esc(t('choose'))}</option>${campaigns.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></label><fieldset><legend>${esc(t('create'))}</legend><label>${esc(t('name'))}<input name="name" maxlength="250"></label><label>${esc(t('goal'))}<textarea name="objective" maxlength="5000"></textarea></label><button type="button" data-create-campaign class="button ghost">${esc(t('createButton'))}</button></fieldset><label class="asset-check"><input type="checkbox" name="confirmed"> ${esc(t('confirm'))}</label><button class="button accent">${esc(t('save'))}</button><p role="alert" hidden></p></form><div data-send hidden><button type="button" class="button accent">${esc(t('send'))}</button><a data-open-campaign>${esc(t('open'))} →</a><p role="status"></p></div>`;
  const form=slot.querySelector('form'),warn=form.querySelector('[role=alert]'),send=slot.querySelector('[data-send]');let confirmedCampaign=null;
  const error=e=>{warn.hidden=false;warn.textContent=e.message;};
  form.elements.campaignId.onchange=()=>{confirmedCampaign=null;send.hidden=true;};
  slot.querySelector('[data-create-campaign]').onclick=async e=>{const button=e.currentTarget;button.disabled=true;try{
   const name=form.elements.name.value.trim(),objective=form.elements.objective.value.trim();if(!name||!objective)throw new Error(t('required'));
   const c=await post('/api/campaigns',{name,objective},language),option=document.createElement('option');option.value=c.campaignId;option.textContent=name;form.elements.campaignId.append(option);form.elements.campaignId.value=c.campaignId;
   confirmedCampaign=null;send.hidden=true;form.elements.name.disabled=true;form.elements.objective.disabled=true;
  }catch(e){error(e);button.disabled=false;}};
  form.onsubmit=async e=>{e.preventDefault();const button=form.querySelector('button:not([type="button"])');button.disabled=true;try{
   const campaignId=form.elements.campaignId.value;if(!campaignId||!form.elements.confirmed.checked)throw new Error(t('required'));
   await post(`/api/assets/${a.id}/use-for-campaign`,{campaignId,confirmed:true},language);confirmedCampaign=campaignId;send.hidden=false;
   slot.querySelector('[data-open-campaign]').href=`#/campaign/${campaignId}`;warn.hidden=true;
  }catch(e){error(e);}finally{button.disabled=false;}};
  send.querySelector('button').onclick=async e=>{const button=e.currentTarget;button.disabled=true;try{
   if(!confirmedCampaign||!form.elements.confirmed.checked||confirmedCampaign!==form.elements.campaignId.value)throw new Error(t('required'));
   await post(`/api/assets/${a.id}/prepare-ads`,{campaignId:confirmedCampaign,confirmed:true},language);send.querySelector('[role=status]').textContent=t('prepared');
  }catch(e){error(e);button.disabled=false;}};
 };
}
export async function mountCampaignAssetDetail({app,api,language},campaignId){
 const data=await api(`/api/campaigns/${campaignId}`),a=data.advertisingAssets?.[0],card=document.createElement('section');card.className='card ads-asset-selection';
 card.innerHTML=a?advertisingCreativeMarkup(a,language):`<p>${esc(campaignAssetText('empty',language))}</p>`;app.append(card);
}
