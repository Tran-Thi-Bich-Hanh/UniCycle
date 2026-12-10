import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { reconcileExpiredOrders } from "@/lib/utils/order-timeouts";
import {
  processItemChainQueue,
  reconcileSubmittedChainTxs,
} from "@/lib/blockchain/relayer";

function isMatchingSecret(candidate: string | null, expected: string): boolean {
  if (!candidate) return false;
  const candidateBuf = Buffer.from(candidate, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (candidateBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

/**
 * GET /api/cron/reconcile
 * Cron Job định kỳ (hoặc Admin kích hoạt thủ công):
 * 1. Đối soát timeout đơn PENDING 48h (BR12), ACCEPTED meet_time+24h (BR37), WAITING_CONFIRMATION 48h (BR13)
 * 2. Mở khóa Blind Review 48h (BR14), hết hạn tin đăng 30 ngày (BR15), SLA 72h đơn DISPUTED
 * 3. Retry hàng đợi ChainTx (QUEUED / FAILED với attempts < 3) lên Avalanche Fuji (BR28)
 */
export async function GET(req: NextRequest) {
  try {
    // Kiểm tra CRON_SECRET (bắt buộc trên production)
    const cronSecret = process.env.CRON_SECRET?.trim() || "";
    if (process.env.NODE_ENV === "production" && !cronSecret) {
      return NextResponse.json(
        { error: "CRON_SECRET is not configured in production." },
        { status: 500 }
      );
    }

    if (cronSecret) {
      const authHeader = req.headers.get("authorization");
      const bearerToken = authHeader?.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : null;
      const querySecret = new URL(req.url).searchParams.get("secret");
      if (
        !isMatchingSecret(bearerToken, cronSecret) &&
        !isMatchingSecret(querySecret, cronSecret)
      ) {
        return NextResponse.json(
          { error: "Unauthorized cron invocation." },
          { status: 401 }
        );
      }
    }

    // 1. Chạy bộ đối soát tất cả timeout nghiệp vụ & SLA
    await reconcileExpiredOrders();

    // 2. Đối soát các giao dịch SUBMITTED đã phát sóng + xử lý hàng đợi Relayer Avalanche Fuji
    let submittedReconciliation = {
      checkedCount: 0,
      confirmedCount: 0,
      failedCount: 0,
      stillPendingCount: 0,
    };
    let processedItemsCount = 0;
    let confirmedTxsCount = 0;
    const errors: string[] = [];

    try {
      const subRes = await reconcileSubmittedChainTxs(10);
      submittedReconciliation = {
        checkedCount: subRes.checkedCount,
        confirmedCount: subRes.confirmedCount,
        failedCount: subRes.failedCount,
        stillPendingCount: subRes.stillPendingCount,
      };
      confirmedTxsCount += subRes.confirmedCount;
      if (subRes.errors.length > 0) {
        errors.push(...subRes.errors);
      }

      const pendingTxs = await prisma.chainTx.findMany({
        where: {
          status: { in: ["QUEUED", "FAILED"] },
          attempts: { lt: 3 },
        },
        select: { itemId: true },
        distinct: ["itemId"],
        take: 5,
      });

      for (const entry of pendingTxs) {
        const res = await processItemChainQueue(entry.itemId);
        processedItemsCount++;
        confirmedTxsCount += res.confirmedCount;
        if (res.errors.length > 0) {
          errors.push(...res.errors);
        }
      }
    } catch (chainErr) {
      console.warn("⚠️ Lỗi khi retry hàng đợi ChainTx trong cron:", chainErr);
      errors.push(chainErr instanceof Error ? chainErr.message : String(chainErr));
    }

    return NextResponse.json({
      success: true,
      executedAt: new Date().toISOString(),
      submittedReconciliation,
      blockchainSync: {
        processedItemsCount,
        confirmedTxsCount,
        errors,
      },
      message: `Đã hoàn tất đối soát timeout (BR12, BR13, BR14, BR15, BR37, SLA 72h) và đồng bộ ${confirmedTxsCount} giao dịch Fuji.`,
    });
  } catch (error) {
    console.error("Lỗi GET /api/cron/reconcile:", error);
    return NextResponse.json(
      { error: "Đã xảy ra lỗi khi chạy tác vụ đối soát định kỳ." },
      { status: 500 }
    );
  }
}
