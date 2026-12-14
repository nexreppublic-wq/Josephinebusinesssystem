import {extname} from 'node:path';
import type {StoredFileMetadata} from '../../integrations/storage/storage-adapter.js';
const formats:Record<string,{mime:string;kind:'IMAGE'|'VIDEO';limit:number}>={'.jpg':{mime:'image/jpeg',kind:'IMAGE',limit:10*1024**2},'.jpeg':{mime:'image/jpeg',kind:'IMAGE',limit:10*1024**2},'.png':{mime:'image/png',kind:'IMAGE',limit:10*1024**2},'.webp':{mime:'image/webp',kind:'IMAGE',limit:10*1024**2},'.mp4':{mime:'video/mp4',kind:'VIDEO',limit:100*1024**2}};
export function uploadFormat(filename:string,mime:string){
 if(/[\\/\x00-\x1f\x7f]/.test(filename)||filename.includes('..'))throw new Error('Invalid filename.');
 const extension=extname(filename).toLowerCase(),format=formats[extension];if(!format||format.mime!==mime)throw new Error('Unsupported file type or MIME mismatch.');return{...format,extension};
}
export function validateFile(metadata:StoredFileMetadata,mime:string){
 const p=metadata.prefix;if(metadata.byteSize<12)throw new Error('Invalid file content.');
 const valid=mime==='image/jpeg'?p[0]===255&&p[1]===216&&p[2]===255:
 mime==='image/png'?p.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&p.subarray(12,16).toString()==='IHDR':
 mime==='image/webp'?p.subarray(0,4).toString()==='RIFF'&&p.subarray(8,12).toString()==='WEBP':
 mime==='video/mp4'?p.subarray(4,8).toString()==='ftyp'&&p.readUInt32BE(0)>=16&&p.readUInt32BE(0)<=metadata.byteSize:false;
 if(!valid)throw new Error('File content does not match its type.');
 if(mime==='image/png'&&p.length>=24&&p.readUInt32BE(16)*p.readUInt32BE(20)>40_000_000)throw new Error('Image dimensions exceed the limit.');
}
