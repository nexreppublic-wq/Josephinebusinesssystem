import {z} from 'zod';
export const MetaAuthorizationConfigSchema=z.object({appId:z.string().regex(/^\d+$/),appSecret:z.string().min(16),graphVersion:z.string().regex(/^v\d+\.\d+$/),redirectUri:z.url().refine(s=>{const u=new URL(s);return !u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/api/meta/oauth/callback'&&(u.protocol==='https:'||(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)));}),encryptionKey:z.string().regex(/^[A-Za-z0-9+/]{43}=$/).refine(s=>Buffer.from(s,'base64').length===32)}).strict();
export type MetaAuthorizationConfig=z.infer<typeof MetaAuthorizationConfigSchema>;
export function metaAuthorizationConfiguration(environment:Readonly<Record<string,string|undefined>>){
 const names=['META_APP_ID','META_APP_SECRET','META_REDIRECT_URI','META_GRAPH_API_VERSION','META_CREDENTIAL_ENCRYPTION_KEY'] as const;
 const missing=names.filter(name=>!environment[name]?.trim());
 const result=MetaAuthorizationConfigSchema.safeParse({appId:environment.META_APP_ID,appSecret:environment.META_APP_SECRET,redirectUri:environment.META_REDIRECT_URI,graphVersion:environment.META_GRAPH_API_VERSION,encryptionKey:environment.META_CREDENTIAL_ENCRYPTION_KEY});
 return {config:result.success?result.data:null,missing,valid:result.success};
}
