import type { IncomingMessage } from "node:http";

import type { ApplicationDatabase } from "../../database/database.js";
import type {
  AuthorizedCompanyBrainReviewer,
  CompanyBrainReviewerAuthorizationPort,
} from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";

import type { PreviewOwnerAuth } from "./preview-owner-auth.js";

function isIncomingMessage(value: unknown): value is IncomingMessage {
  return typeof value === "object" && value !== null && "headers" in value && "method" in value;
}

/** Uses the authenticated Preview Owner session; no caller-supplied reviewer ID is accepted. */
export class PreviewOwnerCompanyBrainReviewerAuthorization
implements CompanyBrainReviewerAuthorizationPort {
  constructor(
    readonly database: ApplicationDatabase,
    readonly ownerAuth: PreviewOwnerAuth,
  ) {}

  async authorize(credential: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    if (!isIncomingMessage(credential) || !this.ownerAuth.authorized(credential)) return null;
    const workspace = await this.database.query<{ id: string }>(
      "SELECT id FROM meta_workspaces WHERE deployment_default=true",
    );
    const workspaceId = workspace.rows[0]?.id;
    if (!workspaceId) return null;
    return {
      workspaceId,
      reviewerId: this.ownerAuth.config.username,
      authority: "WORKSPACE_OWNER",
    };
  }
}

/** Adapts the Dashboard's already-established request authentication boundary. */
export class RequestCompanyBrainReviewerAuthorization
implements CompanyBrainReviewerAuthorizationPort {
  constructor(
    readonly database: ApplicationDatabase,
    readonly requestAuthorized: (request: IncomingMessage) => boolean,
    readonly reviewerId: string,
  ) {}

  async authorize(credential: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    if (!isIncomingMessage(credential) || !this.requestAuthorized(credential) || !this.reviewerId.trim()) return null;
    const workspace = await this.database.query<{ id: string }>(
      "SELECT id FROM meta_workspaces WHERE deployment_default=true",
    );
    const workspaceId = workspace.rows[0]?.id;
    return workspaceId
      ? { workspaceId, reviewerId: this.reviewerId, authority: "WORKSPACE_OWNER" }
      : null;
  }
}
