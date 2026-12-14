export interface CompanyLogoOptions { logo?: string; companyName?: string; initial?: string; compact?: boolean; }
export function companyLogoMarkup(options?: CompanyLogoOptions): string;
export function bindCompanyLogoFallbacks(root?: ParentNode): void;
export function mountCompanyLogo(target: Element, options: CompanyLogoOptions): void;
