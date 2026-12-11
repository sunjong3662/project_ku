import { randomBytes } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import User from "../models/user_model.js";
import { getDiscordAvatarUrl } from "../module/discord_module.js";

export const loadCurrentUser = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const userId = req.session.userId;

  if (!userId || !mongoose.isObjectIdOrHexString(userId)) {
    delete req.session.userId;
    delete req.session.csrfToken;
    return next();
  }

  try {
    const user = await User.findById(userId)
      .select("_id name discord_id avatar display_name bio email")
      .lean();

    if (!user) {
      // DB에서 사라진 사용자의 세션도 종료합니다.
      return req.session.destroy(next);
    }

    // 다른 사이트에서 보낸 폼 요청과 구분하기 위한 값입니다.
    if (!req.session.csrfToken) {
      req.session.csrfToken = randomBytes(32).toString("hex");
    }
    // EJS에서 공통으로 사용할 사용자 정보입니다.
    res.locals.currentUser = {
      ...user,
      name: user.display_name || user.name,
      discordName: user.name,
      avatarUrl: getDiscordAvatarUrl(user.discord_id, user.avatar),
    };

    res.locals.csrfToken = req.session.csrfToken;
    res.set("Cache-Control", "no-store");
    next();
  } catch (err) {
    next(err);
  }
};

function redirectGuest(req: Request, res: Response, next: NextFunction) {
  if (!res.locals.currentUser) return res.redirect("/login");
  next();
}

export const requireLogin = [loadCurrentUser, redirectGuest];

export const checkCsrfToken = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return next();
  }

  const token = req.body?._csrf;
  if (
    typeof token !== "string" ||
    !req.session.csrfToken ||
    token !== req.session.csrfToken
  ) {
    return res.status(403).render("error", {
      title: "요청 확인 실패",
      statusCode: 403,
      message: "요청을 확인할 수 없습니다. 화면을 새로 열고 다시 시도해주세요.",
    });

  }
  next();
};
