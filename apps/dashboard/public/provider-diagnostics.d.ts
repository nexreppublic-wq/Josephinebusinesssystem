export function providerFailureText(code:string,language?:string):string;
export function costSourceNotice(language?:string):string;
export function requestDiagnosticText(record:any,language?:string):string;
export function healthMarkup(data:any,options:{language?:string;esc:(value:unknown)=>string;employeeName?:(id:string)=>string}):string;
