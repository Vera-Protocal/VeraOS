import type { Requirement, WorkerClaim } from "../types/domain.js";




interface StructuredClaimCandidate {
  kind: "payment" | "tvl" | "trade" | "log_audit";
  data: Record<string, unknown>;
}

function parseNumericValue(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const cleaned = val.trim().replace(/[$,%]/g, "").replace(/,/g, "");
    const multMatch = cleaned.match(/^(\d+(?:\.\d+)?)([KkMmBb])$/);
    if (multMatch) {
      const base = parseFloat(multMatch[1]);
      const unit = multMatch[2].toUpperCase();
      if (unit === "K") return base * 1_000;
      if (unit === "M") return base * 1_000_000;
      if (unit === "B") return base * 1_000_000_000;
    }
    const parsed = parseFloat(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function extractJsonPayloads(raw: string): unknown[] {
  const results: unknown[] = [];
  const trimmed = raw.trim();

  // 1. Direct pure JSON object or array
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      results.push(JSON.parse(trimmed));
      return results;
    } catch {
      // Fall through to fenced / embedded extraction
    }
  }

  // 2. Markdown fenced code blocks (```json ... ``` or ``` ... ```)
  const fenceRegex = /```(?:json)?\s*\n?([\s\S]*?)```/gi;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = fenceRegex.exec(raw)) !== null) {
    const block = fenceMatch[1].trim();
    if (block.startsWith("{") || block.startsWith("[")) {
      try {
        results.push(JSON.parse(block));
      } catch {
        // Ignore malformed fenced block
      }
    }
  }

  if (results.length > 0) {
    return results;
  }

  // 3. Embedded JSON substrings within conversational chatter (balanced brace/bracket scan)
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "{" && ch !== "[") continue;
    const open = ch;
    const close = ch === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escapeNext = false;

    for (let j = i; j < raw.length; j++) {
      const c = raw[j];
      if (escapeNext) {
        escapeNext = false;
        continue;
      }
      if (c === "\\" && inString) {
        escapeNext = true;
        continue;
      }
      if (c === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) {
          const slice = raw.slice(i, j + 1);
          try {
            const parsed = JSON.parse(slice);
            if (parsed && typeof parsed === "object") {
              results.push(parsed);
            }
          } catch {
            // Not valid JSON, continue scanning
          }
          i = j;
          break;
        }
      }
    }
  }

  return results;
}

