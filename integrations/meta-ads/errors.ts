import type {MetaErrorCode} from '../../schemas/meta/v1/meta.schema.js';
export class MetaBoundaryError extends Error {
 constructor(readonly code:MetaErrorCode){super('Meta read operation could not be completed.');this.name='MetaBoundaryError';}
}
