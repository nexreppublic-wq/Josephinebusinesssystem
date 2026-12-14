import {verify} from 'node:crypto';
import {z} from 'zod';
import {ReleaseTrustAnchorSchema,trustedReleasePublicKey,type ReleaseTrustAnchor} from './release-trust.js';
import {verifyOfficialRelease,type OfficialRelease} from './release-lifecycle.js';

const Policy=z.object({schema:z.literal(1),channel:z.literal('student-stable'),sequence:z.number().int().positive(),
  notBefore:z.string().datetime(),expiresAt:z.string().datetime(),minimumVersion:z.number().int().positive(),
  signers:z.array(ReleaseTrustAnchorSchema).min(1),revokedKeyIds:z.array(z.string())}).strict();
export type ReleaseAuthorityPolicy=z.infer<typeof Policy>;
/** Public-only chain: provision root out-of-band; root authenticates a bounded,
 * sequenced signer policy; the selected signer authenticates the exact manifest.
 * Caller must persist trusted policy/version floors outside downloaded payloads.
 * No key generation, production root provisioning or activation is implemented. */
export function verifyReleaseAuthority(input:{root:ReleaseTrustAnchor;policy:ReleaseAuthorityPolicy;policySignature:string;
  keyId:string;release:OfficialRelease;signature:string;trustedPolicyFloor:number;trustedVersionFloor:number;now:string}){
  const root=trustedReleasePublicKey(input.root),p=Policy.parse(input.policy),now=Date.parse(input.now);
  if(!Number.isFinite(now)||Date.parse(p.notBefore)>now||Date.parse(p.expiresAt)<=now)throw new Error('RELEASE_POLICY_EXPIRED_OR_EARLY');
  if(!verify(null,Buffer.from(JSON.stringify(p)),root,Buffer.from(input.policySignature,'base64')))throw new Error('RELEASE_POLICY_SIGNATURE_INVALID');
  if(!Number.isSafeInteger(input.trustedPolicyFloor)||!Number.isSafeInteger(input.trustedVersionFloor)||input.trustedPolicyFloor<1||input.trustedVersionFloor<1
    ||p.sequence<input.trustedPolicyFloor||input.release.version<Math.max(p.minimumVersion,input.trustedVersionFloor))throw new Error('RELEASE_ROLLBACK_FORBIDDEN');
  if(new Set(p.signers.map(s=>s.keyId)).size!==p.signers.length)throw new Error('RELEASE_SIGNER_DUPLICATE');
  const signer=p.signers.find(s=>s.keyId===input.keyId);
  if(!signer||p.revokedKeyIds.includes(input.keyId))throw new Error('RELEASE_SIGNER_NOT_AUTHORIZED');
  verifyOfficialRelease(input.release,input.signature,trustedReleasePublicKey(signer));
  return {signer,policySequence:p.sequence,version:input.release.version,productionRootProvisioned:false as const};
}
