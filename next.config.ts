import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // business_data.json is read by the ported mock services at runtime on Vercel.
  outputFileTracingIncludes: { "/api/mock/**": ["./attachments/business_data.json"] },
};

export default nextConfig;
