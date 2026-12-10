import { io } from "next/cache";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { ProductCardData } from "@/components/products/ProductCard";
import { CategoryItem } from "@/components/home/CategoryGrid";
import {
  formatCategoryCount,
  HEADER_CATEGORIES,
  syncCategoriesWithHeader,
} from "@/lib/constants/categories";
import {
  FALLBACK_CATEGORIES,
  FALLBACK_PRODUCTS,
  FALLBACK_SCHOOLS,
} from "@/lib/data/mock-fallback";
import { getPublicReviewCountsByUserIds } from "@/lib/utils/reputation";
import {
  buildConditionPrismaFilter,
  tokenizeSearchQuery,
} from "@/lib/utils/listing-search";

export const SCHOOL_CODE_TO_SHORTNAME: Record<string, string> = {
  "ktx-b": "KTX Khu B",
  "ktx-a": "KTX Khu A",
  hcmut: "ĐH Bách Khoa",
  hcmus: "ĐH KHTN",
  ueh: "UEH",
  uit: "ĐH CNTT",
};

export type ListingSortOption =
  | "verified_priority"
  | "newest"
  | "price_asc"
  | "price_desc";

export interface ListingQueryFilters {
  q?: string;
  category?: string;
  campus?: string;
  minPrice?: number;
  maxPrice?: number;
  conditions?: string[];
  isFree?: boolean;
  hasPassport?: boolean;
  verifiedOnly?: boolean;
  multiOwner?: boolean;
  sort?: ListingSortOption;
  page?: number;
  limit?: number;
}

export interface MarketplaceListingItem extends ProductCardData {
  description?: string;
  hidePhone?: boolean;
}

export interface PaginatedListingsResult {
  listings: MarketplaceListingItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasMore: boolean;
}

export interface MarketplaceSchoolOption {
  id: string;
  name: string;
  shortName: string;
}

export interface MarketplaceData {
  products: MarketplaceListingItem[];
  categories: CategoryItem[];
  schools: MarketplaceSchoolOption[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasMore: boolean;
}

function createInitialCountsBySlug(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const cat of HEADER_CATEGORIES) {
    counts[cat.slug] = 0;
  }
  return counts;
}

function computeCountsFromProducts(
  products: ProductCardData[]
): Record<string, number> {
  const counts = createInitialCountsBySlug();

  for (const product of products) {
    const slug = product.category?.slug;
    const isFreeItem =
      Boolean(product.isFree) ||
      product.price === 0 ||
      slug === "goc-0d-cho-tang";

    if (isFreeItem) {
      counts["goc-0d-cho-tang"] = (counts["goc-0d-cho-tang"] ?? 0) + 1;
    }

    if (slug && slug !== "goc-0d-cho-tang") {
      counts[slug] = (counts[slug] ?? 0) + 1;
    }
  }

  return counts;
}

/**
 * Đếm số lượng tin đang mở bán (AVAILABLE & còn hạn) theo từng slug danh mục từ PostgreSQL.
 * Riêng `goc-0d-cho-tang` đếm tất cả tin miễn phí 0đ hoặc thuộc danh mục Góc Cho Tặng.
 */
export async function getCategoryListingCounts(): Promise<
  Record<string, number>
> {
  await io();
  const countsBySlug = createInitialCountsBySlug();

  try {
    const now = new Date();
    const [dbCategories, groupedCounts, freeCount] = await Promise.all([
      prisma.category.findMany({
        select: { id: true, slug: true },
      }),
      prisma.listing.groupBy({
        by: ["categoryId"],
        where: {
          status: "AVAILABLE",
          expiresAt: { gt: now },
        },
        _count: {
          _all: true,
        },
      }),
      prisma.listing.count({
        where: {
          status: "AVAILABLE",
          expiresAt: { gt: now },
          OR: [
            { isFree: true },
            { price: 0 },
            { category: { slug: "goc-0d-cho-tang" } },
          ],
        },
      }),
    ]);

    const slugById = new Map(dbCategories.map((c) => [c.id, c.slug]));
    for (const row of groupedCounts) {
      const slug = slugById.get(row.categoryId);
      if (slug && slug !== "goc-0d-cho-tang") {
        countsBySlug[slug] = row._count._all;
      }
    }

    countsBySlug["goc-0d-cho-tang"] = freeCount;
    return countsBySlug;
  } catch (error) {
    console.warn("⚠️ Lỗi đếm tin theo danh mục (dùng dữ liệu mẫu):", error);
    return computeCountsFromProducts(FALLBACK_PRODUCTS);
  }
}