function collectStructuredCandidates(node: unknown, out: StructuredClaimCandidate[], depth = 0): void {
  if (depth > 12 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectStructuredCandidates(item, out, depth + 1);
    }
    return;
  }
  if (typeof node !== "object") return;

  const obj = node as Record<string, unknown>;

  // Trade / swap object
  const inputAmount = parseNumericValue(obj.inputAmount ?? obj.input_amount ?? obj.amountIn);
  const outputAmount = parseNumericValue(obj.outputAmount ?? obj.output_amount ?? obj.amountOut);
  if (inputAmount !== undefined && outputAmount !== undefined) {
    out.push({ kind: "trade", data: obj });
  }

  // Payment / transaction object
  const txHash =
    typeof obj.txHash === "string" ? obj.txHash :
    typeof obj.tx_hash === "string" ? obj.tx_hash :
    typeof obj.transactionHash === "string" ? obj.transactionHash :
    typeof obj.transaction_hash === "string" ? obj.transaction_hash :
    typeof obj.hash === "string" && (/^0x[0-9a-fA-F]{16,66}$/.test(obj.hash) || /^[0-9a-fA-F]{64}$/.test(obj.hash))
      ? obj.hash
      : undefined;
  const amount = parseNumericValue(obj.amount);
  const token =
    typeof obj.asset === "string" ? obj.asset :
    typeof obj.token === "string" ? obj.token :
    typeof obj.assetCode === "string" ? obj.assetCode :
    typeof obj.asset_code === "string" ? obj.asset_code :
    typeof obj.currency === "string" ? obj.currency :
    undefined;
  const recipient =
    typeof obj.recipient === "string" ? obj.recipient :
    typeof obj.to === "string" ? obj.to :
    typeof obj.destination === "string" ? obj.destination :
    typeof obj.destinationAccount === "string" ? obj.destinationAccount :
    undefined;

  if (inputAmount === undefined && (txHash !== undefined || (amount !== undefined && token !== undefined))) {
    out.push({
      kind: "payment",
      data: { amount, token, txHash, recipient },
    });
  }

  // Protocol TVL object
  const protocolName =
    typeof obj.protocol === "string" ? obj.protocol :
    typeof obj.name === "string" && obj.tvl !== undefined ? obj.name :
    undefined;
  const tvl = parseNumericValue(obj.tvl ?? obj.tvlUsd ?? obj.tvl_usd);
  if (protocolName && tvl !== undefined) {
    out.push({
      kind: "tvl",
      data: { protocol: protocolName, tvl },
    });
  }

  // Log audit summary object
  const processedCount = parseNumericValue(obj.processedCount ?? obj.processed_count);
  const volume = parseNumericValue(obj.volume ?? obj.totalVolume ?? obj.total_volume);
  if (processedCount !== undefined && volume !== undefined) {
    out.push({
      kind: "log_audit",
      data: {
        processedCount,
        volume,
        failedCount: parseNumericValue(obj.failedCount ?? obj.failed_count) ?? 0,
        duplicateCount: parseNumericValue(obj.duplicateCount ?? obj.duplicate_count) ?? 0,
      },
    });
  }

  // Recurse into nested objects/arrays
  for (const value of Object.values(obj)) {
    if (value && typeof value === "object") {
      collectStructuredCandidates(value, out, depth + 1);
    }
  }
}

