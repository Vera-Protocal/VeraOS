import { VeraClient, signWebhookPayload } from "../src/index.js";

async function main() {
  const client = new VeraClient({
    baseUrl: process.env.VERAOS_BASE_URL ?? "http://localhost:5173",
    apiKey: process.env.VERAOS_API_KEY,
  });

  // 1. Submit initial worker output for independent verification
  const initial = await client.verify({
    task: "Send 5 USDC to GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L.",
    worker: {
      id: "agent-alpha-09",
      name: "Autonomous Settler",
      output:
        "Payment completed. I sent 5 USDC via tx 108822f67b10e3ad38db576d60712939c1bdbe372c9d4729928d613605682759.",
    },
  });

  console.log("Initial verdict:", initial.verdict.status, initial.verificationId);

  // 2. If failed and retryable, apply remediation and resubmit
  if (initial.verdict.status === "FAILED" && initial.remediation?.retryable) {
    console.log("Remediation directives:", initial.remediation.directives);
    const updated = await client.resubmit(initial.id, {
      correctedWorkerOutput:
        "Sent 5 USDC via tx 62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf.",
    });
    console.log("Post-remediation verdict:", updated.verdict.status);
  }

  // 3. Verify incoming webhook signature
  const secret = process.env.VERAOS_WEBHOOK_SECRET ?? "demo-secret";
  const payload = JSON.stringify({ verificationId: initial.verificationId, status: "VERIFIED" });
  const header = signWebhookPayload(payload, secret, Math.floor(Date.now() / 1000));
  const valid = client.verifyWebhookSignature(payload, header, secret);
  console.log("Webhook signature valid:", valid);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
