import type { IncomingMessage, ServerResponse } from "node:http";
import { ZodError } from "zod";

import { CompanyBrainEditorError, DashboardCompanyBrainEditor } from "../../core/company-brain/editor/dashboard-company-brain-editor.js";
import { PortableCompanyBrainImportError } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import type { CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { readCompanyBrainJson } from "./company-brain-http.js";

// Owner-only Dashboard edit of the ACTIVE Company Brain. Writes reach the database only through
// the normal Portable import (a new DRAFT); review and activation stay in the existing routes.
function send(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

function failure(error: unknown) {
  if (error instanceof CompanyBrainEditorError) return { status: error.status, body: { code: error.code, ref: error.ref } };
  if (error instanceof PortableCompanyBrainImportError) return { status: 409, body: { code: error.code, ref: error.field ?? null } };
  if (error instanceof ZodError) return { status: 400, body: { code: "INVALID_REQUEST", ref: null } };
  const code = (error as { code?: unknown })?.code;
  if (code === "PACKAGE_TOO_LARGE" || code === "INVALID_JSON") return { status: code === "PACKAGE_TOO_LARGE" ? 413 : 400, body: { code, ref: null } };
  return { status: 409, body: { code: "COMPANY_BRAIN_REQUEST_FAILED", ref: null } };
}

export function companyBrainEditorHttp(database: ApplicationDatabase, authorization: CompanyBrainReviewerAuthorizationPort,
  options: { now?: () => string } = {}) {
  const editor = new DashboardCompanyBrainEditor(database, options);
  return async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    const path = url.pathname;
    if (path !== "/api/company-brain/editor" && !path.startsWith("/api/company-brain/editor/")) return false;
    try {
      if (!await authorization.authorize(request)) { send(response, 401, { code: "UNAUTHORIZED_REVIEWER", ref: null }); return true; }
      if (request.method === "GET" && path === "/api/company-brain/editor") { send(response, 200, await editor.editable()); return true; }
      if (request.method === "POST" && path === "/api/company-brain/editor/preview") { send(response, 200, await editor.preview(await readCompanyBrainJson(request, 1_000_000))); return true; }
      if (request.method === "POST" && path === "/api/company-brain/editor/stage") {
        const { result, changes } = await editor.stage(await readCompanyBrainJson(request, 1_000_000));
        send(response, 201, { outcome: result.outcome, companyBrainVersionId: result.companyBrainVersionId, brainRevision: result.brainRevision,
          packageId: result.packageId, changed: changes.map(change => change.ref) });
        return true;
      }
      send(response, 404, { code: "COMPANY_BRAIN_EDITOR_ROUTE_NOT_FOUND", ref: null });
    } catch (error) {
      const { status, body } = failure(error);
      send(response, status, body);
    }
    return true;
  };
}
