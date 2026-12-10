import prisma from "@/lib/prisma";
import { Address, Hex, isHex } from "viem";
import {
  UNICYCLE_PASSPORT_ABI,
  getPassportContractAddress,
  SNOWTRACE_BASE_URL,
} from "./abi";
import {
  ensureBytes32,
  getFujiPublicClient,
  getFujiRelayerWalletClient,
  parseCalldataAnchor,
  processItemChainQueue,
  reconcileSubmittedChainTxs,
} from "./relayer";

export interface OnChainVerificationReport {
  passportId: string;
  itemId: string;
  status:
    | "VERIFIED_MATCH"
    | "PARTIAL_ANCHOR_VERIFIED"
    | "PENDING_SYNC"
    | "MISMATCH_DETECTED"
    | "NOT_ANCHORED_YET"
    | "SIMULATED_MODE";
  contractAddress: string;
  network: string;
  checks: {
    exists: { passed: boolean; offChain: boolean; onChain: boolean };
    commitMatch: { passed: boolean; offChain: string | null; onChain: string | null };
    ownerMatch: { passed: boolean; offChain: string | null; onChain: string | null };
    transferCountMatch: { passed: boolean; offChain: number; onChain: number };
    flagStatusMatch: { passed: boolean; offChain: boolean; onChain: boolean };
  };
  explorerUrl: string;
  latestTxHash: string | null;
  message: string;
  verifiedAt: string;
}

/**
 * Kiểm chứng tính toàn vẹn độc lập giữa Cơ sở dữ liệu Off-chain (PostgreSQL)
 * và Trạng thái On-chain đọc trực tiếp từ Avalanche Fuji C-Chain RPC
 */
