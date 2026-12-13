import { win32 } from "node:path";
import type { RequestHandler, Response } from "express";
import multer from "multer";

const maxFileSize = 5 * 1024 * 1024;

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

export function hasTaskPhoto(photo: StoredPhoto | null | undefined) {
  if (photo?.data) return Boolean(photoType(photo.data));
  const types = ["image/png", "image/jpeg", "image/gif", "image/webp"];
  return types.includes(photo?.contentType ?? "");
}

export function sendTaskPhoto(
  res: Response,
  photo: StoredPhoto | null | undefined,
) {
  if (!photo?.data) return res.sendStatus(404);
  const type = photoType(photo.data);
  if (!type) return res.sendStatus(404);
  setFileHeaders(res, type);
  return res.send(photo.data);
}
