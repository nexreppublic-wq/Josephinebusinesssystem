import {escapeHtml as esc} from './approval-renderers/shared.js';
import {themePresets, normalizeThemeColor, suggestBrandTheme, themePresentation, officialDefaultTheme} from './theme-studio-library.js';

const copy={
  zh:{title:'企业品牌主题',intro:'描述你的品牌，选择主题，再确认保存。预览不会改变已保存的 Dashboard。',
    brief:'品牌颜色与风格',placeholder:'我的品牌颜色是黑色和金色，希望呈现高级黑金风格。',match:'匹配主题',
    search:'搜索主题',presets:'主题库',primary:'主色',secondary:'辅助色',background:'背景色',
    gradient:'渐变',none:'纯色',two:'双色',three:'三色',angle:'渐变方向',stop:'渐变色',
    preview:'Dashboard 实时预览',demo:'示例数据',clients:'客户',pending:'待人工审批',activity:'最近工作',
    note:'文字会自动调整到可读颜色；渐变只用于装饰。',reset:'恢复默认主题',
    inherited:'保存后使用 Company Brain 品牌色。',inherit:'使用 Company Brain 品牌色',restored:'已预览官方黑金默认主题；请人工确认保存。',draft:'尚未保存 · 请勾选下方人工确认，再保存。',
    invalid:'请输入六位 HEX（例如 #D6AF45）或 RGB（例如 rgb(214, 175, 69)）。',matches:'个主题'},
  en:{title:'Company brand theme',intro:'Describe your brand, choose a theme, then confirm and save. Preview leaves your saved Dashboard unchanged.',
    brief:'Brand colors and style',placeholder:'My colors are black and gold. I want a premium black and gold Dashboard.',match:'Match theme',
    search:'Search themes',presets:'Theme library',primary:'Primary',secondary:'Secondary',background:'Background',
    gradient:'Gradient',none:'Solid color',two:'Two colors',three:'Three colors',angle:'Gradient direction',stop:'Gradient color',
    preview:'Live Dashboard preview',demo:'Sample data',clients:'Customers',pending:'Human approvals',activity:'Recent work',
    note:'Text colors adjust for readability. Gradients are decorative.',reset:'Restore default theme',
    inherited:'Saving will use Company Brain brand colors.',inherit:'Use Company Brain brand colors',restored:'Official black-gold default previewed. Confirm and save to apply.',draft:'Unsaved · Check the Human confirmation below, then save.',
    invalid:'Enter six-digit HEX (such as #D6AF45) or RGB (such as rgb(214, 175, 69)).',matches:'themes'},
};
const words=language=>copy[language==='en'?'en':'zh'];
const clean=p=>({mode:p.mode,themeId:p.themeId,brandBrief:p.brandBrief||'',primaryColor:p.primaryColor,
  secondaryColor:p.secondaryColor,backgroundColor:p.backgroundColor,gradient:p.gradient?{colors:[...p.gradient.colors],angle:p.gradient.angle}:null});
