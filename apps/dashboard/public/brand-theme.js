import {themePresentation} from './theme-studio-library.js';
// Presentation only; confirmed student theme is stored outside the Frozen Brain.
const rgb = hex => [1,3,5].map(i => parseInt(hex.slice(i,i+2),16));
const mix = (a,b,amount) => '#' + rgb(a).map((v,i)=>Math.round(v*(1-amount)+rgb(b)[i]*amount).toString(16).padStart(2,'0')).join('');
export function contrast(a,b) {
  const luminance = hex => rgb(hex).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
}
const on = color => contrast(color,'#000000') > contrast(color,'#ffffff') ? '#000000' : '#ffffff';
function legible(color,background,toward) {
  for(let i=0;i<=100;i++){const candidate=mix(color,toward,i/100);if(contrast(candidate,background)>=4.5)return candidate;}
  return toward;
}
export function brandPresentationTokens(identity) {
  const primary=/^#[\da-f]{6}$/i.test(identity.primaryColor)?identity.primaryColor:'#315d62';
  const secondary=/^#[\da-f]{6}$/i.test(identity.secondaryColor)?identity.secondaryColor:primary;
  const dark=legible(primary,'#111722','#ffffff');
  return {
    '--brand-ink':legible(primary,'#ffffff','#000000'),
    '--brand-on-primary':on(primary),'--brand-on-secondary':on(secondary),
    '--brand-sidebar':mix(primary,'#111722',.86),
    '--brand-sidebar-text':'#f4f7fb',
    '--brand-sidebar-accent':legible(primary,mix(primary,'#111722',.86),'#ffffff'),
    '--cmd-orange':dark,'--cmd-teal':legible(secondary,'#111722','#ffffff'),
    '--cmd-on-accent':on(dark),
    '--cmd-surface':mix(primary,'#0d1118',.96),
    '--cmd-surface-raised':mix(primary,'#111722',.94),
    '--brand-focus':legible(primary,'#ffffff','#000000'),
  };
}
export function applyBrandPresentation(root,identity) {
  // Clear only presentation tokens added by a custom theme; persisted config and
  // Brain facts are never changed when previewing or restoring inheritance.
  for(const name of ['--theme-color-scheme','--canvas','--paper','--soft','--ink','--ink-2','--muted','--theme-surface','--theme-text','--theme-muted','--theme-gradient','--cmd-bg','--cmd-text','--cmd-text-secondary','--cmd-text-muted'])root.style.removeProperty(name);
  delete root.dataset.studentTheme;
  for(const [name,value] of Object.entries(brandPresentationTokens(identity)))root.style.setProperty(name,value);
  if(identity.themeStudio?.mode==='custom'){
    for(const [name,value] of Object.entries(themePresentation(identity.themeStudio).tokens))root.style.setProperty(name,value);
    root.dataset.studentTheme='custom';
  }
}
