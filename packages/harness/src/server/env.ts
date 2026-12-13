import "dotenv/config";

export const env = {
  port: Number(process.env.PORT ?? 8787),
  twelveDataKey: process.env.TWELVEDATA_API_KEY ?? "",
  /** Required on /api/agent/* and the MCP server. Empty means agent access is off. */
  apiKey: process.env.API_KEY ?? "",
  symbols: (process.env.SYMBOLS ?? "BTC/USD,EUR/USD").split(",").map((s) => s.trim()).filter(Boolean),
  appUser: process.env.APP_USER ?? "demo",
  appPassword: process.env.APP_PASSWORD ?? "demo1234",
  sessionSecret: process.env.SESSION_SECRET ?? "",
  isProd: process.env.NODE_ENV === "production",
};
