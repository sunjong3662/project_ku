export function getDiscordAvatarUrl(discordId: unknown, avatar: unknown) {
  if (
    typeof discordId !== "string" ||
    !/^\d{1,20}$/.test(discordId) ||
    typeof avatar !== "string" ||
    !/^(a_)?[a-f0-9]{32}$/.test(avatar)
  ) {
    return null;
  }

  const extension = avatar.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/avatars/${discordId}/${avatar}.${extension}?size=64`;
  const extension = avatar.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/avatars/${discordId}/${avatar}.${extension}?size=64`;
}
