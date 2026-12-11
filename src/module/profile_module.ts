import { getDiscordAvatarUrl } from "./discord_module.js";

const emailAtom = "[a-z0-9!#$%&'*+/=?^_`{|}~-]+";
const domainLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
export const emailPattern = new RegExp(
  `^${emailAtom}(?:\\.${emailAtom})*@${domainLabel}(?:\\.${domainLabel})*$`,
  "i",
);

type ProfileFields = {
  display_name?: string;
  bio?: string;
  email?: string | null;
};

export function readProfileForm(body: Record<string, unknown>) {
  const values: ProfileFields = {};
  const errors: Record<string, string> = {};

  for (const [name, limit] of [
    ["display_name", 32],
    ["bio", 160],
    ["email", 254],
  ] as const) {
    const value = body[name];
    if (value === undefined) continue;

    const text = typeof value === "string" ? value.trim() : "";
    if (name === "email") values.email = text || null;
    else values[name] = text;

    if (typeof value !== "string" || text.length > limit) {
      errors[name] = `${limit}자 이하의 글로 입력해주세요.`;
    } else if (name === "email" && text && !emailPattern.test(text)) {
      errors[name] = "올바른 이메일 주소를 입력해주세요.";
    }
  }

  return {
    values,
    errors,
  };

}

type ProfileSource = ProfileFields & {
  name: string;
  discord_id?: unknown;
  avatar?: unknown;
};

export function publicProfile(user: ProfileSource) {
  return {
    name: user.display_name || user.name,
    avatarUrl: getDiscordAvatarUrl(user.discord_id, user.avatar),
    bio: user.bio || "",
    email: user.email || "",
  };

}