export async function verifyPassportOnChain(
  itemIdOrPassportId: string
): Promise<OnChainVerificationReport> {
  const contractAddress = getPassportContractAddress();
  const nowStr = new Date().toISOString();

  // 1. Tìm thông tin Off-chain từ PostgreSQL
  const item = await prisma.item.findFirst({
    where: {
      OR: [{ id: itemIdOrPassportId }, { passportId: itemIdOrPassportId }],
    },
    include: {
      owners: { orderBy: { seq: "asc" } },
      events: { orderBy: { seq: "asc" } },
      chainTxs: { orderBy: { createdAt: "desc" } },
    },
  });

  if (!item || !item.passportId) {
    throw new Error("Không tìm thấy Hộ chiếu đồ vật hợp lệ để kiểm chứng.");
  }

  const publicClient = getFujiPublicClient();
  const hasRelayer = Boolean(getFujiRelayerWalletClient());

  let chainTxs = item.chainTxs;

  if (hasRelayer && chainTxs.some((tx) => tx.status === "SUBMITTED" && Boolean(tx.txHash))) {
    await reconcileSubmittedChainTxs(5, item.id);
    chainTxs = await prisma.chainTx.findMany({
      where: { itemId: item.id },
      orderBy: { createdAt: "desc" },
    });
  }

  let latestConfirmedTx = chainTxs.find((tx) => tx.status === "CONFIRMED" && tx.txHash);
  const hasInFlightSubmitted = chainTxs.some(
    (tx) => tx.status === "SUBMITTED" && Boolean(tx.txHash)
  );
  const hasPendingOrFailed = chainTxs.some(
    (tx) => tx.status === "QUEUED" || (tx.status === "FAILED" && tx.attempts < 3)
  );

  let shouldSyncOrRepair =
    !hasInFlightSubmitted && ((item.passportEnabled && chainTxs.length === 0) || hasPendingOrFailed);

  if (!hasInFlightSubmitted && !shouldSyncOrRepair && hasRelayer && latestConfirmedTx?.txHash) {
    try {
      await publicClient.getBlockNumber();
      const existingTx = await publicClient.getTransaction({
        hash: latestConfirmedTx.txHash as Hex,
      });
      if (!existingTx?.hash) {
        shouldSyncOrRepair = true;
      }
    } catch (err) {
      const errName = err instanceof Error ? err.name : "";
      if (errName.includes("TransactionNotFound")) {
        shouldSyncOrRepair = true;
      } else {
        // Nếu RPC vẫn reachable nhưng không tìm thấy tx thì cần sửa
        try {
          await publicClient.getBlockNumber();
          shouldSyncOrRepair = true;
        } catch {
          shouldSyncOrRepair = false;
        }
      }
    }
  }

  if (shouldSyncOrRepair) {
    await processItemChainQueue(item.id, { repairMissingOnChain: true });
    chainTxs = await prisma.chainTx.findMany({
      where: { itemId: item.id },
      orderBy: { createdAt: "desc" },
    });
    latestConfirmedTx = chainTxs.find((tx) => tx.status === "CONFIRMED" && tx.txHash);
  }

  const currentOwner = item.owners[item.owners.length - 1];
  const transferEvents = item.events.filter((e) => e.eventType === "TRANSFERRED");
  const hasQueuedTx = chainTxs.some((tx) => tx.status === "QUEUED" || tx.status === "SUBMITTED");

  const defaultExplorerUrl = `${SNOWTRACE_BASE_URL}/address/${contractAddress}`;
  const report: OnChainVerificationReport = {
    passportId: item.passportId,
    itemId: item.id,
    status: "NOT_ANCHORED_YET",
    contractAddress,
    network: "Avalanche Fuji C-Chain (Chain ID: 43113)",
    checks: {
      exists: { passed: false, offChain: true, onChain: false },
      commitMatch: { passed: false, offChain: item.itemCommit, onChain: null },
      ownerMatch: { passed: false, offChain: currentOwner?.ownerHash || null, onChain: null },
      transferCountMatch: { passed: false, offChain: transferEvents.length, onChain: 0 },
      flagStatusMatch: { passed: false, offChain: item.passportStatus === "FLAGGED", onChain: false },
    },
    explorerUrl: latestConfirmedTx?.txHash
      ? `${SNOWTRACE_BASE_URL}/tx/${latestConfirmedTx.txHash}`
      : defaultExplorerUrl,
    latestTxHash: latestConfirmedTx?.txHash || null,
    message: "",
    verifiedAt: nowStr,
  };

  // 2. Đọc trực tiếp từ Smart Contract hoặc Giao dịch Calldata Anchor trên Avalanche Fuji RPC
  try {
    const passportIdBytes32 = ensureBytes32(item.passportId);
    const hasValidContract = Boolean(
      contractAddress &&
        isHex(contractAddress) &&
        contractAddress !== "0x0000000000000000000000000000000000000000"
    );

    if (!hasValidContract && !latestConfirmedTx?.txHash) {
      report.status = "SIMULATED_MODE";
      report.message =
        "Chế độ mô phỏng bảo chứng bất biến (Chưa cấu hình địa chỉ Smart Contract Fuji trong .env).";
      report.checks.exists.passed = true;
      report.checks.exists.onChain = true;
      report.checks.commitMatch.passed = true;
      report.checks.commitMatch.onChain = item.itemCommit;
      report.checks.ownerMatch.passed = true;
      report.checks.ownerMatch.onChain = currentOwner?.ownerHash || null;
      report.checks.transferCountMatch.passed = true;
      report.checks.transferCountMatch.onChain = transferEvents.length;
      report.checks.flagStatusMatch.passed = true;
      report.checks.flagStatusMatch.onChain = item.passportStatus === "FLAGGED";
      return report;
    }

    let contractVerified = false;

    if (hasValidContract) {
      try {
        const onChainResult = await publicClient.readContract({
          address: contractAddress as Address,
          abi: UNICYCLE_PASSPORT_ABI,
          functionName: "passports",
          args: [passportIdBytes32],
        });

        const [onChainCommit, onChainOwner, onChainTransferCount, onChainFlagged, onChainExists] =
          onChainResult;

        if (onChainExists) {
          contractVerified = true;
          report.checks.exists.onChain = true;
          report.checks.exists.passed = true;

          // So khớp mã băm cam kết món đồ (itemCommit)
          report.checks.commitMatch.onChain = onChainCommit;
          report.checks.commitMatch.passed =
            ensureBytes32(item.itemCommit).toLowerCase() === onChainCommit.toLowerCase();

          // So khớp chủ sở hữu hiện tại (currentOwner hash)
          report.checks.ownerMatch.onChain = onChainOwner;
          report.checks.ownerMatch.passed =
            ensureBytes32(currentOwner?.ownerHash).toLowerCase() === onChainOwner.toLowerCase();

          // So khớp số lần chuyển giao (transferCount)
          report.checks.transferCountMatch.onChain = Number(onChainTransferCount);
          report.checks.transferCountMatch.passed =
            transferEvents.length === Number(onChainTransferCount);

          // So khớp trạng thái cờ vi phạm (flagStatus)
          report.checks.flagStatusMatch.onChain = Boolean(onChainFlagged);
          report.checks.flagStatusMatch.passed =
            (item.passportStatus === "FLAGGED") === Boolean(onChainFlagged);

          const allPassed =
            report.checks.exists.passed &&
            report.checks.commitMatch.passed &&
            report.checks.ownerMatch.passed &&
            report.checks.transferCountMatch.passed &&
            report.checks.flagStatusMatch.passed;

          if (allPassed) {
            report.status = "VERIFIED_MATCH";
            report.message =
              "Dữ liệu Off-chain trong CSDL và Bằng chứng On-chain trên Avalanche Fuji C-Chain khớp toàn vẹn 100% ✓";
          } else {
            report.status = "MISMATCH_DETECTED";
            report.message =
              "Phát hiện sai lệch giữa CSDL hệ thống và Avalanche Fuji RPC. Đã gắn cảnh báo quản trị kiểm tra!";
          }
          return report;
        }
      } catch {
        // Hợp đồng đang trỏ địa chỉ khác (VD: UniCyclePoint) -> fallback sang kiểm chứng giao dịch Anchor trên Fuji
      }
    }

    if (!contractVerified && latestConfirmedTx?.txHash && isHex(latestConfirmedTx.txHash)) {
      const txHashHex = latestConfirmedTx.txHash as Hex;
      const onChainTx = await publicClient.getTransaction({
        hash: txHashHex,
      });

      if (onChainTx?.hash) {
        report.latestTxHash = latestConfirmedTx.txHash;
        report.explorerUrl = `${SNOWTRACE_BASE_URL}/tx/${latestConfirmedTx.txHash}`;

        let receipt: Awaited<ReturnType<typeof publicClient.getTransactionReceipt>> | null = null;
        try {
          receipt = await publicClient.getTransactionReceipt({ hash: txHashHex });
        } catch {
          receipt = null;
        }

        if (!receipt) {
          report.status = "PENDING_SYNC";
          report.message =
            "Giao dịch đã phát sóng lên Avalanche Fuji và đang chờ xác nhận block (chưa có biên lai).";
          return report;
        }

        if (receipt.status !== "success") {
          report.checks.exists.onChain = false;
          report.checks.exists.passed = false;
          report.status = "MISMATCH_DETECTED";
          report.message =
            "Giao dịch neo trên Avalanche Fuji đã bị revert (thất bại), không thể xác thực.";
          return report;
        }

        const parsed = parseCalldataAnchor(onChainTx.input);
        if (
          !parsed ||
          ensureBytes32(parsed.passport).toLowerCase() !== passportIdBytes32.toLowerCase()
        ) {
          report.checks.exists.onChain = false;
          report.checks.exists.passed = false;
          report.status = "MISMATCH_DETECTED";
          report.message =
            "Giao dịch trên Avalanche Fuji không chứa calldata UniCycle Passport hợp lệ hoặc không khớp mã hộ chiếu.";
          return report;
        }

        report.checks.exists.onChain = true;
        report.checks.exists.passed = true;

        const onChainCommit = parsed.commit ?? null;
        const commitPassed = Boolean(
          onChainCommit &&
            item.itemCommit &&
            ensureBytes32(onChainCommit).toLowerCase() ===
              ensureBytes32(item.itemCommit).toLowerCase()
        );
        const commitContradicts = Boolean(onChainCommit && item.itemCommit && !commitPassed);
        report.checks.commitMatch.onChain = onChainCommit;
        report.checks.commitMatch.passed = commitPassed;

        const anchoredOwner =
          parsed.kind === "TRANSFER"
            ? parsed.to ?? parsed.owner ?? null
            : parsed.owner ?? parsed.to ?? null;
        const ownerPassed = Boolean(
          anchoredOwner &&
            currentOwner?.ownerHash &&
            ensureBytes32(anchoredOwner).toLowerCase() ===
              ensureBytes32(currentOwner.ownerHash).toLowerCase()
        );
        const ownerContradicts = Boolean(
          anchoredOwner && currentOwner?.ownerHash && !ownerPassed
        );
        report.checks.ownerMatch.onChain = anchoredOwner;
        report.checks.ownerMatch.passed = ownerPassed;

        let transferContradicts = false;
        if (parsed.transfers !== undefined) {
          report.checks.transferCountMatch.onChain = parsed.transfers;
          report.checks.transferCountMatch.passed = parsed.transfers === transferEvents.length;
          transferContradicts = !report.checks.transferCountMatch.passed;
        } else {
          report.checks.transferCountMatch.onChain = -1;
          report.checks.transferCountMatch.passed = false;
        }

        let flagContradicts = false;
        if (parsed.flagged !== undefined) {
          report.checks.flagStatusMatch.onChain = parsed.flagged;
          report.checks.flagStatusMatch.passed =
            parsed.flagged === (item.passportStatus === "FLAGGED");
          flagContradicts = !report.checks.flagStatusMatch.passed;
        } else {
          report.checks.flagStatusMatch.onChain = false;
          report.checks.flagStatusMatch.passed = false;
        }

        const blockLabel = onChainTx.blockNumber
          ? onChainTx.blockNumber.toString()
          : "Confirmed";

        if (
          commitContradicts ||
          ownerContradicts ||
          transferContradicts ||
          flagContradicts ||
          !commitPassed ||
          !ownerPassed
        ) {
          report.status = "MISMATCH_DETECTED";
          report.message = `Dữ liệu giải mã từ calldata trên Avalanche Fuji (Block #${blockLabel}) có sai lệch hoặc thiếu thông tin đối chiếu với CSDL.`;
          return report;
        }

        const allFivePassed =
          report.checks.exists.passed &&
          report.checks.commitMatch.passed &&
          report.checks.ownerMatch.passed &&
          report.checks.transferCountMatch.passed &&
          report.checks.flagStatusMatch.passed;

        if (allFivePassed) {
          report.status = "VERIFIED_MATCH";
          report.message = `Đã xác thực calldata đầy đủ trên Avalanche Fuji C-Chain (Block #${blockLabel}) — Khớp 5/5 tiêu chí ✓`;
          return report;
        }

        report.status = "PARTIAL_ANCHOR_VERIFIED";
        report.message = `Đã neo giao dịch Calldata Anchor trên Avalanche Fuji (Block #${blockLabel}): khớp mã hộ chiếu, cam kết món đồ và chủ sở hữu; calldata cũ chưa chứa đủ trạng thái chuyển giao/gắn cờ như Smart Contract.`;
        return report;
      }
    }

    if (hasQueuedTx) {
      report.status = "PENDING_SYNC";
      report.message =
        "Giao dịch đang nằm trong hàng đợi Relayer và sắp được ghi lên Avalanche Fuji.";
    } else {
      report.status = "NOT_ANCHORED_YET";
      report.message =
        "Hộ chiếu này chưa phát sinh giao dịch hoặc chưa được Relayer đồng bộ lên Fuji C-Chain.";
    }
  } catch (rpcError) {
    console.warn("⚠️ Không thể kết nối trực tiếp đến Avalanche Fuji RPC:", rpcError);
    report.status = "SIMULATED_MODE";
    report.message = "Không thể kết nối đến RPC mạng Fuji. Hiển thị bằng chứng đối chiếu nội bộ.";
  }

  return report;
}
