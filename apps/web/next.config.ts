import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The engine is shipped as TypeScript source from the workspace.
  transpilePackages: ["@kaos/engine"],
  // The dev badge sits over the TV's bottom-left timer.
  devIndicators: false,
};

export default nextConfig;
