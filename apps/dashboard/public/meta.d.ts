export function metaText(key:string,language:string):string;
export interface WhatsAppConnectionDiagnostics {
 softwareCore:string;
 configuration:string;
 realChannel:string;
 coexistence:string;
 configuredFields:number;
 requiredFields:number;
}
/** Student cloud: the WhatsApp card reads the private Vault, not environment variables. */
export interface StudentWhatsAppVaultSummary {
 source:"STUDENT_VAULT";
 configuration:string;
 mode:string;
 audience:string;
 running:boolean;
 unavailableCode:string|null;
}
export function metaConnectionMarkup(connection:any,openAIConnection:any,language:string,whatsapp?:WhatsAppConnectionDiagnostics|StudentWhatsAppVaultSummary):string;
export function metaPerformanceMarkup(data:any,employee:string,language:string):string;
export function mountMetaConnections(options:any):Promise<void>;
export function mountMetaPerformance(options:any,employee:string):Promise<void>;
