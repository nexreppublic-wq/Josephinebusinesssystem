import type { IncomingMessage, ServerResponse } from "node:http";

import type { OpenAIProviderConnectionService } from "../../core/provider-connection/openai-provider-connection.service.js";

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

async function body(request: IncomingMessage, limit = 2_000): Promise<unknown> {
  let value = "";
  for await (const chunk of request) {
    value += String(chunk);
    if (value.length > limit) throw new Error("INVALID_API_KEY_FORMAT");
  }
  return value ? JSON.parse(value) : {};
}

function localOwner(request: IncomingMessage): boolean {
  const host = (request.headers.host ?? "").split(":")[0];
  return ["localhost", "127.0.0.1"].includes(host ?? "")
    && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "")
    && request.headers["sec-fetch-site"] !== "cross-site";
}

export function openAIProviderHttp(
  service: OpenAIProviderConnectionService,
  ownerAuthorized?: (request: IncomingMessage) => boolean,
) {
  const authorized = (request: IncomingMessage) => ownerAuthorized ? ownerAuthorized(request) : localOwner(request);
  return {
    async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
      if (!url.pathname.startsWith("/api/provider/openai")) return false;
      try {
        if (request.method === "GET" && url.pathname === "/api/provider/openai") {
          json(response, 200, await service.status()); return true;
        }
        if (request.method === "POST" && !authorized(request)) {
          json(response, 401, { code: "OWNER_AUTHORIZATION_REQUIRED", error: "Workspace owner authorization is required." }); return true;
        }
        if (request.method === "POST" && url.pathname === "/api/provider/openai/credential") {
          const input = await body(request) as { apiKey?: unknown };
          json(response, 200, await service.saveCredential(input.apiKey)); return true;
        }
        if (request.method === "POST" && url.pathname === "/api/provider/openai/test") {
          json(response, 200, await service.testConnection()); return true;
        }
        json(response, 404, { error: "Not found" }); return true;
      } catch (error) {
        const code = error instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message)
          ? error.message : "UNKNOWN";
        json(response, code === "INVALID_API_KEY_FORMAT" ? 400 : 409, {
          code,
          error: code === "INVALID_API_KEY_FORMAT"
            ? "Enter a valid OpenAI API key."
            : "OpenAI connection could not be completed safely.",
        });
        return true;
      }
    },
  };
}

