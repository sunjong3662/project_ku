import assert from "node:assert/strict";
import { it } from "node:test";
import { getDiscordAvatarUrl } from "../dist/module/discord_module.js";

const userId = "123456789012345678";
const hash = "1269e74af4df7417b13759eae50c83dc";

it("uses the Discord CDN PNG endpoint for static avatars", () => {
  assert.equal(
    getDiscordAvatarUrl(userId, hash),
    `https://cdn.discordapp.com/avatars/${userId}/${hash}.png?size=64`,
  );
  assert.equal(
    getDiscordAvatarUrl(userId, hash),
    `https://cdn.discordapp.com/avatars/${userId}/${hash}.png?size=64`,
  );
});

it("keeps animated Discord avatars as GIF", () => {
  assert.equal(
    getDiscordAvatarUrl(userId, "a_" + hash),
    `https://cdn.discordapp.com/avatars/${userId}/a_${hash}.gif?size=64`,
  );
  assert.equal(
    getDiscordAvatarUrl(userId, "a_" + hash),
    `https://cdn.discordapp.com/avatars/${userId}/a_${hash}.gif?size=64`,
  );
});

it(
  "rejects missing hashes, arbitrary URLs, filenames and invalid user IDs",
  () => {
    for (const avatar of [
      null,
      undefined,
      "",
      "avatar.php",
      "avatar.svg",
      "https://example.invalid/avatar.png",
      hash + "/extra",
      hash + "?format=svg",
      {},
    ]) {
      assert.equal(getDiscordAvatarUrl(userId, avatar), null);
    }

    for (const id of [null, undefined, {}, "123/456", "x123", "1".repeat(21)]) {
      assert.equal(getDiscordAvatarUrl(id, hash), null);
    }
  },
);
