export const V7_MANIFEST_SHA256:string;
export interface InspectedV7 {schema:number;root:string;recognizedVersion:number;baselineManifestSha256:string;localCore:{path:string;sha256:string}[];protectedRoots:string[];unknownExtensions:string[];conflicts:string[];status:'BLOCKED'|'IDENTIFIED_READ_ONLY';openedDatabases:number;readPrivateProfiles:boolean;licenseAction:string;productionApplyAvailable:boolean}
export function inspectV7Installation(root:string,options?:{manifestSha256?:string;reviewedExtensions?:{path:string;sha256:string}[]}):Promise<InspectedV7>;
export function discoverV7Installations(roots:string[],options?:{manifestSha256?:string}):Promise<{status:string;installations:InspectedV7[];rejected:{root:string;code:string}[]}>;
