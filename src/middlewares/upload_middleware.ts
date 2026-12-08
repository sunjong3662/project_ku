import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import type { RequestHandler, Response } from "express";
import multer from "multer";

const maxPhotoSize = 5 * 1024 * 1024;
const legacyUploads = new URL("../../public/uploads/", import.meta.url);

const photoMulter = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: maxPhotoSize, files: 1, fields: 128, parts: 130,
    fieldNameSize: 64, fieldSize: 4096, fieldNestingDepth: 0,
  },
});

const receivePhoto = photoMulter.single("photo");

export const parseTaskPhoto: RequestHandler = (req, res, next) => {
  receivePhoto(req, res, (err: unknown) => {
    if (!err) return next();
    const limits = ["LIMIT_FILE_SIZE", "LIMIT_PART_COUNT", "LIMIT_FILE_COUNT",
      "LIMIT_FIELD_COUNT", "LIMIT_FIELD_VALUE"];
    const tooLarge = err instanceof multer.MulterError && limits.includes(err.code);
    next(Object.assign(new Error("Invalid photo upload"), {
      status: tooLarge ? 413 : 400,
    }));
  });
};

function photoType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  const header = bytes.toString("latin1", 0, 12);
  if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) {
    return "image/gif";
  }
  if (header.startsWith("RIFF") && header.slice(8) === "WEBP") {
    return "image/webp";
  }
  return null;
}

export function readUploadedPhoto(file: Express.Multer.File) {
  const contentType = photoType(file.buffer);
  if (!contentType) {
    throw Object.assign(new Error("Unsupported image format"), { status: 400 });
  }
  return { data: file.buffer, contentType };
}

function setPhotoHeaders(res: Response, type: string) {
  res.set({
    "Content-Type": type,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
}

export async function sendTaskPhoto(
  res: Response,
  photo: { data?: Buffer | null; contentType?: string | null } | null | undefined,
  legacyUrl?: string | null,
) {
  if (photo?.data) {
    const type = photoType(photo.data);
    if (!type) return res.sendStatus(404);
    setPhotoHeaders(res, type);
    return res.send(photo.data);
  }

  // 이전 업로더가 발급한 이름만 열고 원래 파일명이나 확장자는 신뢰하지 않습니다.
  const name = /^\/uploads\/([a-f0-9]{10}\.[a-z0-9]+)$/i.exec(legacyUrl ?? "")?.[1];
  if (!name) return res.sendStatus(404);

  const file = await open(new URL(name, legacyUploads),
    constants.O_RDONLY | constants.O_NOFOLLOW).catch((error) => {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return null;
    throw error;
  });
  if (!file) return res.sendStatus(404);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return res.sendStatus(404);
    const prefix = Buffer.alloc(12);
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
    const type = photoType(prefix.subarray(0, bytesRead));
    if (!type) return res.sendStatus(404);
    setPhotoHeaders(res, type);
    res.set("Content-Length", String(stat.size));
    if (res.req.method === "HEAD") return res.end();
    await pipeline(file.createReadStream({ start: 0 }), res);
  } finally {
    await file.close();
  }
}
