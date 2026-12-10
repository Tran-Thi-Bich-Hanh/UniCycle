import crypto from "crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const PUBLIC_BUCKET = "unicycle-public";
export const PRIVATE_BUCKET = "unicycle-private";

export type ImageUploadPurpose = "listing" | "avatar" | "student_card";

export interface UploadedImageInfo {
  url: string;
  storageRef: string;
  bucket: string;
  path: string;
  sha256: string;
  size: number;
  contentType: string;
}

export class StorageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageValidationError";
  }
}

const MAX_BYTES_BY_PURPOSE: Record<ImageUploadPurpose, number> = {
  avatar: 1 * 1024 * 1024, // 1 MB
  listing: 3 * 1024 * 1024, // 3 MB
  student_card: 3 * 1024 * 1024, // 3 MB
};

const ensuredBuckets = new Set<string>();

function getSupabaseAdminClient(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Thiếu cấu hình NEXT_PUBLIC_SUPABASE_URL hoặc SUPABASE_SERVICE_ROLE_KEY cho Supabase Storage."
    );
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

function detectImageFormat(
  buffer: Buffer
): { mimeType: "image/jpeg" | "image/png" | "image/webp"; ext: "jpg" | "png" | "webp" } | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: "png" };
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mimeType: "image/webp", ext: "webp" };
  }

  return null;
}

async function ensureBucketExists(
  client: SupabaseClient,
  bucketName: string,
  isPublic: boolean
): Promise<void> {
  if (ensuredBuckets.has(bucketName)) return;

  const { data: existing, error: getError } = await client.storage.getBucket(bucketName);
  if (existing && !getError) {
    ensuredBuckets.add(bucketName);
    return;
  }

  const { error: createError } = await client.storage.createBucket(bucketName, {
    public: isPublic,
    fileSizeLimit: 3 * 1024 * 1024,
    allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
  });

  if (
    createError &&
    !createError.message.toLowerCase().includes("already exists")
  ) {
    throw new Error(`Không thể khởi tạo bucket ${bucketName}: ${createError.message}`);
  }

  ensuredBuckets.add(bucketName);
}

function sanitizePathSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "user";
}

export function getStudentCardPrefixForUser(userId: string): string {
  return `student-cards/${sanitizePathSegment(userId)}/`;
}

export function parseStorageTarget(
  urlOrRef?: string | null
): { bucket: string; path: string } | null {
  if (!urlOrRef || typeof urlOrRef !== "string") return null;
  const trimmed = urlOrRef.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("javascript:")) {
    return null;
  }

  // 1. Tham chiếu nội bộ dạng storage://<bucket>/<path>
  if (trimmed.startsWith("storage://")) {
    const rest = trimmed.slice("storage://".length);
    const slashIdx = rest.indexOf("/");
    if (slashIdx <= 0) return null;
    const bucket = rest.slice(0, slashIdx);
    const objectPath = rest.slice(slashIdx + 1);
    if (
      (bucket !== PUBLIC_BUCKET && bucket !== PRIVATE_BUCKET) ||
      !objectPath ||
      objectPath.includes("..")
    ) {
      return null;
    }
    return { bucket, path: objectPath };
  }

  // 2. Public hoặc Signed URL từ Supabase Storage
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    try {
      const parsedUrl = new URL(trimmed);
      const configuredUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
      if (configuredUrl) {
        const expectedHost = new URL(configuredUrl).hostname;
        if (parsedUrl.hostname !== expectedHost) {
          return null;
        }
      }

      const marker = "/storage/v1/object/";
      const idx = parsedUrl.pathname.indexOf(marker);
      if (idx === -1) return null;

      const afterMarker = parsedUrl.pathname.slice(idx + marker.length);
      const segments = afterMarker.split("/").filter(Boolean);
      // Dạng /storage/v1/object/public/<bucket>/<path...> hoặc /sign/<bucket>/<path...>
      if (segments.length < 3) return null;
      const mode = segments[0];
      if (!["public", "authenticated", "sign"].includes(mode)) return null;

      const bucket = segments[1];
      const objectPath = decodeURIComponent(segments.slice(2).join("/"));
      if (
        (bucket !== PUBLIC_BUCKET && bucket !== PRIVATE_BUCKET) ||
        !objectPath ||
        objectPath.includes("..")
      ) {
        return null;
      }

      return { bucket, path: objectPath };
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Tải buffer ảnh đã nén lên Supabase Storage (unicycle-public hoặc unicycle-private)
 */
export async function uploadImageBuffer(params: {
  buffer: Buffer;
  purpose: ImageUploadPurpose;
  userId: string;
}): Promise<UploadedImageInfo> {
  const { buffer, purpose, userId } = params;

  if (!buffer || buffer.length === 0) {
    throw new StorageValidationError("Tệp hình ảnh trống hoặc không hợp lệ.");
  }

  const maxBytes = MAX_BYTES_BY_PURPOSE[purpose];
  if (buffer.length > maxBytes) {
    const maxMb = (maxBytes / (1024 * 1024)).toFixed(0);
    throw new StorageValidationError(
      `Dung lượng ảnh vượt quá giới hạn tối đa ${maxMb}MB sau khi nén.`
    );
  }

  const detected = detectImageFormat(buffer);
  if (!detected) {
    throw new StorageValidationError(
      "Định dạng ảnh không được hỗ trợ. Chỉ chấp nhận JPEG, PNG hoặc WEBP."
    );
  }

  const isPublic = purpose !== "student_card";
  const bucket = isPublic ? PUBLIC_BUCKET : PRIVATE_BUCKET;
  const folder =
    purpose === "listing"
      ? "listings"
      : purpose === "avatar"
      ? "avatars"
      : "student-cards";
  const objectPath = `${folder}/${sanitizePathSegment(userId)}/${crypto.randomUUID()}.${detected.ext}`;

  const client = getSupabaseAdminClient();
  await ensureBucketExists(client, bucket, isPublic);

  const { error: uploadError } = await client.storage
    .from(bucket)
    .upload(objectPath, buffer, {
      contentType: detected.mimeType,
      upsert: false,
      cacheControl: isPublic ? "31536000" : "0",
    });

  if (uploadError) {
    throw new Error(`Không thể tải ảnh lên Supabase Storage: ${uploadError.message}`);
  }

  const sha256 =
    "0x" + crypto.createHash("sha256").update(buffer).digest("hex");

  const storageRef = isPublic
    ? client.storage.from(bucket).getPublicUrl(objectPath).data.publicUrl
    : `storage://${PRIVATE_BUCKET}/${objectPath}`;

  return {
    url: storageRef,
    storageRef,
    bucket,
    path: objectPath,
    sha256,
    size: buffer.length,
    contentType: detected.mimeType,
  };
}

/**
 * Chuyển đổi tham chiếu private `storage://unicycle-private/...` thành Signed URL ngắn hạn
 */
export async function createPrivateSignedUrl(
  storageRefOrUrl?: string | null,
  expiresInSeconds = 900
): Promise<string | null> {
  if (!storageRefOrUrl) return null;
  const trimmed = storageRefOrUrl.trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith("storage://")) {
    return trimmed;
  }

  const target = parseStorageTarget(trimmed);
  if (!target) return null;

  try {
    const client = getSupabaseAdminClient();
    const { data, error } = await client.storage
      .from(target.bucket)
      .createSignedUrl(target.path, expiresInSeconds);

    if (error || !data?.signedUrl) {
      console.warn("⚠️ Không thể tạo Signed URL cho ảnh riêng tư:", error?.message);
      return null;
    }

    return data.signedUrl;
  } catch (err) {
    console.warn("⚠️ Lỗi khi gọi createSignedUrl:", err);
    return null;
  }
}

