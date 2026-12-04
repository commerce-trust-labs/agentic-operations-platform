import { startCustomerDomainService } from "./service.js";

// Standalone entrypoint: `pnpm customer-domain`. Runs the demo customer-profile
// and wallet services with logging. The Control Tower can also boot these
// embedded (see server.ts) so the flagship scenario works without this process.
await startCustomerDomainService({ logger: true });
