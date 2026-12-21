// HTTP proxy helpers built on express-http-proxy.
// Responses stream through unbuffered (no userResDecorator), which the AI
// service's Server-Sent Events depend on.
import proxy from "express-http-proxy";

/**
 * How long an upstream socket may stay silent before the gateway gives up and
 * answers 504 UPSTREAM_TIMEOUT (default 30 s). It is an idle timeout: a
 * response that keeps sending bytes is never cut. Not used for /api/ai (an
 * agent run streams for minutes) or the terminal WebSocket.
 */
export const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS) || 30_000;

const STARTED_AT = Symbol("proxyStartedAt");

function onProxyError(target, timeoutMs) {
  return (err, res, next) => {
    // express-http-proxy aborts the upstream request on timeout, which surfaces
    // as a plain ECONNRESET. It counts as a timeout when the timeout has passed.
    const startedAt = res.req?.[STARTED_AT];
    const timedOut = timeoutMs > 0 && err?.code === "ECONNRESET" && startedAt && Date.now() - startedAt >= timeoutMs;
    console.error(`[gateway] proxy to ${target} failed: ${timedOut ? `no answer within ${timeoutMs} ms` : err.code || err.message}`);
    if (res.headersSent) return res.end();
    if (err.type === "entity.too.large" || err.status === 413) {
      return res.status(413).json({ message: "Request body too large" });
    }
    if (timedOut) {
      return res.status(504).json({ message: "The service took too long to answer", code: "UPSTREAM_TIMEOUT" });
    }
    res.status(502).json({ message: "Service unavailable", code: "UPSTREAM_ERROR" });
  };
}

/**
 * Plain proxy, used for public routes (auth, terminal health).
 * `decorate(headers, srcReq)` can add headers to the upstream request.
 * `timeout` (ms) defaults to UPSTREAM_TIMEOUT_MS; 0 disables it.
 */
export function proxyTo(target, { decorate, timeout = UPSTREAM_TIMEOUT_MS, ...options } = {}) {
  const handler = proxy(target, {
    limit: "256kb",
    proxyErrorHandler: onProxyError(target, timeout),
    ...(timeout > 0 ? { timeout } : {}),
    ...options,
    proxyReqOptDecorator(proxyReqOpts, srcReq) {
      // The gateway has already read the whole body. Forwarding "Expect: 100-continue"
      // (curl sends it for bodies over 1 MB) makes the upstream send an interim
      // 100 response, which breaks express-http-proxy with ERR_HTTP_HEADERS_SENT.
      delete proxyReqOpts.headers.expect;
      // express-http-proxy sends "Connection: close", but Node's default agent
      // (keepAlive since Node 19) still reuses the socket. Every second request
      // then failed with a bare 400 from the upstream's HTTP parser. Use a
      // fresh connection per proxied request instead.
      proxyReqOpts.agent = false;
      if (decorate) decorate(proxyReqOpts.headers, srcReq);
      return proxyReqOpts;
    },
  });
  return function proxyHandler(req, res, next) {
    req[STARTED_AT] = Date.now();
    return handler(req, res, next);
  };
}

/**
 * Proxy for protected routes: adds x-user-id from the session.
 * Must be mounted after `protect`.
 */
export function proxyWithHeader(target, options = {}) {
  return proxyTo(target, {
    ...options,
    decorate(headers, srcReq) {
      headers["x-user-id"] = String(srcReq.user._id);
    },
  });
}
