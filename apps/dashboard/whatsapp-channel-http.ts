import type { IncomingMessage, ServerResponse } from "node:http";
import { StringDecoder } from "node:string_decoder";
import { z, ZodError } from "zod";
import { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";
import { WhatsAppChannelError } from "../../integrations/whatsapp-cloud/channel-core.js";
import { ReplyPolicyError } from '../../integrations/whatsapp-cloud/reply-policy.js';

export function whatsappDashboardHttp(channel: WhatsAppDashboardChannelService | undefined,
  ownerAuthorized: ((request: IncomingMessage) => boolean) | undefined) {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    if (!url.pathname.startsWith("/api/sales-channel/")) return false;
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify(body));
    };
    // No loopback bypass for real channel data or sends. Trusted server auth only.
    if (!ownerAuthorized?.(request)) { json(403, { code: "OPERATOR_FORBIDDEN" }); return true; }
    if (!channel) { json(409, { code: "PRODUCTION_CHANNEL_NOT_CONNECTED" }); return true; }
    const actor = { authenticated: true, reference: "authenticated-dashboard-owner", companyId: channel.companyId };
    try {
      if (request.method === "GET" && url.pathname === "/api/sales-channel/inbox") {
        json(200, await channel.inbox(actor)); return true;
      }
      const policyRoute=url.pathname==='/api/sales-channel/reply-policy';
      const reviewRoute=url.pathname.match(/^\/api\/sales-channel\/reply-drafts\/([0-9a-f-]+)\/review$/i);
      if(policyRoute || reviewRoute){
        if(!channel.core.replyPolicy || channel.core.receiveOnly){json(409,{code:'REPLY_POLICY_NOT_ENABLED'});return true;}
        if(policyRoute && request.method==='GET'){json(200,await channel.core.replyPolicy.view(actor));return true;}
        if(request.method!=='POST'){json(405,{code:'METHOD_NOT_ALLOWED'});return true;}
        // Browser commands require an explicit same-origin HTTPS Origin; no missing-Origin bypass.
        if(request.headers['sec-fetch-site']==='cross-site' || !request.headers.origin || new URL(request.headers.origin).protocol!=='https:' || new URL(request.headers.origin).host!==request.headers.host){json(403,{code:'CROSS_ORIGIN_REJECTED'});return true;}
        let bytes=0;const chunks:Buffer[]=[];
        for await(const chunk of request){const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);bytes+=b.length;if(bytes>100_000){json(413,{code:'MESSAGE_TOO_LARGE'});return true;}chunks.push(b);}
        const input:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        json(200,policyRoute?await channel.core.replyPolicy.configure(input,actor):await channel.core.replyPolicy.review(z.string().uuid().parse(reviewRoute![1]),input,actor));return true;
      }
      const match = url.pathname.match(/^\/api\/sales-channel\/conversations\/([0-9a-f-]+)(?:\/(takeover|resume|send|resolve))?$/i);
      if (!match?.[1]) { json(404, { code: "NOT_FOUND" }); return true; }
      const id = z.string().uuid().parse(match[1]);
      if (request.method === "GET" && !match[2]) { json(200, await channel.conversation(id, actor)); return true; }
      if (request.method !== "POST" || !match[2]) { json(405, { code: "METHOD_NOT_ALLOWED" }); return true; }
      let exactOrigin = false;
      try { exactOrigin = Boolean(request.headers.origin && new URL(request.headers.origin).host === request.headers.host); }
      catch { exactOrigin = false; }
      if (request.headers["sec-fetch-site"] === "cross-site" || !exactOrigin) {
        json(403, { code: "CROSS_ORIGIN_REJECTED" }); return true;
      }
      let raw = "", bytes = 0;
      const decoder = new StringDecoder("utf8");
      for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > 20_000) { json(413, { code: "MESSAGE_TOO_LARGE" }); return true; }
        raw += decoder.write(buffer);
      }
      raw += decoder.end();
      const input: unknown = JSON.parse(raw);
      if (match[2] === "send") json(202, await channel.send(id, input, actor));
      else if (match[2] === "resolve") json(200, await channel.resolveHandoff(id, z.object({
        expectedRevision: z.number().int().nonnegative(), signalId: z.string().uuid(), handoffId: z.string().uuid(),
        reason: z.string().trim().min(1).max(500),
      }).strict().parse(input), actor));
      else {
        const command = z.object({ expectedRevision: z.number().int().nonnegative(),
          reason: z.string().trim().min(1).max(500).optional() }).strict().parse(input);
        json(200, match[2] === "takeover" ? await channel.takeover(id, command.expectedRevision, actor)
          : await channel.resume(id, command.expectedRevision, command.reason ?? "DASHBOARD_RESUME_AI", actor));
      }
    } catch (error) {
      const invalid = error instanceof ZodError || error instanceof SyntaxError;
      const code = error instanceof WhatsAppChannelError || error instanceof ReplyPolicyError ? error.code : invalid ? "INVALID_REQUEST" : "CHANNEL_OPERATION_FAILED";
      json(code === "OPERATOR_FORBIDDEN" ? 403 : invalid ? 400 : 409, { code });
    }
    return true;
  };
}
