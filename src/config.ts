import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  get databaseUrl() {
    return required("DATABASE_URL");
  },
  get jwtSecret() {
    return required("JWT_SECRET");
  },
  corsOrigin: process.env.CORS_ORIGIN ?? "*",
  // Public URL of the web app, used in password reset links. Defaults to the first CORS origin.
  appUrl: (process.env.APP_URL || process.env.CORS_ORIGIN?.split(",")[0]?.trim() || "http://localhost:5173").replace(/\/$/, ""),
  mail: {
    resendApiKey: process.env.RESEND_API_KEY ?? "",
    from: process.env.MAIL_FROM ?? "",
    // Demo/dev only: print the reset link to the console when no mail provider is configured.
    logResetLinks: process.env.DEV_LOG_RESET_LINKS === "true",
    get configured() {
      return Boolean(this.resendApiKey && this.from);
    },
  },
  autoMigrate: process.env.AUTO_MIGRATE !== "false",
  enableCron: process.env.ENABLE_CRON === "true",
  // Chat with a language model. Off unless the keys of the chosen provider are set.
  ai: {
    get provider() {
      return process.env.AI_PROVIDER || "cloudflare";
    },
    get model() {
      return process.env.AI_MODEL ?? "";
    },
    get accountId() {
      return process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
    },
    get token() {
      return process.env.CLOUDFLARE_AI_TOKEN ?? "";
    },
    get configured() {
      return this.provider === "cloudflare" && Boolean(this.accountId && this.token);
    },
  },
  pluggy: {
    clientId: process.env.PLUGGY_CLIENT_ID ?? "",
    clientSecret: process.env.PLUGGY_CLIENT_SECRET ?? "",
    get configured() {
      return Boolean(this.clientId && this.clientSecret);
    },
  },
};
