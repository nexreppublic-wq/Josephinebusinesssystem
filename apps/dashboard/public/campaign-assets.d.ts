export function campaignAssetText(key:string,language:string):string;
export function eligibleAssetAction(asset:Record<string,any>):boolean;
export function bindApprovedAssetCampaign(context:Record<string,any>,asset:Record<string,any>):Promise<void>;
export function mountCampaignAssetDetail(context:Record<string,any>,campaignId:string):Promise<void>;
