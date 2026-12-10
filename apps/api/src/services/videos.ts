import { createHmac, hkdfSync, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import {
  KEEP_HANDOVER_DAYS,
  MAX_VIDEO_BYTES,
  VIDEO_PART_BYTES,
  VIDEO_TYPES,
  RENTER_RECORD_DAYS_AFTER,
  addDays,
  type HandoverBy,
  type HandoverSide,
  type HandoverStage,
  type HandoverVideo,
  type VideoUrl,
} from "@kombi/shared";
import type { Config } from "../config";
import { schema, type Executor } from "../db";
import type { StoredVideo, VanRow } from "../db/schema";
import { HttpError } from "../errors";
import type { PhotoStorage } from "./storage";

const { bookings, handoverVideos, vans } = schema;
const EXT: Record<string, string> = { "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm" };

/** What a finished upload becomes. */
export type VideoTarget =
  | { kind: "spin"; vanId: string; spherical?: boolean }
  | { kind: "handover"; bookingId: string; stage: HandoverStage; side: HandoverSide; by: HandoverBy };

/** A started upload, signed so the browser can send its parts without logging in again. */
interface Ticket {
  key: string;
  uploadId: string;
  contentType: string;
  size: number;
  parts: number;
  /** Expires (ms since 1970). */
  exp: number;
  target: VideoTarget;
}

const TICKET_HOURS = 6;

/** The secret upload tickets are signed with. */
export function ticketSecret(config: Pick<Config, "DOCUMENTS_KEY" | "BACKBLAZE_APP_KEY">): Buffer {
  const secret = config.DOCUMENTS_KEY ?? config.BACKBLAZE_APP_KEY ?? "kombi.ba local development only";
  return Buffer.from(hkdfSync("sha256", secret, "kombi.ba", "video upload tickets v1", 32));
}

const sign = (secret: Buffer, body: string) => createHmac("sha256", secret).update(body).digest("base64url");

function readTicket(secret: Buffer, ticket: string): Ticket {
  const [body, sig] = ticket.split(".");
  const ok = body && sig && sig.length === 43 && timingSafeEqual(Buffer.from(sig), Buffer.from(sign(secret, body)));
  if (!ok) throw new HttpError(404, "upload_not_found", "Upload ne postoji. Pokušajte ponovo.");
  const t = JSON.parse(Buffer.from(body, "base64url").toString()) as Ticket;
  if (t.exp < Date.now()) throw new HttpError(410, "upload_expired", "Upload je istekao. Pokušajte ponovo.");
  return t;
}

/**
 * Starts an upload of a video of the given type and size for a target the
 * caller may change (checked by the caller). The answer tells the browser how
 * to send the parts.
 */
export async function startVideoUpload(
  storage: PhotoStorage,
  secret: Buffer,
  target: VideoTarget,
  input: { contentType: string; size: number },
): Promise<{ ticket: string; partSize: number; parts: number }> {
  const contentType = input.contentType.split(";")[0]!.trim().toLowerCase();
  if (!(VIDEO_TYPES as readonly string[]).includes(contentType)) throw new HttpError(415, "invalid_video", "Podržani su MP4, MOV i WebM videi.");
  if (!Number.isInteger(input.size) || input.size <= 0) throw new HttpError(400, "invalid_video", "Video je prazan.");
  if (input.size > MAX_VIDEO_BYTES) {
    throw new HttpError(413, "video_too_large", `Video je prevelik (najviše ${MAX_VIDEO_BYTES / 1024 / 1024} MB). Snimite kraći ili u manjoj rezoluciji.`);
  }
  const ext = EXT[contentType]!;
  const key =
    target.kind === "spin"
      ? `vans/${target.vanId}/video-${randomUUID()}.${ext}`
      : `handover/${target.bookingId}/${target.by}-${target.stage}-${target.side}-${randomUUID()}.${ext}`;
  const uploadId = await storage.startUpload(key, contentType);
  const parts = Math.ceil(input.size / VIDEO_PART_BYTES);
  const t: Ticket = { key, uploadId, contentType, size: input.size, parts, exp: Date.now() + TICKET_HOURS * 3600_000, target };
  const body = Buffer.from(JSON.stringify(t)).toString("base64url");
  return { ticket: `${body}.${sign(secret, body)}`, partSize: VIDEO_PART_BYTES, parts };
}

/** One part (1-based); every part is full size except the last. Answers the part's ETag. */
export async function uploadVideoPart(storage: PhotoStorage, secret: Buffer, ticket: string, n: number, body: Buffer): Promise<string> {
  const t = readTicket(secret, ticket);
  if (!Number.isInteger(n) || n < 1 || n > t.parts) throw new HttpError(400, "invalid_part", "Neispravan dio videa.");
  const expected = n < t.parts ? VIDEO_PART_BYTES : t.size - (t.parts - 1) * VIDEO_PART_BYTES;
  if (body.length !== expected) throw new HttpError(400, "invalid_part", "Dio videa nije stigao cijeli. Pokušajte ponovo.");
  return storage.uploadPart(t.key, t.uploadId, n, body);
}

/** Joins the parts and saves the video where it belongs; the old video it replaces is removed. */
export async function completeVideoUpload(
  db: Executor,
  storage: PhotoStorage,
  secret: Buffer,
  ticket: string,
  etags: string[],
): Promise<VideoTarget> {
  const t = readTicket(secret, ticket);
  if (etags.length !== t.parts) throw new HttpError(400, "invalid_part", "Nisu stigli svi dijelovi videa.");
  let size: number;
  try {
    size = await storage.completeUpload(t.key, t.uploadId, etags);
  } catch {
    throw new HttpError(400, "upload_failed", "Video se nije mogao sastaviti. Pokušajte ponovo.");
  }
  if (size !== t.size) {
    await storage.remove([t.key]).catch(() => {});
    throw new HttpError(400, "upload_failed", "Video nije stigao cijeli. Pokušajte ponovo.");
  }
  const video: StoredVideo = { key: t.key, contentType: t.contentType, size, ...(t.target.kind === "spin" && t.target.spherical ? { spherical: true } : {}) };
  const g = t.target;
  if (g.kind === "spin") {
    const [old] = await db.select({ v: vans.spinVideo }).from(vans).where(eq(vans.id, g.vanId));
    await db.update(vans).set({ spinVideo: video, updatedAt: sql`now()` }).where(eq(vans.id, g.vanId));
    if (old?.v && old.v.key !== video.key) await storage.remove([old.v.key]).catch((e) => console.error("[storage]", e));
  } else {
    const which = and(eq(handoverVideos.bookingId, g.bookingId), eq(handoverVideos.stage, g.stage), eq(handoverVideos.side, g.side), eq(handoverVideos.by, g.by));
    const [old] = await db.select().from(handoverVideos).where(which);
    await db
      .insert(handoverVideos)
      .values({ bookingId: g.bookingId, stage: g.stage, side: g.side, by: g.by, key: video.key, contentType: video.contentType, size })
      .onConflictDoUpdate({
        target: [handoverVideos.bookingId, handoverVideos.stage, handoverVideos.side, handoverVideos.by],
        set: { key: video.key, contentType: video.contentType, size, createdAt: sql`now()` },
      });
    if (old && old.key !== video.key) await storage.remove([old.key]).catch((e) => console.error("[storage]", e));
  }
  return g;
}

export const videoUrl = (storage: PhotoStorage, v: StoredVideo): VideoUrl => ({
  url: storage.url(v.key),
  contentType: v.contentType,
  ...(v.spherical ? { spherical: true } : {}),
});

/** Marks the van's walk-around video as a 360° video, or not. */
export async function setSpinVideoSpherical(db: Executor, van: VanRow, spherical: boolean): Promise<VanRow> {
  if (!van.spinVideo) throw new HttpError(404, "not_found", "Vozilo nema video.");
  const [row] = await db
    .update(vans)
    .set({ spinVideo: { ...van.spinVideo, spherical }, updatedAt: sql`now()` })
    .where(eq(vans.id, van.id))
    .returning();
  return row!;
}

export async function removeSpinVideo(db: Executor, storage: PhotoStorage, van: VanRow): Promise<VanRow> {
  const [row] = await db.update(vans).set({ spinVideo: null, updatedAt: sql`now()` }).where(eq(vans.id, van.id)).returning();
  if (van.spinVideo) await storage.remove([van.spinVideo.key]).catch((e) => console.error("[storage]", e));
  return row!;
}

export async function removeHandoverVideo(
  db: Executor,
  storage: PhotoStorage,
  bookingId: string,
  stage: HandoverStage,
  side: HandoverSide,
  by: HandoverBy = "owner",
) {
  const rows = await db
    .delete(handoverVideos)
    .where(and(eq(handoverVideos.bookingId, bookingId), eq(handoverVideos.stage, stage), eq(handoverVideos.side, side), eq(handoverVideos.by, by)))
    .returning();
  if (rows.length) await storage.remove(rows.map((r) => r.key)).catch((e) => console.error("[storage]", e));
}

/** The handover videos of these bookings, by booking. */
export async function handoverOf(db: Executor, storage: PhotoStorage, bookingIds: string[]): Promise<Map<string, HandoverVideo[]>> {
  const out = new Map<string, HandoverVideo[]>();
  if (!bookingIds.length) return out;
  const rows = await db.select().from(handoverVideos).where(inArray(handoverVideos.bookingId, bookingIds));
  for (const r of rows) {
    const v: HandoverVideo = { id: r.id, stage: r.stage, side: r.side, by: r.by, url: storage.url(r.key), contentType: r.contentType, createdAt: r.createdAt.toISOString() };
    out.set(r.bookingId, [...(out.get(r.bookingId) ?? []), v]);
  }
  return out;
}

/** When the customer may film the vehicle at return: from the pickup day until a few days after the return day. */
export function renterRecording(b: { status: string; start: string; end: string }, today: string) {
  const until = addDays(b.end, RENTER_RECORD_DAYS_AFTER);
  return { open: b.status === "confirmed" && today >= b.start && today <= until, from: b.start, until };
}

/** Deletes handover videos KEEP_HANDOVER_DAYS after the return. */
export async function purgeHandover(db: Executor, storage: PhotoStorage, today: string): Promise<number> {
  const rows = await db
    .select({ id: handoverVideos.id, key: handoverVideos.key })
    .from(handoverVideos)
    .innerJoin(bookings, eq(bookings.id, handoverVideos.bookingId))
    .where(lt(bookings.end, sql`${today}::date - ${KEEP_HANDOVER_DAYS}::int`));
  if (!rows.length) return 0;
  await storage.remove(rows.map((r) => r.key));
  await db.delete(handoverVideos).where(inArray(handoverVideos.id, rows.map((r) => r.id)));
  return rows.length;
}
