import mongoose from "mongoose";
import { getDiscordAvatarUrl } from "./discord_module.js";

export function profileWebsite(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 300) return "";
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

export function readProfileForm(body: Record<string, unknown>) {
  const text = (name: string) => (typeof body[name] === "string" ? body[name].trim() : "");
  const selected =
    body.featured_projects === undefined
      ? []
      : Array.isArray(body.featured_projects)
        ? body.featured_projects
        : [body.featured_projects];
  const values = {
    display_name: text("display_name"),
    bio: text("bio"),
    interests: text("interests"),
    website: text("website"),
    profile_theme: text("profile_theme") || "green",
    profile_public: body.profile_public === "1",
    featured_projects: selected.filter((id): id is string => typeof id === "string"),
  };
  const errors: Record<string, string> = {};
  for (const [name, limit] of [
    ["display_name", 32],
    ["bio", 160],
    ["interests", 100],
    ["website", 300],
  ] as const) {
    if (
      (body[name] !== undefined && typeof body[name] !== "string") ||
      values[name].length > limit
    ) {
      errors[name] = `${limit}자 이하의 글로 입력해주세요.`;
    }
  }
  const interests = [
    ...new Set(
      values.interests
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
  if (interests.length > 5 || interests.some((tag) => tag.length > 15)) {
    errors.interests = "관심 분야는 각 15자 이하로 최대 5개까지 입력해주세요.";
  }
  if (values.website && !profileWebsite(values.website)) {
    errors.website = "https://로 시작하는 웹사이트 주소를 입력해주세요.";
  }
  if (
    !new Set(["green", "blue", "violet"]).has(values.profile_theme) ||
    (body.profile_theme !== undefined && typeof body.profile_theme !== "string")
  ) {
    errors.profile_theme = "배너 색을 목록에서 선택해주세요.";
  }
  if (body.profile_public !== undefined && body.profile_public !== "1") {
    errors.profile_public = "프로필 공개 여부를 다시 선택해주세요.";
  }
  if (
    selected.length > 3 ||
    selected.some((id) => typeof id !== "string" || !mongoose.isObjectIdOrHexString(id))
  ) {
    errors.featured_projects = "내 프로젝트 중 최대 3개를 선택해주세요.";
  }
  return {
    values,
    errors,
    fields: {
      ...values,
      interests,
      website: profileWebsite(values.website),
      featured_projects: [...new Set(values.featured_projects)],
    },
  };
}

type ProfileSource = {
  name: string;
  discord_id?: unknown;
  avatar?: unknown;
  display_name?: string;
  bio?: string;
  interests?: string[];
  website?: string;
  profile_theme?: string;
};

// 공개 화면에는 이 항목만 넘깁니다. 이메일이나 연동 정보는 포함하지 않습니다.
export function publicProfile(user: ProfileSource) {
  const website = profileWebsite(user.website);
  return {
    name: user.display_name || user.name,
    avatarUrl: getDiscordAvatarUrl(user.discord_id, user.avatar),
    bio: user.bio || "",
    interests: (user.interests || []).slice(0, 5),
    website,
    websiteLabel: website ? new URL(website).hostname : "",
    theme: ["green", "blue", "violet"].includes(user.profile_theme || "")
      ? user.profile_theme
      : "green",
  };
}
