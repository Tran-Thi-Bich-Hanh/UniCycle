import fs from "fs";
import path from "path";
import { PrismaClient } from "@prisma/client";
import { uploadImageBuffer } from "../lib/storage/supabase-storage";

function loadEnvFallback() {
  if (
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.SUPABASE_SERVICE_ROLE_KEY &&
    process.env.DATABASE_URL
  ) {
    return;
  }

  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

function decodeBase64DataUrl(dataUrl: string): Buffer | null {
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    dataUrl.trim()
  );
  if (!match) return null;
  const base64Body = match[2].replace(/\s+/g, "");
  if (!base64Body) return null;
  const buffer = Buffer.from(base64Body, "base64");
  return buffer.length > 0 ? buffer : null;
}

async function main() {
  loadEnvFallback();
  const isDryRun = process.argv.includes("--dry-run");
  const prisma = new PrismaClient();

  console.log(
    isDryRun
      ? "Chạy thử nghiệm (--dry-run) kiểm tra dữ liệu ảnh Base64 cũ trong PostgreSQL..."
      : "Bắt đầu di chuyển ảnh Base64 cũ từ PostgreSQL sang Supabase Storage..."
  );

  let listingScanned = 0;
  let listingMigrated = 0;
  let avatarScanned = 0;
  let avatarMigrated = 0;
  let cardScanned = 0;
  let cardMigrated = 0;
  let skippedOrFailed = 0;
  let freedBytes = 0;

  try {
    // 1. ListingImage.url
    const legacyListingImages = await prisma.listingImage.findMany({
      where: { url: { startsWith: "data:image/" } },
      select: {
        id: true,
        url: true,
        sha256: true,
        listing: { select: { sellerId: true } },
      },
    });

    for (const img of legacyListingImages) {
      listingScanned++;
      const buffer = decodeBase64DataUrl(img.url);
      if (!buffer) {
        skippedOrFailed++;
        continue;
      }
      freedBytes += img.url.length;
      if (isDryRun) continue;

      try {
        const uploaded = await uploadImageBuffer({
          buffer,
          purpose: "listing",
          userId: img.listing.sellerId,
        });
        await prisma.listingImage.update({
          where: { id: img.id },
          data: {
            url: uploaded.url,
            sha256: img.sha256 || uploaded.sha256,
          },
        });
        listingMigrated++;
      } catch (err) {
        skippedOrFailed++;
        console.warn(`⚠️ Không thể migrate ListingImage ${img.id}:`, err);
      }
    }

    // 2. User.avatarUrl
    const legacyAvatars = await prisma.user.findMany({
      where: { avatarUrl: { startsWith: "data:image/" } },
      select: { id: true, avatarUrl: true },
    });

    for (const user of legacyAvatars) {
      avatarScanned++;
      if (!user.avatarUrl) continue;
      const buffer = decodeBase64DataUrl(user.avatarUrl);
      if (!buffer) {
        skippedOrFailed++;
        continue;
      }
      freedBytes += user.avatarUrl.length;
      if (isDryRun) continue;

      try {
        const uploaded = await uploadImageBuffer({
          buffer,
          purpose: "avatar",
          userId: user.id,
        });
        await prisma.user.update({
          where: { id: user.id },
          data: { avatarUrl: uploaded.url },
        });
        avatarMigrated++;
      } catch (err) {
        skippedOrFailed++;
        console.warn(`⚠️ Không thể migrate avatar User ${user.id}:`, err);
      }
    }

    // 3. User.studentCardUrl
    const legacyCards = await prisma.user.findMany({
      where: { studentCardUrl: { startsWith: "data:image/" } },
      select: { id: true, studentCardUrl: true },
    });

    for (const user of legacyCards) {
      cardScanned++;
      if (!user.studentCardUrl) continue;
      const buffer = decodeBase64DataUrl(user.studentCardUrl);
      if (!buffer) {
        skippedOrFailed++;
        continue;
      }
      freedBytes += user.studentCardUrl.length;
      if (isDryRun) continue;

      try {
        const uploaded = await uploadImageBuffer({
          buffer,
          purpose: "student_card",
          userId: user.id,
        });
        await prisma.user.update({
          where: { id: user.id },
          data: { studentCardUrl: uploaded.storageRef },
        });
        cardMigrated++;
      } catch (err) {
        skippedOrFailed++;
        console.warn(`⚠️ Không thể migrate studentCard User ${user.id}:`, err);
      }
    }

    const freedMb = (freedBytes / (1024 * 1024)).toFixed(2);
    console.log("--- KẾT QUẢ MIGRATION ẢNH BASE64 ---");
    console.log(`ListingImage: quét ${listingScanned}, đã chuyển ${listingMigrated}`);
    console.log(`User.avatarUrl: quét ${avatarScanned}, đã chuyển ${avatarMigrated}`);
    console.log(`User.studentCardUrl: quét ${cardScanned}, đã chuyển ${cardMigrated}`);
    console.log(`Bỏ qua / lỗi: ${skippedOrFailed}`);
    console.log(
      isDryRun
        ? `Ước tính dung lượng Base64 có thể giải phóng khỏi PostgreSQL: ${freedMb} MB`
        : `Đã giải phóng khỏi PostgreSQL: ${freedMb} MB`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("❌ Lỗi thực thi migrate-base64-images:", err);
  process.exit(1);
});
