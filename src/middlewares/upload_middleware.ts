import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { win32 } from "node:path";
import { pipeline } from "node:stream/promises";
import type { RequestHandler, Response } from "express";
import multer from "multer";

const maxFileSize = 5 * 1024 * 1024;
const legacyUploads = new URL("../../public/uploads/", import.meta.url);

const uploads = multer({
  storage: multer.memoryStorage(),
  defParamCharset: "utf8",
  limits: {
    fileSize: maxFileSize,
    files: 2,
    fields: 128,
    parts: 130,
    fieldNameSize: 64,
    fieldSize: 4096,
    fieldNestingDepth: 0,
  },
});

const receiveFiles = uploads.fields([
  {
    name: "photo",
    maxCount: 1,
  },
  {
    name: "attachment",
    maxCount: 1,
  },
]);

export const parseTaskUploads: RequestHandler = (req, res, next) => {
  receiveFiles(req, res, (err: unknown) => {
    if (!err) return next();
    const limits = [
      "LIMIT_FILE_SIZE",
      "LIMIT_PART_COUNT",
      "LIMIT_FILE_COUNT",
      "LIMIT_FIELD_COUNT",
      "LIMIT_FIELD_VALUE",
    ];

    const tooLarge =
      err instanceof multer.MulterError && limits.includes(err.code);

    next(
      Object.assign(
        new Error("Invalid task upload"),
        { status: tooLarge ? 413 : 400 },
      ),
    );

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
  return {
    data: file.buffer,
    contentType,
  };

}

export function readUploadedAttachment(file: Express.Multer.File) {
  const filename = win32.basename(file.originalname).trim();
  if (
    !file.buffer.length ||
    !filename ||
    filename === "." ||
    filename === ".." ||
    /\p{Cc}/u.test(filename)
  ) {
    throw Object.assign(new Error("Invalid attachment"), { status: 400 });
  }

  return {
    filename,
    data: file.buffer,
  };

}

function setFileHeaders(res: Response, type: string) {
  res.set({
    "Content-Type": type,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });

}

type StoredPhoto = {
  data?: Buffer | null;
  contentType?: string | null;
};

type StoredAttachment = {
  data?: Buffer | null;
  filename?: string | null;
};

export function sendTaskAttachment(
  res: Response,
  attachment: StoredAttachment | null | undefined,
) {
  if (!attachment?.data?.length || !attachment.filename)
    return res.sendStatus(404);

  res.attachment(attachment.filename);
  setFileHeaders(res, "application/octet-stream");
  return res.send(attachment.data);
}

async function withLegacyPhoto(
  legacyUrl?: string | null,
  read?: (file: FileHandle, type: string, size: number) => Promise<void>,
) {
  // 이전 업로더가 발급한 이름만 열고 원래 파일명이나 확장자는 신뢰하지 않습니다.
  const name = /^\/uploads\/([a-f0-9]{10}\.[a-z0-9]+)$/i.exec(
    legacyUrl ?? "",
  )?.[1];

  if (!name) return false;

  const file = await open(
    new URL(name, legacyUploads),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  ).catch((error) => {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return null;
    throw error;
  });

  if (!file) return false;
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return false;

    const prefix = Buffer.alloc(12);
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
    const type = photoType(prefix.subarray(0, bytesRead));

    if (!type) return false;
    await read?.(file, type, stat.size);
    return true;
  } finally {
    await file.close();
  }
}

export async function hasTaskPhoto(
  photo: StoredPhoto | null | undefined,
  legacyUrl?: string | null,
) {
  if (photo?.data) return Boolean(photoType(photo.data));
  // 일반 작업 조회에서는 바이트를 제외하므로 업로드 시 확인한 형식을 사용한다.
  const types = ["image/png", "image/jpeg", "image/gif", "image/webp"];
  return types.includes(photo?.contentType ?? "") || withLegacyPhoto(legacyUrl);
}

export async function sendTaskPhoto(
  res: Response,
  photo: StoredPhoto | null | undefined,
  legacyUrl?: string | null,
) {
  if (photo?.data) {
    const type = photoType(photo.data);
    if (!type) return res.sendStatus(404);
    setFileHeaders(res, type);
    return res.send(photo.data);
  }

  const found = await withLegacyPhoto(legacyUrl, async (file, type, size) => {
    setFileHeaders(res, type);
    res.set("Content-Length", String(size));
    if (res.req.method === "HEAD") {
      res.end();
    } else {
      await pipeline(file.createReadStream({ start: 0 }), res);
    }
  });

  if (!found) return res.sendStatus(404);
}
