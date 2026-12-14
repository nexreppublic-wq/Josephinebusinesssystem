import type { IncomingMessage, ServerResponse } from "node:http";
import { ZodError } from "zod";

import { CustomerDirectory, CustomerError } from "../../core/customers/customer-directory.js";
import type { ApplicationDatabase } from "../../database/database.js";

// Owner-only customer list and CSV import. Errors answer with fixed codes only,
// never with customer data, and nothing here is logged.
// A 2 MB CSV can almost double once JSON-escaped (quotes, newlines).
const bodyLimit = 6_000_000, drainLimit = 20_000_000;

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    // Past the limit, keep reading (and dropping) so the browser receives the 413;
    // a body far beyond it is cut off.
    if (size > drainLimit) { request.destroy(); break; }
    if (size <= bodyLimit) chunks.push(buffer);
  }
  if (size > bodyLimit) throw new CustomerError("IMPORT_FILE_TOO_LARGE", 413);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new CustomerError("REQUEST_JSON_INVALID"); }
}

function send(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

// Error details that may leave the server: codes, counts and line numbers only, never customer data.
const detailKeys = new Set(["matchedBy", "line", "max", "reason", "target", "revision", "skipped"]);
function safeDetails(details: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(details).filter(([key, value]) =>
    detailKeys.has(key) && (typeof value === "number" || (typeof value === "string" && /^[A-Za-z_]{1,40}$/.test(value)))));
}

const idPattern = /^\/api\/customers\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/(update|delete)$/i;

export function customerHttp(database: ApplicationDatabase, ownerAuthorized: (request: IncomingMessage) => boolean) {
  const directory = new CustomerDirectory(database);
  return async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    const path = url.pathname;
    if (path !== "/api/customers" && !path.startsWith("/api/customers/")) return false;
    if (!ownerAuthorized(request)) { send(response, 403, { code: "CUSTOMER_OWNER_REQUIRED" }); return true; }
    try {
      const method = request.method ?? "GET";
      if (method === "GET" && path === "/api/customers") { send(response, 200, await directory.list(Object.fromEntries(url.searchParams))); return true; }
      if (method === "POST" && path === "/api/customers") { send(response, 201, await directory.create(await readBody(request))); return true; }
      if (method === "POST" && path === "/api/customers/settings") { send(response, 200, await directory.updateSettings(await readBody(request))); return true; }
      if (method === "POST" && path === "/api/customers/import/headers") { send(response, 200, await directory.importHeaders(await readBody(request))); return true; }
      if (method === "POST" && path === "/api/customers/import/preview") {
        const { prepared: _prepared, customLabels: _labels, ...preview } = await directory.importPreview(await readBody(request));
        send(response, 200, preview); return true;
      }
      if (method === "POST" && path === "/api/customers/import/commit") { send(response, 200, await directory.importCommit(await readBody(request))); return true; }
      const match = path.match(idPattern);
      if (method === "POST" && match?.[1]) {
        const id = match[1].toLowerCase(), body = await readBody(request);
        send(response, 200, match[2] === "update" ? await directory.update(id, body) : await directory.remove(id, body));
        return true;
      }
      send(response, 404, { code: "CUSTOMER_ROUTE_NOT_FOUND" });
    } catch (error) {
      if (error instanceof CustomerError) send(response, error.status, { code: error.code, ...safeDetails(error.details) });
      else if (error instanceof ZodError) send(response, 400, { code: "CUSTOMER_INPUT_INVALID", fields: [...new Set(error.issues.map(issue => issue.path.join(".")))].slice(0, 20) });
      else send(response, 500, { code: "CUSTOMER_REQUEST_FAILED" });
    }
    return true;
  };
}
