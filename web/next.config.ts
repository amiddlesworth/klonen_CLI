import type { NextConfig } from "next";
import { UPLOAD_CSP } from "./src/lib/upload-csp";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Content Security Policy that works with the App Router in dev and prod without per-request nonces:
 * Next inlines its RSC payload and our theme-init script, so scripts need 'unsafe-inline'; dev adds
 * 'unsafe-eval' (React Refresh, dev call stacks) and the HMR websocket. Everything else is locked to
 * this origin: fonts are self-hosted (next/font/local), there are no third-party scripts, images or
 * frames, and no page may be framed (clickjacking on one-click actions such as Close listing).
 */
export function contentSecurityPolicy(dev: boolean = isDev): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", ...(dev ? ["ws:", "wss:"] : [])],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

export const securityHeaders: { key: string; value: string }[] = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy() },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  // NEXT_DIST_DIR=.next-prod (npm run build:prod / start:prod) keeps a production build out of the
  // .next folder that a running `next dev` rewrites (a shared .next made `next start` return 500)
  distDir: process.env.NEXT_DIST_DIR || ".next",
  devIndicators: false,
  // Program logo uploads (lib/actions/programLogo.ts) send a file of up to 1 MB through a server action;
  // the default 1 MB body limit would refuse a file right at the limit once the form fields are added.
  experimental: { serverActions: { bodySizeLimit: "2mb" } },
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Uploaded program logos (app/api/program-logo): an SVG opened on its own may run and load nothing.
      // A later rule overrides the same header key of an earlier one.
      { source: "/api/program-logo/:id", headers: [{ key: "Content-Security-Policy", value: UPLOAD_CSP }] },
    ];
  },
};

export default nextConfig;