/**
 * Xóa nhiều object trên Supabase Storage theo URL hoặc `storage://` ref (best-effort)
 */
export async function deleteStorageObjects(
  urlsOrRefs: Array<string | null | undefined>
): Promise<number> {
  const byBucket = new Map<string, Set<string>>();

  for (const item of urlsOrRefs) {
    const target = parseStorageTarget(item);
    if (!target) continue;
    let bucketPaths = byBucket.get(target.bucket);
    if (!bucketPaths) {
      bucketPaths = new Set<string>();
      byBucket.set(target.bucket, bucketPaths);
    }
    bucketPaths.add(target.path);
  }

  if (byBucket.size === 0) return 0;

  let deletedCount = 0;
  try {
    const client = getSupabaseAdminClient();
    for (const [bucket, pathSet] of byBucket.entries()) {
      const paths = Array.from(pathSet);
      const { error } = await client.storage.from(bucket).remove(paths);
      if (error) {
        console.warn(`⚠️ Không thể xóa file trên bucket ${bucket}:`, error.message);
      } else {
        deletedCount += paths.length;
      }
    }
  } catch (err) {
    console.warn("⚠️ Lỗi dọn dẹp file trên Supabase Storage:", err);
  }

  return deletedCount;
}

/**
 * Xóa một object trên Supabase Storage theo URL hoặc `storage://` ref (best-effort)
 */
export async function deleteStorageObject(
  urlOrRef?: string | null
): Promise<boolean> {
  const count = await deleteStorageObjects([urlOrRef]);
  return count > 0;
}

/**
 * Kiểm tra URL/tham chiếu ảnh an toàn, chặn Base64 `data:image/` và `javascript:`
 */
export function isAllowedImageUrl(
  url: string,
  options?: { allowPrivateRef?: boolean; requiredPrivatePrefix?: string }
): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return false;

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("data:") ||
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:")
  ) {
    return false;
  }

  if (trimmed.startsWith("storage://")) {
    if (!options?.allowPrivateRef) return false;
    const target = parseStorageTarget(trimmed);
    if (!target || target.bucket !== PRIVATE_BUCKET) return false;
    if (
      options.requiredPrivatePrefix &&
      !target.path.startsWith(options.requiredPrivatePrefix)
    ) {
      return false;
    }
    return true;
  }

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return true;
  }

  if (lower.startsWith("https://")) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "https:";
    } catch {
      return false;
    }
  }

  return false;
}
