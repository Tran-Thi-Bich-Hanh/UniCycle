import type { Prisma } from "@prisma/client";
import { removeVietnameseTones } from "./vietnamese";

export interface ListingSearchParts {
  title?: string | null;
  description?: string | null;
  categoryName?: string | null;
  schoolName?: string | null;
  schoolShortName?: string | null;
}

const MAX_SEARCH_TOKENS = 8;

const CONDITION_GRADE_PATTERNS: Record<string, string[]> = {
  A: [
    "Hạng A",
    "Mới 99",
    "Mới 98",
    "Mới 97",
    "Mới 96",
    "Mới 95",
    "Như mới",
    "Nguyên hộp",
    "Chưa sử dụng",
  ],
  B: ["Hạng B", "Còn rất tốt", "Rất tốt", "Còn tốt", "90%", "85%"],
  C: ["Hạng C", "Đã sử dụng", "Đã dùng", "Hao mòn"],
};

/**
 * Xây dựng chuỗi tìm kiếm chuẩn hóa không dấu lưu trong cột Listing.searchText
 */
export function buildListingSearchText(parts: ListingSearchParts): string {
  const combined = [
    parts.title,
    parts.description,
    parts.categoryName,
    parts.schoolName,
    parts.schoolShortName,
  ]
    .map((val) => (typeof val === "string" ? val.trim() : ""))
    .filter(Boolean)
    .join(" ");

  return removeVietnameseTones(combined);
}

/**
 * Tách từ khóa tìm kiếm tiếng Việt (đã bỏ dấu, loại trùng, tối đa 8 token)
 */
export function tokenizeSearchQuery(q?: string | null): string[] {
  if (!q) return [];
  const normalized = removeVietnameseTones(q);
  if (!normalized) return [];

  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const part of normalized.split(/\s+/)) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    tokens.push(part);
    if (tokens.length >= MAX_SEARCH_TOKENS) break;
  }
  return tokens;
}

/**
 * Chuyển danh sách hạng/tình trạng món đồ thành điều kiện lọc Prisma ở tầng PostgreSQL
 */
export function buildConditionPrismaFilter(
  conditions: string[]
): Prisma.ListingWhereInput | null {
  if (!conditions || conditions.length === 0) return null;

  const clauses: Prisma.ListingWhereInput[] = [];
  for (const raw of conditions) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === "all") continue;

    const upper = trimmed.toUpperCase();
    const patterns = CONDITION_GRADE_PATTERNS[upper];
    if (patterns) {
      for (const pattern of patterns) {
        clauses.push({ condition: { contains: pattern, mode: "insensitive" } });
      }
    } else {
      clauses.push({ condition: { contains: trimmed, mode: "insensitive" } });
    }
  }

  return clauses.length > 0 ? { OR: clauses } : null;
}
