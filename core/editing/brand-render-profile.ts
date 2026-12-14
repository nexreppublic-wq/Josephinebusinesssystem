import {createHash} from 'node:crypto';
import {BrandRenderProfileV1Schema,type BrandRenderProfileV1} from '../../schemas/editing/v1/brand-render-profile.schema.js';

export function buildBrandRenderProfile(input:{
  companyName:string;creativePackageId:string;companyBrainProjection?:unknown;deploymentConfigurationRevision?:number;
  logo?:BrandRenderProfileV1['logo'];colors?:Partial<BrandRenderProfileV1['colors']>;
}):BrandRenderProfileV1 {
  const projectionDigest=input.companyBrainProjection===undefined?null:createHash('sha256').update(JSON.stringify(input.companyBrainProjection)).digest('hex');
  const primary=input.colors?.primary??'#1E3A8A';const accent=input.colors?.accent??'#F59E0B';const subtitleAccent=input.colors?.accent??'#78F7D5';
  return BrandRenderProfileV1Schema.parse({contractVersion:'1.0.0',companyName:input.companyName,logo:input.logo??{kind:'NONE',value:null},colors:{primary,secondary:input.colors?.secondary??'#0F172A',accent,text:input.colors?.text??'#FFFFFF',subtitleBackground:input.colors?.subtitleBackground??'#000000'},subtitleStyle:{fontFamily:'Segoe UI',fontSizePx:47,fontWeight:760,textColor:'#FFFFFF',activeTextColor:subtitleAccent,backgroundColor:'#020811',backgroundOpacity:0.82,bottomOffsetPx:250},logoPlacement:input.logo&&input.logo.kind!=='NONE'?'TOP_RIGHT':'NONE',safeZone:{topPx:80,rightPx:64,bottomPx:140,leftPx:64},ctaStyle:{backgroundColor:primary,textColor:'#FFFFFF',accentColor:accent,borderRadiusPx:24},sources:{companyBrainProjectionDigest:projectionDigest,deploymentConfigurationRevision:input.deploymentConfigurationRevision??null,creativePackageId:input.creativePackageId}});
}
