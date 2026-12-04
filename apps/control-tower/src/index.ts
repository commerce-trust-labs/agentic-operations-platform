import { buildServer } from "./server.js";
import { startCustomerDomainService } from "./customer-domain-service/service.js";
import { credentialsFromEnv } from "./basic-auth.js";

const basicAuth = credentialsFromEnv(process.env);

const app = buildServer({
  basicAuth,
  slackBotToken: process.env.SLACK_BOT_TOKEN,
  slackSigningSecret: process.env.SLACK_SIGNING_SECRET,
  slackChannel: process.env.SLACK_CHANNEL,
  slackUserMap: process.env.SLACK_USER_MAP,
  slackCallbackUrl: process.env.SLACK_CALLBACK_URL ?? process.env.NGROK_URL,
  logger: true,
});

const port = Number(process.env.PORT ?? 4000);
app
  .listen({ port, host: "0.0.0.0" })
  .then(async () => {
    app.log.info(`@aop/control-tower listening on :${port}`);
    app.log.info(process.env.SLACK_BOT_TOKEN ? "Slack: enabled" : "Slack: disabled (UI-only) — set SLACK_BOT_TOKEN + SLACK_SIGNING_SECRET to enable");
    app.log.info(basicAuth ? `Access: password required (user "${basicAuth.user}")` : "Access: open — set AOP_DEMO_PASSWORD to require a password");
    // Best-effort: boot the demo customer-profile + wallet services in-process
    // so the flagship "Trigger Profile P1" scenario has a live fault to
    // reproduce without a second terminal. If a standalone `pnpm customer-domain`
    // already owns the ports, this no-ops; the scenario also falls back to the
    // sandbox path if the services are unreachable, so this never blocks boot.
    if (process.env.CUSTOMER_DOMAIN_EMBEDDED !== "false") {
      try {
        const svc = await startCustomerDomainService({ embedded: true });
        app.log.info(svc ? "Customer domain: embedded profile + wallet services live" : "Customer domain: standalone instance already running — reusing it");
      } catch (err) {
        app.log.warn({ err }, "Customer domain: could not start embedded services — scenario will use the sandbox fallback");
      }
    }
  })
  .catch((err: unknown) => {
    if (isAddressInUse(err)) {
      app.log.warn(`Control Tower is already running at http://localhost:${port} — reusing the existing process`);
      process.exit(0);
    }
    app.log.error(err);
    process.exit(1);
  });

function isAddressInUse(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "EADDRINUSE";
}
