import { getDiscordAvatarUrl } from "./discord_module.js";

export function readProfileForm(body: Record<string, unknown>) {
  const text = (name: string) =>
    typeof body[name] === "string" ? body[name].trim() : "";

  const values = {
    display_name: text("display_name"),
    bio: text("bio"),
  };

  const errors: Record<string, string> = {};

  for (const [name, limit] of [
    ["display_name", 32],
    ["bio", 160],
  ] as const) {
    if (
      (body[name] !== undefined && typeof body[name] !== "string") ||
      values[name].length > limit
    ) {
      errors[name] = `${limit}자 이하의 글로 입력해주세요.`;
    }
  }

  return {
    values,
    errors,
  };

}

type ProfileSource = {
  name: string;
  discord_id?: unknown;
  avatar?: unknown;
  display_name?: string;
  bio?: string;
};

// 공개 화면에는 이 항목만 넘깁니다. 이메일이나 연동 정보는 포함하지 않습니다.
export function publicProfile(user: ProfileSource) {
  return {
    name: user.display_name || user.name,
    avatarUrl: getDiscordAvatarUrl(user.discord_id, user.avatar),
    bio: user.bio || "",
  };

}
