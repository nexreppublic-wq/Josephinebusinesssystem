export interface ThemeSelection {mode:"inherit"|"custom";themeId:string|null;brandBrief:string;primaryColor:string;secondaryColor:string;backgroundColor:string;gradient:{colors:string[];angle:number}|null}
export const themePresets:ReadonlyArray<ThemeSelection&{id:string;nameZh:string;nameEn:string;category:string}>;
export function normalizeThemeColor(value:unknown):string;
export function suggestBrandTheme(brief:string):ThemeSelection;
export function officialDefaultTheme():ThemeSelection;
export function themePresentation(selection:ThemeSelection):{background:string;surface:string;foreground:string;muted:string;primary:string;secondary:string;primaryText:string;secondaryText:string;gradient:string;tokens:Record<string,string>};
