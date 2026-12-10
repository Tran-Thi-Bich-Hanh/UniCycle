import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/orders/[id]/status
 * Endpoint đọc trạng thái siêu nhẹ phục vụ polling QR bàn giao (không join bảng phụ, không chạy reconcile)
 */
export async function GET(_req: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json(
        { error: "Vui lòng đăng nhập để kiểm tra trạng thái đơn hẹn." },
        { status: 401 }
      );
    }

    const dbUser = await prisma.user.findFirst({
      where: user.email
        ? { OR: [{ id: user.id }, { email: user.email }] }
        : { id: user.id },
      select: { id: true },
    });
    const resolvedUserId = dbUser?.id || user.id;

    const order = await prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        buyerId: true,
        sellerId: true,
        updatedAt: true,
      },
    });

    if (!order) {
      return NextResponse.json(
        { error: "Không tìm thấy đơn hẹn." },
        { status: 404 }
      );
    }

    const isAuthorized =
      order.buyerId === resolvedUserId ||
      order.sellerId === resolvedUserId ||
      order.buyerId === user.id ||
      order.sellerId === user.id ||
      user.role === "ADMIN";

    if (!isAuthorized) {
      return NextResponse.json(
        { error: "Bạn không có quyền xem trạng thái đơn hẹn này." },
        { status: 403 }
      );
    }

    return NextResponse.json(
      {
        id: order.id,
        status: order.status,
        updatedAt: order.updatedAt.toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Lỗi GET /api/orders/[id]/status:", error);
    return NextResponse.json(
      { error: "Đã xảy ra lỗi khi kiểm tra trạng thái đơn hẹn." },
      { status: 500 }
    );
  }
}
