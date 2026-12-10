import { randomUUID } from "node:crypto";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import sharp from "sharp";
import type { Config } from "../config";
import type { StoredPhoto } from "../db/schema";
import { HttpError } from "../errors";

export interface PhotoStorage {
  /** `private`: not to be cached anywhere (customers' documents). */
  put(key: string, body: Buffer, contentType: string, opts?: { private?: boolean }): Promise<void>;
  /**
   * A large file (a video) in parts: start, send the parts (any order), then
   * complete, which joins them and gives the file's size; or abort.
   */
  startUpload(key: string, contentType: string): Promise<string>;
  uploadPart(key: string, uploadId: string, partNumber: number, body: Buffer): Promise<string>;
  completeUpload(key: string, uploadId: string, etags: string[]): Promise<number>;
  abortUpload(key: string, uploadId: string): Promise<void>;
  /** The stored bytes, or null when there is no such file. */
  get(key: string): Promise<Buffer | null>;
  remove(keys: string[]): Promise<void>;
  url(key: string): string;
}

/** Backblaze B2 through its S3-compatible API. */
export function backblazeStorage(config: Config): PhotoStorage {
  const bucket = config.BACKBLAZE_BUCKET_NAME!;
  const client = new S3Client({
    endpoint: config.BACKBLAZE_ENDPOINT,
    region: config.BACKBLAZE_REGION ?? "us-east-1",
    credentials: { accessKeyId: config.BACKBLAZE_KEY_ID!, secretAccessKey: config.BACKBLAZE_APP_KEY! },
    // Newer AWS SDKs send streamed uploads (videos) as "aws-chunked" with a
    // trailing checksum, which Backblaze rejects. Checksums only where S3 requires them.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  const host = new URL(config.BACKBLAZE_ENDPOINT!).host; // s3.<region>.backblazeb2.com
  const base = (config.BACKBLAZE_PUBLIC_URL ?? `https://${bucket}.${host}`).replace(/\/$/, "");
  return {
    async put(key, body, contentType, opts) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          // Keys are unique per upload, so browsers and CDNs may keep them forever.
          CacheControl: opts?.private ? "private, no-store" : "public, max-age=31536000, immutable",
        }),
      );
    },
    async startUpload(key, contentType) {
      const out = await client.send(
        new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: contentType, CacheControl: "public, max-age=31536000, immutable" }),
      );
      return out.UploadId!;
    },
    async uploadPart(key, uploadId, partNumber, body) {
      const out = await client.send(new UploadPartCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: partNumber, Body: body }));
      return out.ETag!;
    },
    async completeUpload(key, uploadId, etags) {
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: etags.map((ETag, i) => ({ ETag, PartNumber: i + 1 })) },
        }),
      );
      const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return head.ContentLength ?? 0;
    },
    async abortUpload(key, uploadId) {
      await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }));
    },
    async get(key) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return out.Body ? Buffer.from(await out.Body.transformToByteArray()) : null;
      } catch (e) {
        if ((e as { name?: string }).name === "NoSuchKey") return null;
        throw e;
      }
    },
    async remove(keys) {
      if (!keys.length) return;
      await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.map((Key) => ({ Key })) } }));
    },
    url: (key) => `${base}/${key}`,
  };
}

/** Keeps photos in memory; for development without Backblaze, and for tests. */
export function memoryStorage(): PhotoStorage & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  const uploads = new Map<string, Map<number, Buffer>>();
  return {
    files,
    async put(key, body) {
      files.set(key, body);
    },
    async startUpload() {
      const id = randomUUID();
      uploads.set(id, new Map());
      return id;
    },
    async uploadPart(_key, uploadId, n, body) {
      const parts = uploads.get(uploadId);
      if (!parts) throw new Error("no such upload");
      parts.set(n, Buffer.from(body));
      return `"etag-${n}-${body.length}"`;
    },
    async completeUpload(key, uploadId, etags) {
      const parts = uploads.get(uploadId);
      if (!parts || etags.some((_, i) => !parts.has(i + 1))) throw new Error("missing parts");
      const file = Buffer.concat(etags.map((_, i) => parts.get(i + 1)!));
      files.set(key, file);
      uploads.delete(uploadId);
      return file.length;
    },
    async abortUpload(_key, uploadId) {
      uploads.delete(uploadId);
    },
    async get(key) {
      return files.get(key) ?? null;
    },
    async remove(keys) {
      for (const k of keys) files.delete(k);
    },
    // Served by the API itself (see app.ts), through the website's /api proxy.
    url: (key) => `/api/dev-photos/${key}`,
  };
}

export function createStorage(config: Config): PhotoStorage {
  if (config.BACKBLAZE_ENDPOINT && config.BACKBLAZE_KEY_ID && config.BACKBLAZE_APP_KEY && config.BACKBLAZE_BUCKET_NAME) {
    return backblazeStorage(config);
  }
  if (config.NODE_ENV !== "test") console.warn("[storage] Backblaze is not configured — photos are kept in memory only.");
  return memoryStorage();
}

/**
 * Turns an upload into a large photo and a thumbnail (WebP), stores both and
 * returns their keys. Photos are rotated upright, and sharp drops all metadata
 * by default, so GPS location and camera details from phones are not published.
 * A "whole" thumbnail keeps the full picture (for the 360° view on phones)
 * instead of cropping it to 4:3.
 */
export async function storePhoto(
  storage: PhotoStorage,
  vanId: string,
  input: Buffer,
  thumbFit: "crop" | "whole" = "crop",
): Promise<StoredPhoto> {
  const image = sharp(input, { limitInputPixels: 50_000_000, failOn: "error" }).rotate();
  let meta;
  try {
    meta = await image.metadata();
  } catch {
    throw new HttpError(400, "invalid_image", "Datoteka nije slika ili je oštećena.");
  }
  if (!meta.format || !["jpeg", "png", "webp", "avif"].includes(meta.format)) {
    throw new HttpError(400, "invalid_image", "Podržane su JPG, PNG i WebP slike.");
  }
  let large, thumb;
  try {
    [large, thumb] = await Promise.all([
      image.clone().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer({ resolveWithObject: true }),
      (thumbFit === "crop"
        ? image.clone().resize({ width: 640, height: 480, fit: "cover" })
        : image.clone().resize({ width: 800, height: 800, fit: "inside", withoutEnlargement: true })
      )
        .webp({ quality: 75 })
        .toBuffer(),
    ]);
  } catch {
    throw new HttpError(400, "invalid_image", "Slika se ne može obraditi. Pokušajte s JPG datotekom.");
  }
  const id = randomUUID();
  const photo: StoredPhoto = {
    id,
    key: `vans/${vanId}/${id}.webp`,
    thumbKey: `vans/${vanId}/${id}-thumb.webp`,
    width: large.info.width,
    height: large.info.height,
  };
  await Promise.all([
    storage.put(photo.key, large.data, "image/webp"),
    storage.put(photo.thumbKey, thumb, "image/webp"),
  ]);
  return photo;
}
