export function getDiscordAvatarUrl(discordId: unknown, avatar: unknown) {
    // 사용자 입력 URL이나 파일명은 사용하지 않고 Discord 해시만 받습니다.
    if (typeof discordId !== "string" || !/^\d{1,20}$/.test(discordId)
        || typeof avatar !== "string" || !/^(a_)?[a-f0-9]{32}$/.test(avatar)) {
        return null;
    }

    const extension = avatar.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${discordId}/${avatar}.${extension}?size=64`;
}
