export function assetText(language:string,key:string):string;
export function assetReviewMarkup(asset:Record<string,any>,language:string):string;
export function assetPreview(asset:Record<string,any>):string;
export function mountAssets(context:Record<string,any>,id?:string|null,filter?:string):Promise<void>;
