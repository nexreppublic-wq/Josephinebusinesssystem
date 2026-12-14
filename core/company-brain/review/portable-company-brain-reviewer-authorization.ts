export type AuthorizedCompanyBrainReviewer = {
  workspaceId: string;
  reviewerId: string;
  authority: "WORKSPACE_OWNER";
};

/**
 * The credential remains opaque to Company Brain. Only the deployment's
 * authentication boundary may exchange it for an authorized reviewer.
 */
export interface CompanyBrainReviewerAuthorizationPort {
  authorize(credential: unknown): Promise<AuthorizedCompanyBrainReviewer | null>;
}
