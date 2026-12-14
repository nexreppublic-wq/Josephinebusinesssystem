export function missingInputMarkup(view:any,language:string):string;
export function missingInputText(language:string,key:string):string;
export function missingInputAnswers(form:any,view:any):any;
export function missingInputValidationIssues(answers:any,view:any,language:string):Array<{field:string;code:string;message:string}>;
export function bindMissingInput(options:any):void;
