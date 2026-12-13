import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import type { Request } from "express";
import User from "../models/user_model.js";

type Repository = { full_name: string };
type Branch = { name: string };
type Commit = {
  sha: string;
  commit: { message: string };
  author: { login: string } | null;
};

export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const ivLength = 12;
const tagLength = 16;

function tokenKey(userId: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is required.");
  return Buffer.from(hkdfSync("sha256", secret, userId, "github-token:v1", 32));
}

export function encryptGitHubToken(userId: string, token: string): string {
  const iv = randomBytes(ivLength);
  const cipher = createCipheriv("aes-256-gcm", tokenKey(userId), iv);
  const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

async function getGitHubToken(req: Request) {
  const userId = req.session.userId;
  if (!userId) return;
  const user = await User.findById(userId)
    .select("github_access_token")
    .lean();

  if (!user?.github_access_token) return;

  const data = Buffer.from(user.github_access_token, "base64url");
  const key = tokenKey(userId);
  try {
    const iv = data.subarray(0, ivLength);
    const decipher = createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: tagLength,
    });

    decipher.setAuthTag(data.subarray(ivLength, ivLength + tagLength));
    const plaintext = decipher.update(data.subarray(ivLength + tagLength));
    return Buffer.concat([plaintext, decipher.final()]).toString("utf8");
  } catch {
    throw new GitHubApiError(401, "프로필에서 GitHub를 다시 연동해주세요.");
  }
}

export function isGitHubRepository(name: unknown): name is string {
  if (typeof name !== "string" || name.length > 300) return false;
  return (
    /^[a-z\d][a-z\d_-]*\/(?!\.{1,2}$)[a-z\d._-]+$/i.test(name) &&
    name.trim() === name
  );
}

async function fetchList<T>(
  token: string,
  url: URL,
  allPages: boolean,
  allowEmptyRepo = false,
): Promise<T[]> {
  const items: T[] = [];
  url.searchParams.set("per_page", "100");
  for (let page = 1; ; page++) {
    url.searchParams.set("page", String(page));
    let response;
    try {
      response = await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2026-03-10",
        },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new GitHubApiError(502, "GitHub에 연결하지 못했습니다.");
    }

    if (response.status === 409 && allowEmptyRepo) return [];
    if (!response.ok) {
      switch (response.status) {
        case 401:
          throw new GitHubApiError(
            401,
            "프로필에서 GitHub를 다시 연동해주세요.",
          );

        case 403:
        case 429:
          throw new GitHubApiError(
            response.status,
            "GitHub 접근 권한이나 요청 한도를 확인해주세요.",
          );

        case 404:
        case 422:
          throw new GitHubApiError(
            response.status,
            "GitHub 저장소나 브랜치를 확인해주세요.",
          );

        default:
          throw new GitHubApiError(
            502,
            "GitHub에서 정보를 가져오지 못했습니다.",
          );
      }
    }

    try {
      const records = (await response.json()) as T[];
      items.push(...records);
    } catch {
      throw new GitHubApiError(502, "GitHub 응답 형식이 올바르지 않습니다.");
    }

    const link = response.headers.get("link") ?? "";
    if (!allPages || !/<[^>]+>;\s*rel="next"/.test(link)) return items;
  }
}

export async function getRepositories(req: Request): Promise<Repository[]> {
  const token = await getGitHubToken(req);
  if (!token) return [];
  const url = new URL("https://api.github.com/user/repos");
  url.searchParams.set("sort", "created");
  const rows = await fetchList<Repository>(token, url, true);
  return rows.map((repo) => ({ full_name: repo.full_name }));
}

function repoEndpoint(repo: string, resource: "branches" | "commits") {
  if (!isGitHubRepository(repo)) {
    throw new GitHubApiError(400, "GitHub 저장소 이름이 올바르지 않습니다.");
  }

  return new URL(`https://api.github.com/repos/${repo}/${resource}`);
}

export async function getBranches(
  req: Request,
  repo: string,
): Promise<Branch[]> {
  if (!repo) return [];
  const token = await getGitHubToken(req);
  if (!token) return [];
  const rows = await fetchList<Branch>(
    token,
    repoEndpoint(repo, "branches"),
    true,
    true,
  );

  return rows.map((branch) => ({ name: branch.name }));
}

export async function getCommits(
  req: Request,
  repo: string,
  branch = "main",
  since?: Date,
  req: Request,
  repo: string,
  branch = "main",
  since?: Date,
): Promise<Commit[]> {
  if (!repo) return [];
  const token = await getGitHubToken(req);
  if (!token) return [];
  const url = repoEndpoint(repo, "commits");
  url.searchParams.set("sha", branch);
  if (since) url.searchParams.set("since", since.toISOString());
  const rows = await fetchList<Commit>(token, url, false, true);
  return rows.map(({ sha, commit, author }) => ({
    sha,
    commit: { message: commit.message.split(/\r?\n/, 1)[0] ?? "" },
    author: author ? { login: author.login } : null,
  }));
}
