export function contrast(first:string,second:string):number;
export type BrandTokens=Record<string,string>&Record<'--brand-on-primary'|'--brand-on-secondary'|'--brand-ink'|'--brand-sidebar'|'--brand-sidebar-accent'|'--cmd-orange'|'--cmd-on-accent',string>;
export function brandPresentationTokens(identity:{primaryColor:string;secondaryColor:string}):BrandTokens;
export function applyBrandPresentation(root:HTMLElement,identity:{primaryColor:string;secondaryColor:string;themeStudio?:import('./theme-studio-library.js').ThemeSelection|null}):void;
