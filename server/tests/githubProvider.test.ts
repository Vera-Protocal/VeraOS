import test from "node:test";
import assert from "node:assert/strict";
import {
  GitHubProvider,
  parseGitHubTarget,
} from "../verification/evidenceProviders/githubProvider.js";
import type { Requirement } from "../types/domain.js";

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("GitHubProvider: parses PR URLs, commit URLs, and shorthand references", () => {
  assert.deepEqual(
    parseGitHubTarget("Merged https://github.com/Vera-Protocal/VeraOS/pull/66"),
    { owner: "Vera-Protocal", repo: "VeraOS", prNumber: 66 }
  );

  assert.deepEqual(
    parseGitHubTarget("Shipped https://github.com/Vera-Protocal/VeraOS/commit/abcdef1234567"),
    { owner: "Vera-Protocal", repo: "VeraOS", sha: "abcdef1234567" }
  );

  assert.deepEqual(
    parseGitHubTarget("Closed Vera-Protocal/VeraOS#66 at commit deadbeef"),
    { owner: "Vera-Protocal", repo: "VeraOS", prNumber: 66, sha: "deadbeef" }
  );

  assert.equal(parseGitHubTarget("No repository mentioned here"), null);
});

test("GitHubProvider: sends GITHUB_TOKEN Bearer header when set and never leaks token", async () => {
  const capturedHeaders: Record<string, string>[] = [];
  const fakeToken = "ghp_test_secret_token_do_not_leak";

  const mockFetch: typeof fetch = async (_input, init) => {
    capturedHeaders.push((init?.headers || {}) as Record<string, string>);
    return makeJsonResponse(200, {
      sha: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
      html_url: "https://github.com/octocat/hello-world/commit/a1b2c3d4",
      commit: { message: "feat: add verification", author: { name: "Octocat", date: "2026-12-26T00:00:00Z" } },
    });
  };

  const prevEnv = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = fakeToken;
  try {
    const provider = new GitHubProvider({ fetchFn: mockFetch });
    const result = await provider.verifyCommit("octocat", "hello-world", "a1b2c3d");
    assert.equal(result.exists, true);
    assert.equal(capturedHeaders.length, 1);
    assert.equal(capturedHeaders[0].Authorization, `Bearer ${fakeToken}`);
    assert.equal(capturedHeaders[0].Accept, "application/vnd.github+json");
    assert.ok(!JSON.stringify(result).includes(fakeToken));
  } finally {
    if (prevEnv === undefined) {
      delete process.env.GITHUB_TOKEN;
    } else {
      process.env.GITHUB_TOKEN = prevEnv;
    }
  }
});

test("GitHubProvider: omits Authorization header when GITHUB_TOKEN is unset", async () => {
  let seenAuth: string | undefined;
  const mockFetch: typeof fetch = async (_input, init) => {
    const headers = (init?.headers || {}) as Record<string, string>;
    seenAuth = headers.Authorization;
    return makeJsonResponse(404, { message: "Not Found" });
  };

  const prevEnv = process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_TOKEN;
  try {
    const provider = new GitHubProvider({ fetchFn: mockFetch });
    const result = await provider.verifyCommit("octocat", "hello-world", "deadbee");
    assert.equal(seenAuth, undefined);
    assert.equal(result.exists, false);
    assert.equal(result.statusCode, 404);
  } finally {
    if (prevEnv !== undefined) process.env.GITHUB_TOKEN = prevEnv;
  }
});

test("GitHubProvider: verifies merged PR and passing GitHub Actions checks end-to-end", async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/repos/Vera-Protocal/VeraOS/pulls/66")) {
      return makeJsonResponse(200, {
        number: 66,
        state: "closed",
        merged: true,
        merged_at: "2026-12-26T12:00:00Z",
        title: "feat(engine): add GitHub evidence provider",
        html_url: "https://github.com/Vera-Protocal/VeraOS/pull/66",
        head: { sha: "0123456789abcdef0123456789abcdef01234567" },
      });
    }
    if (
      url.endsWith(
        "/repos/Vera-Protocal/VeraOS/commits/0123456789abcdef0123456789abcdef01234567/check-runs"
      )
    ) {
      return makeJsonResponse(200, {
        total_count: 2,
        check_runs: [
          { id: 1, name: "test", status: "completed", conclusion: "success" },
          { id: 2, name: "lint", status: "completed", conclusion: "skipped" },
        ],
      });
    }
    return makeJsonResponse(404, { message: "Not Found" });
  };

  const provider = new GitHubProvider({ fetchFn: mockFetch, token: "test-token" });
  const req: Requirement = {
    id: "req_gh_1",
    description: "PR merged on GitHub with tests passing",
    type: "general",
    status: "pending",
  };

  assert.equal(provider.canHandle(req), true);

  const res = await provider.verify(req, [], {
    task: "Verify PR merged and tests passing",
    workerOutput: "PR merged with tests passing: https://github.com/Vera-Protocal/VeraOS/pull/66",
  });

  assert.equal(res.status, "passed");
  assert.equal(res.evidence.length, 2);
  assert.ok(res.evidence.every((e) => e.status === "verified" && e.type === "web"));
  assert.ok(res.explanation.includes("Verified PR Vera-Protocal/VeraOS#66 (merged)"));
  assert.ok(res.explanation.includes("All 2 GitHub Actions check run(s) passed"));
});