export function themeStudioMarkup(identity,language='zh'){
  const w=words(language);
  return `<div class="theme-studio" id="theme-studio"><h3>${esc(w.title)}</h3><p>${esc(w.intro)}</p>
    <label class="setting-field">${esc(w.brief)}<textarea id="theme-brief" rows="3" maxlength="1000" placeholder="${esc(w.placeholder)}">${esc(identity.themeStudio?.brandBrief||'')}</textarea></label>
    <button type="button" class="button ghost" id="theme-match">${esc(w.match)}</button>
    <details class="theme-library" open><summary>${esc(w.presets)} · ${themePresets.length}</summary>
      <label class="setting-field">${esc(w.search)}<input id="theme-search" type="search" autocomplete="off"></label>
      <p id="theme-match-count" class="meta" aria-live="polite"></p><div id="theme-presets" class="theme-presets"></div>
    </details><div class="theme-color-grid">${['primary','secondary','background'].map(key=>`<label class="setting-field">${esc(w[key])}<span class="theme-color-pair"><input type="color" data-theme-picker="${key}Color" aria-label="${esc(w[key])}"><input type="text" data-theme-value="${key}Color" aria-label="${esc(w[key])} HEX / RGB" spellcheck="false" maxlength="40"></span></label>`).join('')}</div>
    <div class="theme-gradient-controls"><label class="setting-field">${esc(w.gradient)}<select id="theme-gradient-count"><option value="0">${esc(w.none)}</option><option value="2">${esc(w.two)}</option><option value="3">${esc(w.three)}</option></select></label>
      <label class="setting-field">${esc(w.angle)}<input id="theme-angle" type="number" min="0" max="360" step="1"></label></div>
    <div id="theme-gradient-stops" class="theme-color-grid"></div>
    <p class="theme-input-error" id="theme-error" role="alert" hidden></p>
    <section id="theme-preview" class="theme-preview" aria-label="${esc(w.preview)}"><header><strong>${esc(identity.companyName||w.preview)}</strong><small>${esc(w.demo)}</small></header><div class="theme-preview-band"></div>
      <div class="theme-preview-stats"><article><small>${esc(w.clients)}</small><strong>24</strong></article><article><small>${esc(w.pending)}</small><strong>3</strong></article></div>
      <div class="theme-preview-activity"><strong>${esc(w.activity)}</strong><p>Sales Consultant · ${esc(w.pending)}</p><button type="button" disabled>${esc(w.preview)}</button></div></section>
    <p class="meta">${esc(w.note)}</p><div class="brain-action-row"><button class="button ghost" id="theme-reset" type="button">${esc(w.reset)}</button><button class="button ghost" id="theme-inherit" type="button">${esc(w.inherit)}</button></div>
    <p id="theme-draft-status" role="status" aria-live="polite"></p></div>`;
}
export function bindThemeStudio(root,identity,language='zh',onChange=()=>{}){
  const w=words(language),studio=root.querySelector('#theme-studio');if(!studio)return {getSelection:()=>undefined};
  const fallback={mode:'inherit',themeId:null,brandBrief:'',primaryColor:identity.inheritedTheme?.primaryColor??identity.primaryColor,secondaryColor:identity.inheritedTheme?.secondaryColor??identity.secondaryColor,
    backgroundColor:identity.inheritedTheme?.backgroundColor??'#F4F7F6',gradient:null};
  let selected=clean(identity.themeStudio??fallback),invalid=new Set();
  const q=selector=>studio.querySelector(selector),all=selector=>[...studio.querySelectorAll(selector)];
  function dirty(){q('#theme-draft-status').textContent=w.draft;onChange();}
  function error(key,hasError){hasError?invalid.add(key):invalid.delete(key);q('#theme-error').hidden=!invalid.size;q('#theme-error').textContent=w.invalid;}
  function paint(){const p=themePresentation(selected),preview=q('#theme-preview');
    for(const [key,value] of Object.entries(p.tokens))preview.style.setProperty(key,value);
    preview.style.setProperty('--preview-primary',p.primary);preview.style.setProperty('--preview-on-primary',p.primaryText);
    q('#theme-gradient-count').value=String(selected.gradient?.colors.length??0);q('#theme-angle').value=String(selected.gradient?.angle??90);
    for(const input of all('[data-theme-value]'))input.value=selected[input.dataset.themeValue];
    for(const input of all('[data-theme-picker]'))input.value=selected[input.dataset.themePicker];
    q('#theme-gradient-stops').innerHTML=(selected.gradient?.colors??[]).map((color,i)=>`<label class="setting-field">${esc(w.stop)} ${i+1}<span class="theme-color-pair"><input type="color" value="${color}" data-stop-picker="${i}" aria-label="${esc(w.stop)} ${i+1}"><input type="text" value="${color}" data-stop-value="${i}" aria-label="${esc(w.stop)} ${i+1} HEX / RGB" maxlength="40"></span></label>`).join('');
    for(const button of all('[data-preset]'))button.setAttribute('aria-pressed',String(button.dataset.preset===selected.themeId));
  }
  function gallery(){const text=q('#theme-search').value.trim().toLowerCase();const list=themePresets.filter(p=>`${p.nameZh} ${p.nameEn} ${p.category}`.toLowerCase().includes(text));
    q('#theme-match-count').textContent=`${list.length} ${w.matches}`;
    q('#theme-presets').innerHTML=list.map(p=>`<button type="button" data-preset="${p.id}" aria-pressed="${p.id===selected.themeId}" style="--preset-background:${p.backgroundColor};--preset-primary:${p.primaryColor};--preset-secondary:${p.secondaryColor}"><span class="theme-preset-swatch"><i></i><i></i></span><span>${esc(language==='en'?p.nameEn:p.nameZh)}</span></button>`).join('');
  }
  function choose(value){selected=clean(value);invalid.clear();error('',false);paint();dirty();}
  q('#theme-match').addEventListener('click',()=>choose(suggestBrandTheme(q('#theme-brief').value)));
  q('#theme-brief').addEventListener('input',dirty);
  q('#theme-search').addEventListener('input',gallery);
  q('#theme-presets').addEventListener('click',event=>{const button=event.target.closest('[data-preset]');if(button)choose({...themePresets.find(p=>p.id===button.dataset.preset),brandBrief:q('#theme-brief').value});});
  q('#theme-reset').addEventListener('click',()=>{choose(officialDefaultTheme());q('#theme-brief').value='';q('#theme-draft-status').textContent=w.restored;});
  q('#theme-inherit').addEventListener('click',()=>{choose(fallback);q('#theme-brief').value='';q('#theme-draft-status').textContent=w.inherited;});
  studio.addEventListener('input',event=>{
    const input=event.target,key=input.dataset.themePicker||input.dataset.themeValue;
    if(!key)return;try{selected[key]=normalizeThemeColor(input.value);selected.mode='custom';selected.themeId=null;error(key,false);
      const matching=q(`[data-theme-picker="${key}"]`);matching.value=selected[key];paint();dirty();}
    catch{error(key,true);input.setAttribute('aria-invalid','true');onChange();}
    if(!invalid.has(key))input.removeAttribute('aria-invalid');
  });
  q('#theme-gradient-count').addEventListener('change',()=>{const count=Number(q('#theme-gradient-count').value);
    selected.mode='custom';selected.themeId=null;selected.gradient=count?{colors:[selected.primaryColor,selected.secondaryColor,selected.backgroundColor].slice(0,count),angle:Number(q('#theme-angle').value)}:null;paint();dirty();});
  q('#theme-angle').addEventListener('input',()=>{const angle=Number(q('#theme-angle').value);if(!Number.isFinite(angle)||angle<0||angle>360){error('angle',true);return;}error('angle',false);if(selected.gradient)selected.gradient.angle=angle;selected.mode='custom';selected.themeId=null;paint();dirty();});
  q('#theme-gradient-stops').addEventListener('change',event=>{const input=event.target,index=input.dataset.stopPicker??input.dataset.stopValue;if(index===undefined)return;
    try{selected.gradient.colors[Number(index)]=normalizeThemeColor(input.value);selected.mode='custom';selected.themeId=null;error(`stop-${index}`,false);paint();dirty();}catch{error(`stop-${index}`,true);onChange();}});
  gallery();paint();
  return {getSelection(){if(invalid.size)throw new Error(w.invalid);selected.brandBrief=q('#theme-brief').value;return clean(selected);}};
}
