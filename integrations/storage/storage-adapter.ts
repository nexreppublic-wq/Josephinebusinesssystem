export interface StoredFileMetadata { byteSize:number; checksumSha256:string; prefix:Buffer; }
export interface StorageAdapter {
 readonly name:string;
 put(key:string,body:AsyncIterable<Uint8Array>,limit:number,validate:(metadata:StoredFileMetadata)=>void):Promise<StoredFileMetadata>;
 retrieve(key:string,range?:{start:number;end:number}):AsyncIterable<Uint8Array>;
 exists(key:string):Promise<boolean>;
 metadata(key:string):Promise<{byteSize:number}>;
 archive(key:string):Promise<void>;
}
// Production adapters implement this same boundary. Access is authorized by the
// application before requesting a private stream or a short-lived signed URL.
export interface PrivateObjectStorageAdapter extends StorageAdapter {
 controlledAccessUrl?(key:string,expiresInSeconds:number):Promise<string>;
}
