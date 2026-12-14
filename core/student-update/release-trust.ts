import {createHash,createPublicKey} from 'node:crypto';
import {z} from 'zod';
export const ReleaseTrustAnchorSchema=z.object({keyId:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),publicKeyPem:z.string().max(4096),spkiSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export type ReleaseTrustAnchor=z.infer<typeof ReleaseTrustAnchorSchema>;
/** Anchor must be provisioned independently of a downloaded release/catalog.
 * No production anchor or signing private key is shipped by this candidate. */
export function trustedReleasePublicKey(value:ReleaseTrustAnchor){
  const anchor=ReleaseTrustAnchorSchema.parse(value),key=createPublicKey(anchor.publicKeyPem);
  if(key.asymmetricKeyType!=='ed25519'||createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex')!==anchor.spkiSha256)throw new Error('RELEASE_TRUST_ANCHOR_MISMATCH');
  return anchor.publicKeyPem;
}
