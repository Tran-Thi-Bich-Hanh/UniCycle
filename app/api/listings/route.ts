import { after, NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { checkProhibitedContent } from "@/lib/utils/prohibited-words";
import { buildListingSearchText } from "@/lib/utils/listing-search";
import { FALLBACK_PRODUCTS } from "@/lib/data/mock-fallback";
import { processItemChainQueue } from "@/lib/blockchain/relayer";
import { isAllowedImageUrl } from "@/lib/storage/supabase-storage";
import {
  ListingSortOption,
  queryMarketplaceListings,
  SCHOOL_CODE_TO_SHORTNAME,
} from "@/lib/data/marketplace";

function parseOptionalInt(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizeSortOption(value: string | null): ListingSortOption {
  if (value === "newest" || value === "price_asc" || value === "price_desc") {
    return value;
  }
  return "verified_priority";
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim();
  const category = searchParams.get("category") || undefined;
  const campus = searchParams.get("campus") || undefined;
  const minPrice = parseOptionalInt(searchParams.get("minPrice"));
  const maxPrice = parseOptionalInt(searchParams.get("maxPrice"));
  const conditionParam = searchParams.get("condition");
  const conditions =
    conditionParam && conditionParam !== "all"
      ? conditionParam
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean)
      : undefined;
  const isFree = searchParams.get("isFree") === "true";
  const hasPassport = searchParams.get("hasPassport") === "true";
  const verifiedOnly = searchParams.get("verifiedOnly") === "true";
  const multiOwner = searchParams.get("multiOwner") === "true";
  const sort = normalizeSortOption(searchParams.get("sort"));
  const page = parseOptionalInt(searchParams.get("page")) ?? 1;
  const limit = parseOptionalInt(searchParams.get("limit")) ?? 24;

  try {
    const result = await queryMarketplaceListings({
      q,
      category,
      campus,
      minPrice,
      maxPrice,
      conditions,
      isFree,
      hasPassport,
      verifiedOnly,
      multiOwner,
      sort,
      page,
      limit,
    });

    return NextResponse.json(result);
  } catch (error) {
    console.warn("⚠️ Lỗi truy vấn Database /api/listings (dùng fallback):", error);
    return NextResponse.json({
      listings: FALLBACK_PRODUCTS,
      total: FALLBACK_PRODUCTS.length,
      page: 1,
      limit,
      totalPages: 1,
      hasMore: false,
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    // 1. Kiểm tra đăng nhập (BR01)
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json(
        { error: "Vui lòng đăng nhập để đăng tin bán món đồ." },
        { status: 401 }
      );
    }

    // 2. Đọc payload
    const body = await req.json();
    const {
      title,
      categoryId,
      price,
      isFree,
      condition,
      description,
      schoolId,
      zaloPhone,
      hidePhone,
      showNameOnPassport,
      resellItemId,
      images,
    } = body;

    // 3. Kiểm tra các trường bắt buộc (BR02)
    if (!title || typeof title !== "string" || title.trim().length < 5) {
      return NextResponse.json(
        { error: "Tiêu đề món đồ cần ít nhất 5 ký tự để người mua dễ nhận biết." },
        { status: 400 }
      );
    }

    if (!categoryId || typeof categoryId !== "string") {
      return NextResponse.json(
        { error: "Vui lòng chọn danh mục cho món đồ." },
        { status: 400 }
      );
    }

    if (!condition || typeof condition !== "string") {
      return NextResponse.json(
        { error: "Vui lòng chọn tình trạng món đồ (Hạng A, Hạng B hoặc Hạng C)." },
        { status: 400 }
      );
    }

    if (!description || typeof description !== "string" || description.trim().length < 10) {
      return NextResponse.json(
        { error: "Mô tả chi tiết món đồ cần ít nhất 10 ký tự." },
        { status: 400 }
      );
    }

    if (!schoolId || typeof schoolId !== "string") {
      return NextResponse.json(
        { error: "Vui lòng chọn trường đại học hoặc khu ký túc xá giao dịch." },
        { status: 400 }
      );
    }

    if (!zaloPhone || typeof zaloPhone !== "string" || !/^(0[3|5|7|8|9])[0-9]{8}$/.test(zaloPhone.trim())) {
      return NextResponse.json(
        { error: "Số điện thoại Zalo không đúng định dạng 10 chữ số (VD: 0987654321)." },
        { status: 400 }
      );
    }

    if (!images || !Array.isArray(images) || images.length < 1) {
      return NextResponse.json(
        { error: "Vui lòng tải lên ít nhất 1 hình ảnh thật của món đồ." },
        { status: 400 }
      );
    }

    if (images.length > 5) {
      return NextResponse.json(
        { error: "Mỗi tin đăng được tối đa 5 hình ảnh thật theo quy định." },
        { status: 400 }
      );
    }

    for (const img of images) {
      if (
        !img ||
        typeof img.url !== "string" ||
        !isAllowedImageUrl(img.url, { allowPrivateRef: false })
      ) {
        return NextResponse.json(
          {
            error:
              "Định dạng đường dẫn hình ảnh không hợp lệ (không hỗ trợ Base64 trực tiếp). Vui lòng tải ảnh qua hệ thống lưu trữ.",
          },
          { status: 400 }
        );
      }
    }

    // 4. Kiểm tra từ khóa hàng cấm (BR17)
    const prohibitedWord = checkProhibitedContent(`${title} ${description}`);
    if (prohibitedWord) {
      return NextResponse.json(
        {
          error: `Tin đăng chứa từ khóa thuộc danh mục cấm: "${prohibitedWord}". UniCycle nghiêm cấm giao dịch chất kích thích, cồn, vũ khí hoặc giấy tờ giả trong môi trường học đường.`,
        },
        { status: 400 }
      );
    }

    // 5. Tính toán giá và quà tặng 0đ
    const numericPrice = isFree ? 0 : Math.max(0, parseInt(String(price)) || 0);
    const finalIsFree = isFree === true || numericPrice === 0;

    // 6. Thời hạn tin đăng: 30 ngày (BR15)
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    const shouldEnablePassport = true;

    // 7. Phân giải khóa ngoại thực tế trong PostgreSQL (User, Category, School), kiểm tra BR16 và ghi DB qua Transaction
    let createdListing = null;
    let finalPassportId: string | null = null;
    let finalItemId: string | null = null;

    try {
      // 7a. Tìm hoặc đồng bộ người bán trong DB theo id hoặc email
      let dbSeller = await prisma.user.findFirst({
        where: {
          OR: [{ id: user.id }, { email: user.email }],
        },
        select: { id: true },
      });

      if (!dbSeller) {
        dbSeller = await prisma.user.create({
          data: {
            email: user.email,
            displayName: user.displayName || "Sinh viên UniCycle",
            avatarUrl: user.avatarUrl || null,
            authProvider: "email",
            role: user.role === "ADMIN" ? "ADMIN" : "USER",
            isStudentVerified: Boolean(user.isStudentVerified),
            studentVerifiedAt: user.isStudentVerified ? new Date() : null,
            dorm: user.dorm || null,
            reputationScore: user.reputationScore || 5.0,
          },
          select: { id: true },
        });
      }

      const sellerDbId = dbSeller.id;

      // 7b. Phân giải Category theo UUID id hoặc slug (VD: "giao-trinh-sach")
      const dbCategory = await prisma.category.findFirst({
        where: {
          OR: [{ id: categoryId }, { slug: categoryId }],
        },
        select: { id: true, name: true },
      });

      if (!dbCategory) {
        return NextResponse.json(
          { error: "Danh mục sản phẩm không tồn tại trong hệ thống." },
          { status: 400 }
        );
      }

      // 7c. Phân giải School theo UUID id hoặc mã ngắn (VD: "ktx-b" -> "KTX Khu B")
      const mappedShortName = SCHOOL_CODE_TO_SHORTNAME[schoolId];
      const dbSchool = await prisma.school.findFirst({
        where: {
          OR: [
            { id: schoolId },
            ...(mappedShortName ? [{ shortName: mappedShortName }] : []),
            { shortName: { contains: schoolId, mode: "insensitive" } },
            { name: { contains: schoolId, mode: "insensitive" } },
          ],
        },
        select: { id: true, name: true, shortName: true },
      });

      const resolvedCategoryId = dbCategory.id;
      const resolvedSchoolId = dbSchool?.id || null;
      const listingSearchText = buildListingSearchText({
        title: title.trim(),
        description: description.trim(),
        categoryName: dbCategory.name,
        schoolName: dbSchool?.name,
        schoolShortName: dbSchool?.shortName,
      });

      // 7d. Kiểm tra giới hạn 10 tin/ngày (BR16)
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const todayListingsCount = await prisma.listing.count({
        where: {
          sellerId: sellerDbId,
          createdAt: {
            gte: yesterday,
          },
        },
      });

      if (todayListingsCount >= 10) {
        return NextResponse.json(
          {
            error: "Bạn đã đạt giới hạn tối đa 10 tin đăng trong vòng 24 giờ theo quy định chống spam.",
          },
          { status: 429 }
        );
      }

      const txResult = await prisma.$transaction(async (tx) => {
        let createdItem = null;
        let generatedPassportId: string | null = null;

        // Nếu là luồng Bán Lại (Resell) món đồ đang sở hữu (BR24, BR25, BR33)
        if (resellItemId) {
          const existingItem = await tx.item.findUnique({
            where: { id: resellItemId },
            include: {
              listings: {
                where: {
                  status: { in: ["AVAILABLE", "RESERVED"] },
                },
              },
              owners: {
                where: { userId: sellerDbId },
                orderBy: { seq: "desc" },
                take: 1,
              },
            },
          });

          if (!existingItem) {
            throw new Error("Không tìm thấy món đồ gốc để đăng bán lại.");
          }

          if (existingItem.currentOwnerId !== sellerDbId) {
            throw new Error("Chỉ chủ sở hữu hiện tại mới có quyền đăng bán lại món đồ này.");
          }

          if (existingItem.passportStatus === "FLAGGED") {
            throw new Error(
              "Hộ chiếu món đồ này hiện đang bị gắn cờ cảnh báo vi phạm, không thể đăng bán lại."
            );
          }

          if (existingItem.passportStatus === "ARCHIVED_OWNER_DELETED") {
            throw new Error(
              "Hộ chiếu món đồ này đang ở trạng thái lưu trữ đóng băng do tài khoản chủ cũ đã xóa."
            );
          }

          if (existingItem.listings.length > 0) {
            throw new Error("Món đồ này hiện đang có tin đăng mở bán hoặc đang giữ chỗ trên sàn.");
          }

          // Cập nhật tùy chọn hiển thị tên nếu người dùng thay đổi (BR29)
          if (existingItem.owners[0] && typeof showNameOnPassport === "boolean") {
            await tx.passportOwner.update({
              where: { id: existingItem.owners[0].id },
              data: { showName: Boolean(showNameOnPassport) },
            });
          }

          createdItem = existingItem;
          generatedPassportId = existingItem.passportId;
        } else if (shouldEnablePassport) {
          generatedPassportId = "0x" + crypto.randomBytes(32).toString("hex");
          const itemSalt = crypto.randomBytes(16).toString("hex");
          const itemCommit = crypto
            .createHash("sha256")
            .update(`${generatedPassportId}:${title}:${resolvedCategoryId}:${itemSalt}`)
            .digest("hex");

          createdItem = await tx.item.create({
            data: {
              categoryId: resolvedCategoryId,
              currentOwnerId: sellerDbId,
              passportEnabled: true,
              passportId: generatedPassportId,
              identityLevel: "LIGHT",
              itemCommit,
              itemSalt,
              passportStatus: "ACTIVE",
            },
          });

          // Tạo Đời chủ #1 (BR29: showName theo lựa chọn, mặc định false)
          const ownerHash = "0x" + crypto.randomBytes(32).toString("hex");
          await tx.passportOwner.create({
            data: {
              itemId: createdItem.id,
              seq: 1,
              userId: sellerDbId,
              ownerHash,
              showName: Boolean(showNameOnPassport),
              since: new Date(),
            },
          });

          // Tạo sự kiện REGISTERED
          await tx.passportEvent.create({
            data: {
              itemId: createdItem.id,
              seq: 1,
              eventType: "REGISTERED",
              toOwnerHash: ownerHash,
              transferKind: "SALE",
              confirmationLevel: "BOTH",
            },
          });

          // Xếp hàng giao dịch REGISTER cho Avalanche Fuji Relayer (BR28)
          const payloadHash =
            "0x" +
            crypto
              .createHash("sha256")
              .update(`REGISTER:${createdItem.id}:${generatedPassportId}`)
              .digest("hex");

          await tx.chainTx.create({
            data: {
              itemId: createdItem.id,
              kind: "REGISTER",
              payloadHash,
              status: "QUEUED",
            },
          });
        }

        const listing = await tx.listing.create({
          data: {
            itemId: createdItem?.id || null,
            sellerId: sellerDbId,
            schoolId: resolvedSchoolId,
            categoryId: resolvedCategoryId,
            title: title.trim(),
            description: description.trim(),
            searchText: listingSearchText,
            price: numericPrice,
            isFree: finalIsFree,
            condition,
            zaloPhone: zaloPhone.trim(),
            hidePhone: Boolean(hidePhone),
            status: "AVAILABLE",
            expiresAt,
            images: {
              create: images.map((img: { url: string; sha256?: string }, idx: number) => ({
                url: img.url,
                sha256: img.sha256 || null,
                position: idx,
              })),
            },
          },
          include: {
            images: true,
            school: true,
            category: true,
            item: true,
          },
        });

        return {
          listing,
          passportId: generatedPassportId,
          itemId: createdItem?.id || null,
        };
      });

      createdListing = txResult.listing;
      finalPassportId = txResult.passportId;
      finalItemId = txResult.itemId;
    } catch (dbError) {
      if (
        dbError instanceof Error &&
        (dbError.message.includes("BR") ||
          dbError.message.includes("Không tìm thấy món đồ") ||
          dbError.message.includes("quyền"))
      ) {
        return NextResponse.json(
          { error: dbError.message },
          { status: 400 }
        );
      }
      console.error("❌ Lỗi Prisma khi tạo tin đăng:", dbError);
      return NextResponse.json(
        {
          error:
            "Không thể lưu tin đăng vào cơ sở dữ liệu. Vui lòng kiểm tra kết nối và thử lại.",
        },
        { status: 500 }
      );
    }

    const willQueueChain = Boolean(finalItemId && finalPassportId);
    if (finalItemId && finalPassportId) {
      const itemIdToSync = finalItemId;
      after(async () => {
        try {
          await processItemChainQueue(itemIdToSync);
        } catch (chainErr) {
          console.warn("⚠️ Lỗi nền (after) phát sóng giao dịch Passport lên Fuji:", chainErr);
        }
      });
    }

    return NextResponse.json(
      {
        message: "Đăng tin bán món đồ thành công!",
        listing: createdListing,
        passportId: finalPassportId,
        txHash: null,
        snowtraceUrl: null,
        chainSyncStatus: willQueueChain ? "QUEUED" : null,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Lỗi xử lý POST /api/listings:", error);
    return NextResponse.json(
      { error: "Đã xảy ra lỗi máy chủ trong quá trình đăng tin." },
      { status: 500 }
    );
  }
}
