// HTTP proxy helpers built on express-http-proxy.
// Responses stream through unbuffered (no userResDecorator), which the AI
// service's Server-Sent Events depend on.
import proxy from "express-http-proxy";

function onProxyError(target) {
  return (err, res, next) => {
    console.error(`[gateway] proxy to ${target} failed: ${err.code || err.message}`);
    if (res.headersSent) return res.end();
    if (err.type === "entity.too.large" || err.status === 413) {
      return res.status(413).json({ message: "Request body too large" });
    }
    res.status(502).json({ message: "Service unavailable", code: "UPSTREAM_ERROR" });
  };
}

/**
 * Plain proxy, used for public routes (auth, terminal health).
 * `decorate(headers, srcReq)` can add headers to the upstream request.
 */
export function proxyTo(target, { decorate, ...options } = {}) {
  return proxy(target, {
    limit: "256kb",
    proxyErrorHandler: onProxyError(target),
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