/**
 * Truy vấn danh sách tin đăng hoàn toàn ở tầng PostgreSQL:
 * - Tìm kiếm đa từ khóa không dấu qua Listing.searchText
 * - Lọc multiOwner (>= 2 đời chủ) qua quan hệ item.owners.some({ seq: { gte: 2 } })
 * - Lọc danh mục, khu vực, khoảng giá, tình trạng (Hạng A/B/C), SV xác minh, Passport
 * - Sắp xếp & phân trang chuẩn SQL (offset page/limit)
 */
export async function queryMarketplaceListings(
  filters: ListingQueryFilters = {}
): Promise<PaginatedListingsResult> {
  const page = Math.max(1, Math.floor(filters.page || 1));
  const limit = Math.min(50, Math.max(1, Math.floor(filters.limit || 24)));
  const skip = (page - 1) * limit;
  const sort: ListingSortOption = filters.sort || "verified_priority";
  const now = new Date();

  const andConditions: Prisma.ListingWhereInput[] = [];
  const where: Prisma.ListingWhereInput = {
    status: "AVAILABLE",
    expiresAt: { gt: now },
  };

  // 1. Tìm kiếm đa từ khóa trên cột searchText đã chuẩn hóa không dấu
  const tokens = tokenizeSearchQuery(filters.q);
  for (const token of tokens) {
    andConditions.push({
      searchText: { contains: token },
    });
  }

  // 2. Danh mục (hỗ trợ đặc biệt Góc 0đ Cho Tặng)
  if (filters.category && filters.category !== "all") {
    if (filters.category === "goc-0d-cho-tang") {
      andConditions.push({
        OR: [
          { isFree: true },
          { price: 0 },
          { category: { slug: "goc-0d-cho-tang" } },
        ],
      });
    } else {
      andConditions.push({
        category: { slug: filters.category },
      });
    }
  }

  // 3. Khu vực Trường / KTX
  if (filters.campus && filters.campus !== "all") {
    const mappedShortName = SCHOOL_CODE_TO_SHORTNAME[filters.campus];
    andConditions.push({
      OR: [
        { schoolId: filters.campus },
        ...(mappedShortName ? [{ school: { shortName: mappedShortName } }] : []),
        { school: { shortName: { contains: filters.campus, mode: "insensitive" } } },
      ],
    });
  }

  // 4. Khoảng giá & 0đ
  if (filters.isFree) {
    andConditions.push({
      OR: [{ isFree: true }, { price: 0 }],
    });
  } else {
    if (typeof filters.minPrice === "number" && Number.isFinite(filters.minPrice)) {
      andConditions.push({ price: { gte: filters.minPrice } });
    }
    if (typeof filters.maxPrice === "number" && Number.isFinite(filters.maxPrice)) {
      andConditions.push({ price: { lte: filters.maxPrice } });
    }
  }

  // 5. Tình trạng (Hạng A/B/C hoặc chuỗi cụ thể)
  if (filters.conditions && filters.conditions.length > 0) {
    const conditionFilter = buildConditionPrismaFilter(filters.conditions);
    if (conditionFilter) {
      andConditions.push(conditionFilter);
    }
  }

  // 6. Đã bật Digital Product Passport
  if (filters.hasPassport) {
    andConditions.push({
      item: { passportEnabled: true },
    });
  }

  // 7. Đã qua >= 2 đời chủ (lọc ở tầng SQL dựa trên unique index (itemId, seq))
  if (filters.multiOwner) {
    andConditions.push({
      item: {
        owners: {
          some: { seq: { gte: 2 } },
        },
      },
    });
  }

  // 8. Sinh viên đã xác minh
  if (filters.verifiedOnly) {
    andConditions.push({
      seller: { isStudentVerified: true },
    });
  }

  if (andConditions.length > 0) {
    where.AND = andConditions;
  }

  // 9. Sắp xếp deterministic ở PostgreSQL
  let orderBy: Prisma.ListingOrderByWithRelationInput[];
  if (sort === "price_asc") {
    orderBy = [{ price: "asc" }, { createdAt: "desc" }, { id: "desc" }];
  } else if (sort === "price_desc") {
    orderBy = [{ price: "desc" }, { createdAt: "desc" }, { id: "desc" }];
  } else if (sort === "newest") {
    orderBy = [{ createdAt: "desc" }, { id: "desc" }];
  } else {
    orderBy = [
      { seller: { isStudentVerified: "desc" } },
      { createdAt: "desc" },
      { id: "desc" },
    ];
  }

  const [dbListings, total] = await Promise.all([
    prisma.listing.findMany({
      where,
      include: {
        school: true,
        category: true,
        seller: true,
        item: {
          include: {
            owners: {
              orderBy: { seq: "asc" },
            },
          },
        },
        images: {
          orderBy: { position: "asc" },
        },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.listing.count({ where }),
  ]);

  const reviewCounts = await getPublicReviewCountsByUserIds(
    dbListings.map((l) => l.seller.id)
  );

  const listings: MarketplaceListingItem[] = dbListings.map((l) => ({
    id: l.id,
    title: l.title,
    description: l.description,
    price: l.price,
    isFree: l.isFree,
    condition: l.condition,
    zaloPhone: l.hidePhone ? undefined : l.zaloPhone,
    hidePhone: l.hidePhone,
    createdAt: l.createdAt.toISOString(),
    school: l.school
      ? {
          id: l.school.id,
          name: l.school.name,
          shortName: l.school.shortName,
          area: l.school.area,
        }
      : null,
    category: l.category
      ? {
          id: l.category.id,
          name: l.category.name,
          slug: l.category.slug,
        }
      : null,
    seller: {
      id: l.seller.id,
      displayName: l.seller.displayName,
      avatarUrl: l.seller.avatarUrl,
      isStudentVerified: l.seller.isStudentVerified,
      reputationScore: l.seller.reputationScore,
      reviewCount: reviewCounts.get(l.seller.id) ?? 0,
      dorm: l.seller.dorm,
    },
    item: l.item
      ? {
          id: l.item.id,
          passportEnabled: l.item.passportEnabled,
          passportId: l.item.passportId,
          passportStatus: l.item.passportStatus,
          owners: l.item.owners.map((o) => ({
            seq: o.seq,
            showName: o.showName,
          })),
        }
      : null,
    images: l.images.map((img) => ({
      id: img.id,
      url: img.url,
    })),
  }));

  const totalPages = Math.max(1, Math.ceil(total / limit));
  const hasMore = skip + listings.length < total;

  return {
    listings,
    total,
    page,
    limit,
    totalPages,
    hasMore,
  };
}

/**
 * Loader dùng chung cho Trang chủ, Sàn trao đổi, Tìm kiếm và Trang danh mục.
 */
export async function getMarketplaceData(
  options: ListingQueryFilters = {}
): Promise<MarketplaceData> {
  const limit = options.limit ?? 24;
  const page = options.page ?? 1;

  await io();

  try {
    const [listingsPage, dbCategories, dbSchools, countsBySlug] =
      await Promise.all([
        queryMarketplaceListings({ ...options, page, limit }),
        prisma.category.findMany(),
        prisma.school.findMany(),
        getCategoryListingCounts(),
      ]);

    const rawCategories: CategoryItem[] = dbCategories.map((c) => {
      const listingCount = countsBySlug[c.slug] ?? 0;
      return {
        id: c.id,
        slug: c.slug,
        name: c.name,
        description: c.description,
        icon: c.icon,
        imageUrl: `/categories/${c.slug}.jpg`,
        listingCount,
        count: formatCategoryCount(listingCount),
      };
    });

    const categories: CategoryItem[] = syncCategoriesWithHeader(
      rawCategories
    ).map((cat) => {
      const listingCount = countsBySlug[cat.slug] ?? cat.listingCount ?? 0;
      return {
        ...cat,
        listingCount,
        count: formatCategoryCount(listingCount),
      };
    });

    const schools: MarketplaceSchoolOption[] =
      dbSchools.length > 0
        ? dbSchools.map((s) => ({
            id: s.id,
            name: s.name,
            shortName: s.shortName,
          }))
        : FALLBACK_SCHOOLS;

    return {
      products: listingsPage.listings,
      categories,
      schools,
      total: listingsPage.total,
      page: listingsPage.page,
      limit: listingsPage.limit,
      totalPages: listingsPage.totalPages,
      hasMore: listingsPage.hasMore,
    };
  } catch (error) {
    console.warn(
      "⚠️ Không thể tải dữ liệu sàn từ PostgreSQL (dùng dữ liệu mẫu):",
      error
    );

    const fallbackCounts = computeCountsFromProducts(FALLBACK_PRODUCTS);
    const categories: CategoryItem[] = syncCategoriesWithHeader(
      FALLBACK_CATEGORIES
    ).map((cat) => {
      const listingCount = fallbackCounts[cat.slug] ?? 0;
      return {
        ...cat,
        listingCount,
        count: formatCategoryCount(listingCount),
      };
    });

    return {
      products: FALLBACK_PRODUCTS,
      categories,
      schools: FALLBACK_SCHOOLS,
      total: FALLBACK_PRODUCTS.length,
      page: 1,
      limit,
      totalPages: 1,
      hasMore: false,
    };
  }
}
