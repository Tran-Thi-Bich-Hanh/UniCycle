import { PrismaClient } from "@prisma/client";
import { buildListingSearchText } from "../lib/utils/listing-search";

const prisma = new PrismaClient();
const BATCH_SIZE = 100;

async function main() {
  console.log("Bắt đầu backfill Listing.searchText trong PostgreSQL...");

  let cursorId: string | undefined;
  let scannedCount = 0;
  let updatedCount = 0;

  while (true) {
    const listings = await prisma.listing.findMany({
      take: BATCH_SIZE,
      ...(cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
      orderBy: { id: "asc" },
      select: {
        id: true,
        title: true,
        description: true,
        searchText: true,
        category: { select: { name: true } },
        school: { select: { name: true, shortName: true } },
      },
    });

    if (listings.length === 0) break;

    for (const listing of listings) {
      scannedCount++;
      const computed = buildListingSearchText({
        title: listing.title,
        description: listing.description,
        categoryName: listing.category?.name,
        schoolName: listing.school?.name,
        schoolShortName: listing.school?.shortName,
      });

      if (listing.searchText !== computed) {
        await prisma.listing.update({
          where: { id: listing.id },
          data: { searchText: computed },
        });
        updatedCount++;
      }
    }

    cursorId = listings[listings.length - 1].id;
  }

  console.log(
    `Hoàn tất backfill Listing.searchText: đã quét ${scannedCount} tin đăng, cập nhật ${updatedCount} tin.`
  );
}

main()
  .catch((err) => {
    console.error("Lỗi backfill Listing.searchText:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