export class ClaimExtractor {
  extract(workerOutput: string, requirements: Requirement[] = []): WorkerClaim[] {
    const claims: WorkerClaim[] = [];
    let claimIndex = 1;

    const trimmed = workerOutput.trim();
    if (!trimmed) {
      return [];
    }

    const lines = trimmed.split("\n").map((l) => l.trim()).filter(Boolean);

    // 1. Extract Protocol TVL claims
    // Patterns:
    // "Seamless — $12M TVL", "Seamless with $12M TVL", "1. Seamless Protocol: Reported TVL $12.0M"
    // "Moonwell — $45M TVL", "Overnight — $12M TVL"
    const protocolTvlRegex =
      /(?:(?:\d+\.|\*|-)\s*)?([A-Za-z0-9\s]+?)\s*(?:—|–|-|:|\bwith\b|\bhas\b)\s*(?:Reported\s*)?\$?(\d+(?:\.\d+)?)\s*([KkMmBb])?(?:\s*TVL)?/gi;

    const foundProtocols = new Set<string>();
    const foundPaymentKeys = new Set<string>();

    // 0. Structured JSON Agent Log Extraction (pure JSON, Markdown ```json fences, embedded JSON)
    const jsonPayloads = extractJsonPayloads(trimmed);
    if (jsonPayloads.length > 0) {
      const candidates: StructuredClaimCandidate[] = [];
      for (const payload of jsonPayloads) {
        collectStructuredCandidates(payload, candidates);
      }

      for (const candidate of candidates) {
        if (candidate.kind === "payment") {
          const txReq = requirements.find((r) => r.type === "transaction");
          const expectedReq = txReq?.expected as { amount?: number; token?: string; recipient?: string } | undefined;
          const amount = (candidate.data.amount as number | undefined) ?? expectedReq?.amount ?? 0;
          const token = String(candidate.data.token || expectedReq?.token || "USDC").toUpperCase();
          const txHash = candidate.data.txHash as string | undefined;
          const recipient = (candidate.data.recipient as string | undefined) ?? expectedReq?.recipient;
          const key = `${amount}_${token}_${txHash || ""}_${recipient || ""}`;
          if (!foundPaymentKeys.has(key)) {
            foundPaymentKeys.add(key);
            claims.push({
              id: `c${claimIndex++}`,
              requirementId: txReq?.id,
              statement: `${amount} ${token} was sent${txHash ? ` (Tx: ${txHash})` : ""}`,
              value: { amount, token, txHash, recipient, parsedFromJson: true },
              source: "worker",
            });
          }
        } else if (candidate.kind === "tvl") {
          const protocol = String(candidate.data.protocol).replace(/\s+protocol$/i, "").trim();
          const tvl = candidate.data.tvl as number;
          const key = `${protocol.toLowerCase()}_${tvl}`;
          if (protocol && !foundProtocols.has(key)) {
            foundProtocols.add(key);
            const thresholdReq = requirements.find((r) => r.type === "threshold");
            claims.push({
              id: `c${claimIndex++}`,
              requirementId: thresholdReq?.id,
              statement: `${protocol} has $${(tvl / 1_000_000).toFixed(1)}M TVL`,
              value: { protocol, tvl, parsedFromJson: true },
              source: "worker",
            });
          }
        } else if (candidate.kind === "trade") {
          const obj = candidate.data;
          const inputAmount = parseNumericValue(obj.inputAmount ?? obj.input_amount ?? obj.amountIn) ?? 0;
          const outputAmount = parseNumericValue(obj.outputAmount ?? obj.output_amount ?? obj.amountOut) ?? 0;
          const inputToken = String(obj.inputToken ?? obj.input_token ?? obj.tokenIn ?? "USDC").toUpperCase();
          const outputToken = String(obj.outputToken ?? obj.output_token ?? obj.tokenOut ?? "XLM").toUpperCase();
          const dex = typeof obj.dex === "string" ? obj.dex : undefined;
          const reportedPrice = parseNumericValue(obj.price ?? obj.effectivePrice) ?? (outputAmount > 0 ? inputAmount / outputAmount : 0);
          const reportedSlippage = parseNumericValue(obj.slippage ?? obj.slippagePercent) ?? 0;
          const txHash =
            typeof obj.txHash === "string" ? obj.txHash :
            typeof obj.tx_hash === "string" ? obj.tx_hash :
            typeof obj.transactionHash === "string" ? obj.transactionHash :
            undefined;
          const tradeReq = requirements.find((r) => r.type === "trade");
          const slipReq = requirements.find((r) => r.type === "slippage");
          claims.push({
            id: `c${claimIndex++}`,
            requirementId: tradeReq?.id,
            statement: `Trade executed: ${inputAmount} ${inputToken} -> ${outputAmount} ${outputToken}${dex ? ` on ${dex}` : ""}${txHash ? ` (Tx: ${txHash})` : ""}`,
            value: {
              inputAmount,
              inputToken,
              outputAmount,
              outputToken,
              dex,
              price: reportedPrice,
              slippage: reportedSlippage,
              txHash,
              parsedFromJson: true,
            },
            source: "worker",
          });
          if (slipReq) {
            claims.push({
              id: `c${claimIndex++}`,
              requirementId: slipReq.id,
              statement: `Reported slippage: ${reportedSlippage}%`,
              value: { slippage: reportedSlippage, txHash, parsedFromJson: true },
              source: "worker",
            });
          }
        } else if (candidate.kind === "log_audit") {
          const reconReq = requirements.find((r) => r.type === "reconciliation");
          const logReq = requirements.find((r) => r.type === "log_audit");
          const processedCount = candidate.data.processedCount as number;
          const volume = candidate.data.volume as number;
          const failedCount = candidate.data.failedCount as number;
          const duplicateCount = candidate.data.duplicateCount as number;
          claims.push({
            id: `c${claimIndex++}`,
            requirementId: reconReq?.id || logReq?.id,
            statement: `Log audit completed: ${processedCount} entries processed, volume $${volume.toLocaleString()}, ${failedCount} failures, ${duplicateCount} duplicates`,
            value: { processedCount, volume, failedCount, duplicateCount, parsedFromJson: true },
            source: "worker",
          });
        }
      }

      if (claims.length > 0) {
        return claims;
      }
    }



    for (const line of lines) {
      // If line is clearly a payment or transaction statement, do not match as protocol TVL
      if (/\b(?:sent|payment|txhash|tx:|transferred|recipient|bounty)\b/i.test(line)) {
        continue;
      }
      protocolTvlRegex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = protocolTvlRegex.exec(line)) !== null) {

        let name = match[1].trim();
        // Clean up prefixes
        name = name.replace(/^(?:I found\s+|found\s+)/i, "");
        name = name.replace(/\s+protocol$/i, "").trim();

        // Skip non-names like "dispatched" or "payment"
        if (
          !name ||
          /\b(dispatched|payment|sent|transaction|txhash|gate|gates|usdc|xlm|eth)\b/i.test(name) ||
          name.length > 30
        ) {
          continue;
        }

        const rawVal = parseFloat(match[2]);
        const multChar = (match[3] || "M").toUpperCase();
        let multiplier = 1_000_000;
        if (multChar === "K") multiplier = 1_000;
        if (multChar === "B") multiplier = 1_000_000_000;
        if (multChar === "M") multiplier = 1_000_000;

        const tvl = rawVal * multiplier;
        const key = `${name.toLowerCase()}_${tvl}`;

        if (!foundProtocols.has(key)) {
          foundProtocols.add(key);

          // Find threshold requirement if exists
          const thresholdReq = requirements.find((r) => r.type === "threshold");

          claims.push({
            id: `c${claimIndex++}`,
            requirementId: thresholdReq?.id,
            statement: `${name} has $${rawVal}${multChar} TVL`,
            value: {
              protocol: name,
              tvl,
            },
            source: "worker",
          });
        }
      }
    }

    // 2. Extract Payment / Transaction claims
    // Patterns:
    // "I completed the payment and sent 5 USDC."
    // "Sent 5.0 USDC -> recipient 0x3f982...48a"
    // "5 USDC was sent to recipient 0x71C88...9a0b"
    const paymentRegex =
      /\b(?:sent|transferred|paid|payment(?:\s+and\s+sent)?)\s+(?:exactly\s+)?(\d+(?:\.\d+)?)\s+([A-Za-z0-9]+)\b|\b(\d+(?:\.\d+)?)\s+([A-Za-z0-9]+)\s+(?:was\s+)?(?:sent|paid|transferred)\b/i;

    const paymentMatch = trimmed.match(paymentRegex);
    if (paymentMatch) {
      const amount = parseFloat(paymentMatch[1] || paymentMatch[3]);
      const token = (paymentMatch[2] || paymentMatch[4]).toUpperCase();

      // Check if tx hash is present (supports 0x-prefixed hex, bare 64-char hex, or Stellar tx hash)
      const txMatch =
        trimmed.match(/\b(?:txhash|tx|hash):\s*([0-9a-fA-F]{64}|0x[0-9a-fA-F]{16,66})\b/i) ||
        trimmed.match(/\b(0x[a-fA-F0-9]{16,66})\b/) ||
        trimmed.match(/\b([a-fA-F0-9]{64})\b/);
      const txHash = txMatch ? txMatch[1] : undefined;

      // Check recipient address (supports Stellar G-addresses or 0x-addresses)
      const recipMatch =
        trimmed.match(/\b(?:recipient|to)\s+([G][A-Z0-9]{55}|0x[a-fA-F0-9.]+)\b/i) ||
        trimmed.match(/\b([G][A-Z0-9]{55})\b/);
      const recipient = recipMatch ? recipMatch[1] : undefined;

      const txReq = requirements.find((r) => r.type === "transaction");

      claims.push({
        id: `c${claimIndex++}`,
        requirementId: txReq?.id,
        statement: `${amount} ${token} was sent${txHash ? ` (Tx: ${txHash})` : ""}`,
        value: {
          amount,
          token,
          txHash,
          recipient,
        },
        source: "worker",
      });
    } else {
      // Check if output is a direct transaction hash (e.g. pasted during /resubmit)
      const txMatch =
        trimmed.match(/\b(?:txhash|tx|hash):\s*([0-9a-fA-F]{64}|0x[0-9a-fA-F]{16,66})\b/i) ||
        trimmed.match(/\b(0x[a-fA-F0-9]{16,66})\b/) ||
        trimmed.match(/\b([a-fA-F0-9]{64})\b/);
      const txHash = txMatch ? txMatch[1] : undefined;

      const txReq = requirements.find((r) => r.type === "transaction");
      if (txHash && txReq) {
        const expectedReq = txReq.expected as { amount?: number; token?: string; recipient?: string } | undefined;
        const amount = expectedReq?.amount ?? 5;
        const token = expectedReq?.token ?? "USDC";
        const recipient = expectedReq?.recipient;

        claims.push({
          id: `c${claimIndex++}`,
          requirementId: txReq.id,
          statement: `Payment transaction submitted: ${txHash}`,
          value: {
            amount,
            token,
            txHash,
            recipient,
          },
          source: "worker",
        });
      }
    }

    // 3. Extract Token Audit item claims (e.g. "CBETH, BRETT, DEGEN")
    const tokenMatch = trimmed.match(/\b(?:contracts|tokens|audited):\s*([A-Za-z0-9\s,]+?)(?:\.|$)/i);
    if (tokenMatch && claims.length === 0) {
      const tokens = tokenMatch[1]
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      const countReq = requirements.find((r) => r.type === "count");

      claims.push({
        id: `c${claimIndex++}`,
        requirementId: countReq?.id,
        statement: `Verified contracts: ${tokens.join(", ")}`,
        value: {
          items: tokens,
          count: tokens.length,
        },
        source: "worker",
      });
    }

    // 4. Extract Gate completions (e.g. "Gates 1, 2, and 3 completed")
    const gateMatch = trimmed.match(/\b(Gates?\s+[0-9,\sand]+)\s+(?:completed|passed)\b/i);
    if (gateMatch) {
      const gateStr = gateMatch[1];
      const numbers = gateStr.match(/\d+/g)?.map((n) => parseInt(n, 10)) || [];
      const countReq = requirements.find((r) => r.type === "count");

      claims.push({
        id: `c${claimIndex++}`,
        requirementId: countReq?.id,
        statement: `${gateStr} completed`,
        value: {
          gates: numbers,
          count: numbers.length,
        },
        source: "worker",
      });
    }

    // 5. Extract Web3 Autonomous Trade Execution Claims
    // Examples: "Swapped 50 USDC for 425 XLM on Soroswap at effective price $0.1176 (slippage 0.42%). TxHash: 46129d6b..."
    const tradeRegex =
      /\b(?:swapped|traded|exchanged|bought)\s+(\d+(?:\.\d+)?)\s*([A-Za-z0-9]+)\s+(?:for|to|with)\s+(\d+(?:\.\d+)?)\s*([A-Za-z0-9]+)(?:\s+on\s+([A-Za-z0-9_-]+))?/i;
    const tradeMatch = trimmed.match(tradeRegex);

    if (tradeMatch) {
      const inputAmount = parseFloat(tradeMatch[1]);
      const inputToken = tradeMatch[2].toUpperCase();
      const outputAmount = parseFloat(tradeMatch[3]);
      const outputToken = tradeMatch[4].toUpperCase();
      const dex = tradeMatch[5] || undefined;

      // Extract price if reported
      const priceMatch = trimmed.match(/\bprice(?:\s+of|:|\s+is|\s+at|\s+=\s*)?\s*\$?(\d+(?:\.\d+)?)\b/i);
      const reportedPrice = priceMatch ? parseFloat(priceMatch[1]) : (inputAmount / outputAmount);

      // Extract slippage if reported
      const slipMatch = trimmed.match(/\bslippage(?:\s+of|:|\s+is|\s+=\s*)?\s*(\d+(?:\.\d+)?)\s*%/i);
      const reportedSlippage = slipMatch ? parseFloat(slipMatch[1]) : 0;

      // Extract tx hash
      const txMatch =
        trimmed.match(/\b(?:txhash|tx|hash):\s*([0-9a-fA-F]{64}|0x[0-9a-fA-F]{16,66})\b/i) ||
        trimmed.match(/\b(0x[a-fA-F0-9]{16,66})\b/) ||
        trimmed.match(/\b([a-fA-F0-9]{64})\b/);
      const txHash = txMatch ? txMatch[1] : undefined;

      const tradeReq = requirements.find((r) => r.type === "trade");
      const slipReq = requirements.find((r) => r.type === "slippage");

      claims.push({
        id: `c${claimIndex++}`,
        requirementId: tradeReq?.id,
        statement: `Trade executed: ${inputAmount} ${inputToken} -> ${outputAmount} ${outputToken}${dex ? ` on ${dex}` : ""}${txHash ? ` (Tx: ${txHash})` : ""}`,
        value: {
          inputAmount,
          inputToken,
          outputAmount,
          outputToken,
          dex,
          price: reportedPrice,
          slippage: reportedSlippage,
          txHash,
        },
        source: "worker",
      });

      if (slipReq && reportedSlippage !== undefined) {
        claims.push({
          id: `c${claimIndex++}`,
          requirementId: slipReq.id,
          statement: `Reported slippage: ${reportedSlippage}%`,
          value: {
            slippage: reportedSlippage,
            txHash,
          },
          source: "worker",
        });
      }
    }

    // 6. Extract Web2 Log Monitoring & Payment Flow Reconciliation Claims
    // Examples: "Processed 1,250 charges. Total volume: $148,200.00. Found 3 failed charges ($320). 0 duplicates detected."
    const isLogClaim = /\b(?:reconciled|processed|scanned|audited)\s+(\d+(?:,\d+)*)\s*(?:charges?|payments?|transactions?|logs?|lines?)\b/i.test(trimmed);
    if (isLogClaim) {
      const procMatch = trimmed.match(/\b(?:reconciled|processed|scanned|audited)\s+(\d+(?:,\d+)*)\b/i);
      const processedCount = procMatch ? parseInt(procMatch[1].replace(/,/g, ""), 10) : 0;

      const volMatch = trimmed.match(/\b(?:volume|total|sum)\s*(?:of|:|\s+is|\s+=\s*)?\s*(?:[$€£])?\s*(\d+(?:,\d+)*(?:\.\d+)?)\b/i);
      const volume = volMatch ? parseFloat(volMatch[1].replace(/,/g, "")) : 0;

      const failMatch = trimmed.match(/\b(?:found|identified)?\s*(\d+)\s*(?:failed|error|rejected)\s*(?:charges?|payments?|transactions?)?\b/i);
      const failedCount = failMatch ? parseInt(failMatch[1], 10) : 0;

      const dupMatch = trimmed.match(/\b(\d+)\s*duplicates?\b/i) || (/\b(?:0|zero|no)\s+duplicates?\b/i.test(trimmed) ? [null, "0"] : null);
      const duplicateCount = dupMatch ? parseInt(dupMatch[1], 10) : 0;

      const reconReq = requirements.find((r) => r.type === "reconciliation");
      const logReq = requirements.find((r) => r.type === "log_audit");

      claims.push({
        id: `c${claimIndex++}`,
        requirementId: reconReq?.id || logReq?.id,
        statement: `Log audit completed: ${processedCount} entries processed, volume $${volume.toLocaleString()}, ${failedCount} failures, ${duplicateCount} duplicates`,
        value: {
          processedCount,
          volume,
          failedCount,
          duplicateCount,
        },
        source: "worker",
      });
    }

    // 5. Fallback general claim if nothing specific was isolated
    if (claims.length === 0) {
      claims.push({
        id: `c${claimIndex++}`,
        statement: trimmed.slice(0, 160),
        value: { raw: trimmed },
        source: "worker",
      });
    }

    return claims;
  }
}

export const claimExtractor = new ClaimExtractor();