test("GitHubProvider: fails when coding agent falsely claims PR is merged", async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/repos/Vera-Protocal/VeraOS/pulls/66")) {
      return makeJsonResponse(200, {
        number: 66,
        state: "open",
        merged: false,
        merged_at: null,
        head: { sha: "abcdef1234567890abcdef1234567890abcdef12" },
      });
    }
    return makeJsonResponse(404, { message: "Not Found" });
  };

  const provider = new GitHubProvider({ fetchFn: mockFetch });
  const req: Requirement = {
    id: "req_gh_2",
    description: "Verify GitHub pull request is merged",
    type: "general",
    status: "pending",
  };

  const res = await provider.verify(req, [], {
    task: "Ensure PR #66 is merged",
    workerOutput: "I merged Vera-Protocal/VeraOS#66",
  });

  assert.equal(res.status, "failed");
  assert.equal(res.evidence[0].status, "failed");
  assert.ok(res.explanation.includes("is not merged"));
});

test("GitHubProvider: fails when GitHub Actions check run fails or is still in progress", async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/repos/Vera-Protocal/VeraOS/commits/abcdef1")) {
      return makeJsonResponse(200, {
        sha: "abcdef1234567890abcdef1234567890abcdef12",
        commit: { message: "fix: parser", author: { name: "Dev" } },
      });
    }
    if (url.endsWith("/repos/Vera-Protocal/VeraOS/commits/abcdef1/check-runs")) {
      return makeJsonResponse(200, {
        total_count: 2,
        check_runs: [
          { id: 10, name: "build", status: "completed", conclusion: "success" },
          { id: 11, name: "unit-tests", status: "completed", conclusion: "failure" },
        ],
      });
    }
    return makeJsonResponse(404, { message: "Not Found" });
  };

  const provider = new GitHubProvider({ fetchFn: mockFetch });
  const req: Requirement = {
    id: "req_gh_3",
    description: "Commit exists and GitHub Actions tests passing",
    type: "general",
    status: "pending",
  };

  const res = await provider.verify(req, [], {
    task: "Verify commit and CI checks pass",
    workerOutput: "Commit https://github.com/Vera-Protocal/VeraOS/commit/abcdef1 has tests passing",
  });

  assert.equal(res.status, "failed");
  assert.ok(res.explanation.includes("unit-tests (failure)"));
});

test("GitHubProvider: returns unverifiable on API rate limit (403) or missing target", async () => {
  const mockFetch: typeof fetch = async () =>
    makeJsonResponse(403, { message: "API rate limit exceeded" });

  const provider = new GitHubProvider({ fetchFn: mockFetch });
  const req: Requirement = {
    id: "req_gh_4",
    description: "Verify GitHub commit exists",
    type: "general",
    status: "pending",
  };

  const noTargetRes = await provider.verify(req, [], {
    task: "Check commit",
    workerOutput: "All done!",
  });
  assert.equal(noTargetRes.status, "unverifiable");

  const rateLimitedRes = await provider.verify(req, [], {
    task: "Check commit",
    workerOutput: "https://github.com/Vera-Protocal/VeraOS/commit/abcdef1",
  });
  assert.equal(rateLimitedRes.status, "unverifiable");
  assert.ok(rateLimitedRes.explanation.includes("403"));
});

test("GitHubProvider: rejects unsafe owner/repo/sha inputs before issuing fetch", async () => {
  let called = false;
  const mockFetch: typeof fetch = async () => {
    called = true;
    return makeJsonResponse(200, {});
  };

  const provider = new GitHubProvider({ fetchFn: mockFetch });
  const badCommit = await provider.verifyCommit("../evil", "repo", "not-a-sha");
  assert.equal(badCommit.exists, false);
  assert.equal(badCommit.statusCode, 400);

  const badPr = await provider.verifyPullRequest("owner", "repo", -5);
  assert.equal(badPr.exists, false);
  assert.equal(badPr.statusCode, 400);
  assert.equal(called, false);
});
