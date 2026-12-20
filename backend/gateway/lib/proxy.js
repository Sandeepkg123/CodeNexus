// HTTP proxy helpers built on express-http-proxy.
// Responses stream through unbuffered (no userResDecorator), which the AI
// service's Server-Sent Events depend on.
import proxy from "express-http-proxy";

function onProxyError(target) {
  return (err, res, next) => {
    console.error(`[gateway] proxy to ${target} failed: ${err.code || err.message}`);
    if (res.headersSent) return res.end();
    res.status(502).json({ message: "Service unavailable", code: "UPSTREAM_ERROR" });
  };
}

/** Plain proxy, used for public routes (auth, terminal health). */
export function proxyTo(target, options = {}) {
  return proxy(target, {
    limit: "256kb",
    proxyErrorHandler: onProxyError(target),
    ...options,
  });
}

/**
 * Proxy for protected routes: adds x-user-id from the session.
 * Must be mounted after `protect`.
 */
export function proxyWithHeader(target, options = {}) {
  return proxyTo(target, {
    ...options,
    proxyReqOptDecorator(proxyReqOpts, srcReq) {
      proxyReqOpts.headers["x-user-id"] = String(srcReq.user._id);
      return proxyReqOpts;
    },
  });
}
