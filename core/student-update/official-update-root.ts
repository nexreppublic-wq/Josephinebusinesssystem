import type {ReleaseTrustAnchor} from './release-trust.js';
/** Public release provisioning boundary. The isolated candidate intentionally
 * ships no production identity. Owner-approved public root is supplied at the
 * formal release build; no private key ever belongs in Student code. */
export const OFFICIAL_UPDATE_ROOT:ReleaseTrustAnchor|null=null;
