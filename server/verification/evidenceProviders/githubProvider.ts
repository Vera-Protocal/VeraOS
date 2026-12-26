import type { Requirement, WorkerClaim, Evidence, CheckStatus } from "../../types/domain.js";
import type { EvidenceProvider, EvidenceResult, VerificationContext } from "./provider.js";

const DEFAULT_GITHUB_API_BASE = "https://api.github.com";
const DEFAULT_TIMEOUT_MS = 5000;
const OWNER_REPO_REGEX = /^[A-Za-z0-9_.-]+$/;
const COMMIT_SHA_REGEX = /^[0-9a-fA-F]{7,40}$/;

export interface GitHubProviderOptions {
  apiBaseUrl?: string;
  token?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export interface GitHubTarget {
  owner: string;
  repo: string;
  prNumber?: number;
  sha?: string;
}

export interface GitHubCommitVerification {
  exists: boolean;
  sha: string;
  htmlUrl?: string;
  message?: string;
  author?: string;
  committedAt?: string;
  statusCode: number;
  error?: string;
}

export interface GitHubPullRequestVerification {
  exists: boolean;
  number: number;
  state?: "open" | "closed";
  merged: boolean;
  mergedAt?: string | null;
  headSha?: string;
  title?: string;
  htmlUrl?: string;
  statusCode: number;
  error?: string;
}

export interface GitHubCheckRunSummary {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  htmlUrl?: string;
}

export interface GitHubCheckRunsVerification {
  ref: string;
  totalCount: number;
  allPassed: boolean;
  checkRuns: GitHubCheckRunSummary[];
  failedRuns: GitHubCheckRunSummary[];
  pendingRuns: GitHubCheckRunSummary[];
  statusCode: number;
  error?: string;
}

export interface IGitHubEvidenceProvider extends EvidenceProvider {
  verifyCommit(owner: string, repo: string, sha: string): Promise<GitHubCommitVerification>;
  verifyPullRequest(
    owner: string,
    repo: string,
    pullNumber: number
  ): Promise<GitHubPullRequestVerification>;
  verifyCheckRuns(
    owner: string,
    repo: string,
    ref: string
  ): Promise<GitHubCheckRunsVerification>;
}

interface GitHubExpectedSpec {
  owner?: string;
  repo?: string;
  prNumber?: number;
  sha?: string;
  requireMerged?: boolean;
  requireChecksPassed?: boolean;
}

function isValidSegment(value: string): boolean {
  return Boolean(value) && OWNER_REPO_REGEX.test(value) && value !== "." && value !== "..";
}

function isValidSha(sha: string): boolean {
  return COMMIT_SHA_REGEX.test(sha);
}

/**
 * Extract GitHub repository, PR number, and/or commit SHA references from
 * free-form task or worker output text.
 */
export function parseGitHubTarget(text: string): GitHubTarget | null {
  if (!text) return null;

  const prUrlMatch = text.match(
    /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)/i
  );
  if (prUrlMatch) {
    const [, owner, repo, prStr] = prUrlMatch;
    if (isValidSegment(owner) && isValidSegment(repo)) {
      const shaMatch = text.match(/\b(?:commit|sha)[:\s#]+([0-9a-f]{7,40})\b/i);
      return {
        owner,
        repo,
        prNumber: Number.parseInt(prStr, 10),
        ...(shaMatch ? { sha: shaMatch[1] } : {}),
      };
    }
  }

  const commitUrlMatch = text.match(
    /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/commit\/([0-9a-f]{7,40})/i
  );
  if (commitUrlMatch) {
    const [, owner, repo, sha] = commitUrlMatch;
    if (isValidSegment(owner) && isValidSegment(repo) && isValidSha(sha)) {
      return { owner, repo, sha };
    }
  }

  const shortPrMatch = text.match(/\b([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)\b/);
  if (shortPrMatch) {
    const [, owner, repo, prStr] = shortPrMatch;
    if (isValidSegment(owner) && isValidSegment(repo)) {
      const shaMatch = text.match(/\b(?:commit|sha)[:\s#]+([0-9a-f]{7,40})\b/i);
      return {
        owner,
        repo,
        prNumber: Number.parseInt(prStr, 10),
        ...(shaMatch ? { sha: shaMatch[1] } : {}),
      };
    }
  }

  const repoUrlMatch = text.match(
    /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\.git|\/|\b)/i
  );
  const shaMatch = text.match(/\b(?:commit|sha)[:\s#]+([0-9a-f]{7,40})\b/i);
  if (repoUrlMatch && shaMatch) {
    const [, owner, rawRepo] = repoUrlMatch;
    const repo = rawRepo.replace(/\.git$/i, "");
    if (isValidSegment(owner) && isValidSegment(repo) && isValidSha(shaMatch[1])) {
      return { owner, repo, sha: shaMatch[1] };
    }
  }

  return null;
}

const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

/**
 * Verifies coding agent claims (commit existence, PR merge state, and GitHub
 * Actions check-run conclusions) against the GitHub REST API.
 */
export class GitHubProvider implements IGitHubEvidenceProvider {
  name = "GitHubProvider";
  private readonly apiBaseUrl: string;
  private readonly explicitToken?: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: GitHubProviderOptions = {}) {
    this.apiBaseUrl = (options.apiBaseUrl || DEFAULT_GITHUB_API_BASE).replace(/\/+$/, "");
    this.explicitToken = options.token;
    this.fetchFn = options.fetchFn || fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  canHandle(requirement: Requirement): boolean {
    const expected = requirement.expected as GitHubExpectedSpec | undefined;
    if (expected && typeof expected === "object" && expected.owner && expected.repo) {
      return true;
    }

    const desc = requirement.description.toLowerCase();
    return (
      desc.includes("github") ||
      desc.includes("pull request") ||
      /\bpr\b/.test(desc) ||
      desc.includes("commit") ||
      desc.includes("github actions") ||
      desc.includes("ci checks") ||
      desc.includes("tests passing")
    );
  }

  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "VeraOS-Verification-Engine",
    };

    const token = (this.explicitToken ?? process.env.GITHUB_TOKEN ?? "").trim();
    if (token.length > 0) {
      headers.Authorization = `Bearer ${token}`;
    }

    return headers;
  }

  private async requestJson<T>(
    path: string
  ): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchFn(`${this.apiBaseUrl}${path}`, {
        method: "GET",
        headers: this.getHeaders(),
        signal: controller.signal,
      });

      if (!response.ok) {
        let apiMessage = `GitHub API returned HTTP ${response.status}`;
        try {
          const errPayload = (await response.json()) as { message?: string };
          if (errPayload?.message) {
            apiMessage = `GitHub API HTTP ${response.status}: ${errPayload.message}`;
          }
        } catch {
          // Non-JSON error body
        }
        return { ok: false, status: response.status, error: apiMessage };
      }

      const data = (await response.json()) as T;
      return { ok: true, status: response.status, data };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, status: 0, error: `GitHub API request failed: ${msg}` };
    } finally {
      clearTimeout(timer);
    }
  }

  async verifyCommit(owner: string, repo: string, sha: string): Promise<GitHubCommitVerification> {
    if (!isValidSegment(owner) || !isValidSegment(repo) || !isValidSha(sha)) {
      return {
        exists: false,
        sha,
        statusCode: 400,
        error: "Invalid GitHub owner, repository, or commit SHA",
      };
    }

    interface GitHubCommitPayload {
      sha?: string;
      html_url?: string;
      commit?: {
        message?: string;
        author?: { name?: string; date?: string };
      };
    }

    const res = await this.requestJson<GitHubCommitPayload>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}`
    );

    if (res.status === 404 || res.status === 422) {
      return { exists: false, sha, statusCode: res.status, error: res.error };
    }

    if (!res.ok || !res.data) {
      return { exists: false, sha, statusCode: res.status, error: res.error };
    }

    return {
      exists: true,
      sha: res.data.sha || sha,
      htmlUrl: res.data.html_url,
      message: res.data.commit?.message,
      author: res.data.commit?.author?.name,
      committedAt: res.data.commit?.author?.date,
      statusCode: res.status,
    };
  }

  async verifyPullRequest(
    owner: string,
    repo: string,
    pullNumber: number
  ): Promise<GitHubPullRequestVerification> {
    if (
      !isValidSegment(owner) ||
      !isValidSegment(repo) ||
      !Number.isInteger(pullNumber) ||
      pullNumber <= 0
    ) {
      return {
        exists: false,
        number: pullNumber,
        merged: false,
        statusCode: 400,
        error: "Invalid GitHub owner, repository, or pull request number",
      };
    }

    interface GitHubPullPayload {
      number?: number;
      state?: "open" | "closed";
      merged?: boolean;
      merged_at?: string | null;
      title?: string;
      html_url?: string;
      head?: { sha?: string };
    }

    const res = await this.requestJson<GitHubPullPayload>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`
    );

