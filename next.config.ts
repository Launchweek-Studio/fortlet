import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Agent SDK launches its own bundled program, so it must stay a plain Node package.
  serverExternalPackages: ["@anthropic-ai/claude-agent-sdk"],
  // Attached files arrive in one request. Without this, anything past 10 MB would be cut off on the way in.
  experimental: { proxyClientMaxBodySize: "60mb" },
  // Pictures load only from this app. An answer can be steered by a web page or a file Claude has read, and a picture's
  // address could then carry private text to another website the moment the answer is shown. Looking up the names of
  // linked websites ahead of a click is off for the same reason.
  // frame-ancestors: no other website may show Fortlet inside itself. It could hide it there and steer the user's clicks, to Approve for example.
  headers: () => [{
    source: "/:path*",
    headers: [{ key: "Content-Security-Policy", value: "img-src 'self' blob: data:; frame-ancestors 'none'" }, { key: "X-DNS-Prefetch-Control", value: "off" }],
  }],
  devIndicators: false, // the idle Next.js badge covered the message box on phones; errors still show
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
