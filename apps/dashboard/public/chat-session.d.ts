type Translate=(key:string,variables?:Record<string,unknown>)=>string;
type Escape=(value?:unknown)=>string;
export function isOpenConversation(conversation:unknown):boolean;
export function newConversationButtonMarkup(helpers:{t:Translate;esc:Escape}):string;
export function conversationLockMarkup(item:unknown,helpers:{t:Translate;esc:Escape}):string;
export function startNewConversation(input:{api:(path:string,options?:{method?:string;body?:string})=>Promise<unknown>;conversation:unknown;storage?:{removeItem(key:string):void}|null;storageKey:string}):Promise<null>;