    if (res.status === 404) {
      return {
        exists: false,
        number: pullNumber,
        merged: false,
        statusCode: res.status,
        error: res.error,
      };
    }

    if (!res.ok || !res.data) {
      return {
        exists: false,
        number: pullNumber,
        merged: false,
        statusCode: res.status,
        error: res.error,
      };
    }

    const merged = Boolean(res.data.merged || res.data.merged_at);
    return {
      exists: true,
      number: res.data.number ?? pullNumber,
      state: res.data.state,
      merged,
      mergedAt: res.data.merged_at ?? null,
      headSha: res.data.head?.sha,
      title: res.data.title,
      htmlUrl: res.data.html_url,
      statusCode: res.status,
    };
  }

  async verifyCheckRuns(
    owner: string,
    repo: string,
    ref: string
  ): Promise<GitHubCheckRunsVerification> {
    if (!isValidSegment(owner) || !isValidSegment(repo) || !ref.trim()) {
      return {
        ref,
        totalCount: 0,
        allPassed: false,
        checkRuns: [],
        failedRuns: [],
        pendingRuns: [],
        statusCode: 400,
        error: "Invalid GitHub owner, repository, or git ref",
      };
    }

    interface GitHubCheckRunsPayload {
      total_count?: number;
      check_runs?: Array<{
        id: number;
        name: string;
        status: string;
        conclusion: string | null;
        html_url?: string;
      }>;
    }

    const res = await this.requestJson<GitHubCheckRunsPayload>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}/check-runs`
    );

    if (!res.ok || !res.data) {
      return {
        ref,
        totalCount: 0,
        allPassed: false,
        checkRuns: [],
        failedRuns: [],
        pendingRuns: [],
        statusCode: res.status,
        error: res.error,
      };
    }

    const checkRuns: GitHubCheckRunSummary[] = (res.data.check_runs || []).map((run) => ({
      id: run.id,
      name: run.name,
      status: run.status,
      conclusion: run.conclusion ?? null,
      htmlUrl: run.html_url,
    }));

    const pendingRuns = checkRuns.filter(
      (run) => run.status !== "completed" || run.conclusion === null
    );
    const failedRuns = checkRuns.filter(
      (run) =>
        run.status === "completed" &&
        run.conclusion !== null &&
        !PASSING_CONCLUSIONS.has(run.conclusion)
    );
    const hasAtLeastOneSuccess = checkRuns.some((run) => run.conclusion === "success");
    const totalCount = res.data.total_count ?? checkRuns.length;
    const allPassed =
      totalCount > 0 &&
      checkRuns.length > 0 &&
      pendingRuns.length === 0 &&
      failedRuns.length === 0 &&
      hasAtLeastOneSuccess;

    return {
      ref,
      totalCount,
      allPassed,
      checkRuns,
      failedRuns,
      pendingRuns,
      statusCode: res.status,
    };
  }

  private resolveTarget(
    requirement: Requirement,
    claims: WorkerClaim[],
    context: VerificationContext
  ): GitHubTarget | null {
    const expected = requirement.expected as GitHubExpectedSpec | undefined;
    if (expected && typeof expected === "object" && expected.owner && expected.repo) {
      return {
        owner: expected.owner,
        repo: expected.repo,
        ...(expected.prNumber !== undefined ? { prNumber: expected.prNumber } : {}),
        ...(expected.sha ? { sha: expected.sha } : {}),
      };
    }

    for (const claim of claims) {
      const fromClaim = parseGitHubTarget(claim.statement);
      if (fromClaim) return fromClaim;
    }

    return parseGitHubTarget(context.workerOutput) || parseGitHubTarget(context.task);
  }

  async verify(
    requirement: Requirement,
    claims: WorkerClaim[],
    context: VerificationContext
  ): Promise<EvidenceResult> {
    const target = this.resolveTarget(requirement, claims, context);
    if (!target) {
      return {
        status: "unverifiable",
        expected: requirement.expected ?? requirement.description,
        observed: "No GitHub repository, PR, or commit reference found",
        evidence: [],
        explanation:
          "Cannot verify GitHub claim: no valid GitHub PR URL, commit URL, or owner/repo#number reference was provided.",
      };
    }

    const expectedSpec = (
      requirement.expected && typeof requirement.expected === "object"
        ? requirement.expected
        : {}
    ) as GitHubExpectedSpec;
    const combinedText = `${requirement.description} ${context.task} ${context.workerOutput}`.toLowerCase();
    const requireMerged =
      expectedSpec.requireMerged ??
      (target.prNumber !== undefined && /\bmerged?\b/.test(combinedText));
    const requireChecks =
      expectedSpec.requireChecksPassed ??
      /\b(tests?\s+pass(?:ed|ing)?|checks?\s+pass(?:ed|ing)?|github\s+actions|ci\s+(?:pass(?:ed|ing)?|checks?)|workflow\s+pass(?:ed|ing)?)\b/.test(
        combinedText
      );

    const evidence: Evidence[] = [];
    const explanations: string[] = [];
    let overallStatus: CheckStatus = "passed";
    let refForChecks = target.sha;

    const markStatus = (next: CheckStatus): void => {
      if (overallStatus === "failed") return;
      if (next === "failed") {
        overallStatus = "failed";
      } else if (next === "unverifiable" && overallStatus === "passed") {
        overallStatus = "unverifiable";
      }
    };

    if (target.prNumber !== undefined) {
      const pr = await this.verifyPullRequest(target.owner, target.repo, target.prNumber);

      if (!pr.exists && pr.statusCode !== 404) {
        markStatus("unverifiable");
        evidence.push({
          id: `ev_github_pr_${requirement.id}`,
          type: "web",
          source: "GitHub REST API",
          claim: `Pull request ${target.owner}/${target.repo}#${target.prNumber}`,
          value: { error: pr.error, statusCode: pr.statusCode },
          strength: "strong",
          status: "received",
          metadata: { owner: target.owner, repo: target.repo, prNumber: target.prNumber },
        });
        explanations.push(pr.error || "Unable to reach GitHub API for PR verification.");
      } else if (!pr.exists) {
        markStatus("failed");
        evidence.push({
          id: `ev_github_pr_${requirement.id}`,
          type: "web",
          source: "GitHub REST API",
          claim: `Pull request ${target.owner}/${target.repo}#${target.prNumber}`,
          value: { exists: false, statusCode: pr.statusCode },
          strength: "strong",
          status: "failed",
          metadata: { owner: target.owner, repo: target.repo, prNumber: target.prNumber },
        });
        explanations.push(
          `Pull request ${target.owner}/${target.repo}#${target.prNumber} was not found on GitHub.`
        );
      } else {
        if (!refForChecks && pr.headSha) {
          refForChecks = pr.headSha;
        }
        const prPassed = requireMerged ? pr.merged : true;
        if (!prPassed) {
          markStatus("failed");
        }
        evidence.push({
          id: `ev_github_pr_${requirement.id}`,
          type: "web",
          source: "GitHub REST API",
          claim: `Pull request ${target.owner}/${target.repo}#${pr.number} state`,
          value: {
            exists: true,
            number: pr.number,
            state: pr.state,
            merged: pr.merged,
            mergedAt: pr.mergedAt,
            headSha: pr.headSha,
            htmlUrl: pr.htmlUrl,
          },
          strength: "strong",
          status: prPassed ? "verified" : "failed",
          metadata: { owner: target.owner, repo: target.repo, prNumber: pr.number },
        });
        explanations.push(
          prPassed
            ? `Verified PR ${target.owner}/${target.repo}#${pr.number} (${pr.merged ? "merged" : pr.state}).`
            : `PR ${target.owner}/${target.repo}#${pr.number} is not merged (state: ${pr.state ?? "unknown"}).`
        );
      }
    }

    if (target.sha) {
      const commit = await this.verifyCommit(target.owner, target.repo, target.sha);

      if (!commit.exists && commit.statusCode !== 404 && commit.statusCode !== 422) {
        markStatus("unverifiable");
        evidence.push({
          id: `ev_github_commit_${requirement.id}`,
          type: "web",
          source: "GitHub REST API",
          claim: `Commit ${target.owner}/${target.repo}@${target.sha}`,
          value: { error: commit.error, statusCode: commit.statusCode },
          strength: "strong",
          status: "received",
          metadata: { owner: target.owner, repo: target.repo, sha: target.sha },
        });
        explanations.push(commit.error || "Unable to reach GitHub API for commit verification.");
      } else if (!commit.exists) {
        markStatus("failed");
        evidence.push({
          id: `ev_github_commit_${requirement.id}`,
          type: "web",
          source: "GitHub REST API",
          claim: `Commit ${target.owner}/${target.repo}@${target.sha}`,
          value: { exists: false, sha: target.sha, statusCode: commit.statusCode },
          strength: "strong",
          status: "failed",
          metadata: { owner: target.owner, repo: target.repo, sha: target.sha },
        });
        explanations.push(
          `Commit ${target.sha} does not exist in ${target.owner}/${target.repo}.`
        );
      } else {
        evidence.push({
          id: `ev_github_commit_${requirement.id}`,
          type: "web",
          source: "GitHub REST API",
          claim: `Commit ${target.owner}/${target.repo}@${commit.sha} exists`,
          value: {
            exists: true,
            sha: commit.sha,
            author: commit.author,
            committedAt: commit.committedAt,
            htmlUrl: commit.htmlUrl,
          },
          strength: "strong",
          status: "verified",
          metadata: { owner: target.owner, repo: target.repo, sha: commit.sha },
        });
        explanations.push(
          `Verified commit ${commit.sha.slice(0, 7)} exists in ${target.owner}/${target.repo}.`
        );
      }
    }

    if (requireChecks && refForChecks) {
      const checks = await this.verifyCheckRuns(target.owner, target.repo, refForChecks);

      if (checks.statusCode !== 200) {
        markStatus("unverifiable");
        evidence.push({
          id: `ev_github_checks_${requirement.id}`,
          type: "web",
          source: "GitHub REST API",
          claim: `GitHub Actions check runs for ${refForChecks}`,
          value: { error: checks.error, statusCode: checks.statusCode },
          strength: "strong",
          status: "received",
          metadata: { owner: target.owner, repo: target.repo, ref: refForChecks },
        });
        explanations.push(checks.error || "Unable to fetch GitHub Actions check runs.");
      } else {
        const checksPassed = checks.allPassed;
        if (!checksPassed) {
          markStatus("failed");
        }
        evidence.push({
          id: `ev_github_checks_${requirement.id}`,
          type: "web",
          source: "GitHub REST API",
          claim: `GitHub Actions check runs for ${refForChecks}`,
          value: {
            ref: refForChecks,
            totalCount: checks.totalCount,
            allPassed: checks.allPassed,
            failedRuns: checks.failedRuns.map((r) => `${r.name}:${r.conclusion}`),
            pendingRuns: checks.pendingRuns.map((r) => `${r.name}:${r.status}`),
          },
          strength: "strong",
          status: checksPassed ? "verified" : "failed",
          metadata: { owner: target.owner, repo: target.repo, ref: refForChecks },
        });

        if (checksPassed) {
          explanations.push(
            `All ${checks.checkRuns.length} GitHub Actions check run(s) passed for ${refForChecks.slice(0, 7)}.`
          );
        } else if (checks.totalCount === 0) {
          explanations.push(
            `No GitHub Actions check runs found for ${refForChecks.slice(0, 7)}.`
          );
        } else if (checks.failedRuns.length > 0) {
          const names = checks.failedRuns.map((r) => `${r.name} (${r.conclusion})`).join(", ");
          explanations.push(`GitHub Actions checks failed: ${names}.`);
        } else {
          const names = checks.pendingRuns.map((r) => `${r.name} (${r.status})`).join(", ");
          explanations.push(`GitHub Actions checks not completed: ${names}.`);
        }
      }
    }

    return {
      status: overallStatus,
      expected: requirement.expected ?? requirement.description,
      observed: explanations.join(" "),
      evidence,
      explanation: explanations.join(" "),
    };
  }
}

export const githubProvider = new GitHubProvider();
