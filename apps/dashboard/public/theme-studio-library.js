import {contrast} from './brand-theme.js';
const families=[
  ['black-gold','黑金','Black gold','#D6AF45','#B88935','#100E0A','metallic'],
  ['white-gold','白金','White gold','#866415','#CBA84E','#FAF8F1','metallic'],
  ['silver','银色','Silver','#697A8F','#B8C4D0','#0E1520','metallic'],
  ['champagne','香槟金','Champagne','#A4814E','#DFC99B','#F9F5EC','metallic'],
  ['rose-gold','玫瑰金','Rose gold','#A55C61','#DDAA97','#FFF5F1','metallic'],
  ['technology','科技蓝','Technology blue','#246BC5','#43B7BC','#0C1628','technology'],
  ['emerald','翡翠绿','Emerald','#167B5A','#6EBC9F','#F1F8F3','fresh'],
  ['violet','现代紫','Modern violet','#6F4FAD','#BB99D8','#F7F3FC','modern'],
  ['ocean','海洋青','Ocean','#087A8E','#3FB7B2','#EEF8FA','business'],
  ['graphite','商务石墨','Graphite','#455261','#8A9AA8','#F4F6F8','business'],
];
const styles=[['luxury','奢华','Luxury'],['business','商务','Business'],['modern','现代','Modern'],['fresh','清新','Fresh'],
  ['technology','科技','Technology'],['minimal','极简','Minimal'],['studio','工作室','Studio'],['editorial','雅致','Editorial'],
  ['evening','暮色','Evening'],['daylight','日光','Daylight'],['soft','柔和','Soft'],['bold','鲜明','Bold']];
const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const mix=(a,b,ratio)=>'#'+rgb(a).map((v,i)=>Math.round(v*(1-ratio)+rgb(b)[i]*ratio).toString(16).padStart(2,'0')).join('').toUpperCase();
export function normalizeThemeColor(value){
  const text=String(value??'').trim();if(/^#[a-f0-9]{6}$/i.test(text))return text.toUpperCase();
  const match=/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(text);
  if(match&&match.slice(1).every(x=>Number(x)<=255))return '#'+match.slice(1).map(x=>Number(x).toString(16).padStart(2,'0')).join('').toUpperCase();
  throw new Error('THEME_COLOR_INVALID');
}
export const themePresets=Object.freeze(families.flatMap(([family,zh,en,primary,secondary,background,category])=>styles.map(([style,styleZh,styleEn],index)=>Object.freeze({
  id:`${family}-${style}`,nameZh:`${zh} · ${styleZh}`,nameEn:`${en} · ${styleEn}`,category,
  primaryColor:mix(primary,index%2?'#FFFFFF':'#000000',index*.012),secondaryColor:secondary,
  backgroundColor:style==='evening'?'#101319':style==='daylight'?mix(background,'#FFFFFF',.85):background,
  gradient:{colors:family==='black-gold'||category==='metallic'?[primary,mix(primary,'#FFFFFF',.6),secondary]:[primary,secondary],angle:(index*30)%360},
  mode:'custom',themeId:`${family}-${style}`,brandBrief:''
}))));
// Owner-approved V2 screenshot. Return independent data, never a shared mutable preset.
export function officialDefaultTheme(){
  const {mode,themeId,brandBrief,primaryColor,secondaryColor,backgroundColor,gradient}=themePresets.find(p=>p.id==='black-gold-luxury');
  return {mode,themeId,brandBrief,primaryColor,secondaryColor,backgroundColor,gradient:{colors:[...gradient.colors],angle:gradient.angle}};
}
export function suggestBrandTheme(brief){
  const text=String(brief||'').toLowerCase();let family='graphite';
  for(const [key,pattern] of [['black-gold',/黑.*金|black.*gold/],['white-gold',/白金|白.*金|white.*gold|platinum/],['rose-gold',/玫瑰金|rose.*gold/],
    ['champagne',/香槟|champagne/],['silver',/银|silver/],['black-gold',/金|gold/],['technology',/科技|tech|蓝|blue/],['emerald',/绿|green|清新/],['violet',/紫|purple|violet/],['ocean',/海洋|ocean|青/]])if(pattern.test(text)){family=key;break;}
  const style=/高级|奢华|luxur|premium/.test(text)?'luxury':/科技|tech/.test(text)?'technology':/清新|fresh/.test(text)?'fresh':/现代|modern/.test(text)?'modern':'business';
  return {...themePresets.find(t=>t.id===`${family}-${style}`),brandBrief:String(brief||'').slice(0,1000)};
}
export function themePresentation(selection){
  const background=normalizeThemeColor(selection.backgroundColor),primary=normalizeThemeColor(selection.primaryColor),secondary=normalizeThemeColor(selection.secondaryColor);
  const foreground=contrast(background,'#000000')>=contrast(background,'#FFFFFF')?'#000000':'#FFFFFF';
  const surface=mix(background,'#FFFFFF',foreground==='#FFFFFF'?.06:.55);
  const onSurface=contrast(surface,'#000000')>=contrast(surface,'#FFFFFF')?'#000000':'#FFFFFF';
  const muted=mix(onSurface,surface,.30);
  const readable=color=>{
    for(let i=0;i<=100;i++){const c=mix(color,onSurface,i/100);if(contrast(c,surface)>=4.5)return c;}return onSurface;
  };
  const gradient=selection.gradient;const colors=gradient?.colors?.map(normalizeThemeColor)??[];
  if(colors.length&&![2,3].includes(colors.length))throw new Error('THEME_GRADIENT_INVALID');
  const angle=Number(gradient?.angle??0);if(!Number.isFinite(angle)||angle<0||angle>360)throw new Error('THEME_GRADIENT_INVALID');
  const commandPrimary=readable(primary),commandText=contrast(commandPrimary,'#000000')>=contrast(commandPrimary,'#FFFFFF')?'#000000':'#FFFFFF';
  return {background,surface,foreground:onSurface,muted,primary,secondary,primaryText:contrast(primary,'#000000')>=contrast(primary,'#FFFFFF')?'#000000':'#FFFFFF',
    secondaryText:contrast(secondary,'#000000')>=contrast(secondary,'#FFFFFF')?'#000000':'#FFFFFF',
    gradient:colors.length?`linear-gradient(${angle}deg, ${colors.join(', ')})`:primary,
    tokens:{'--theme-color-scheme':foreground==='#FFFFFF'?'dark':'light','--canvas':background,'--paper':surface,'--soft':surface,'--ink':onSurface,'--ink-2':onSurface,'--muted':muted,
      '--theme-surface':surface,'--theme-text':onSurface,'--theme-muted':muted,'--theme-gradient':colors.length?`linear-gradient(${angle}deg, ${colors.join(', ')})`:primary,
      '--cmd-bg':background,'--cmd-surface':surface,'--cmd-surface-raised':surface,'--cmd-text':onSurface,'--cmd-text-secondary':muted,
      '--cmd-text-muted':muted,'--cmd-orange':commandPrimary,'--cmd-on-accent':commandText,'--cmd-teal':readable(secondary),'--brand-ink':readable(primary),'--brand-focus':readable(primary)}};
}
