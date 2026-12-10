import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import {
  ImageUploadPurpose,
  StorageValidationError,
  uploadImageBuffer,
} from "@/lib/storage/supabase-storage";

const ALLOWED_PURPOSES = new Set<ImageUploadPurpose>([
  "listing",
  "avatar",
  "student_card",
]);

/**
 * POST /api/uploads/image
 * Tải lên tệp ảnh nhị phân đã nén lên Supabase Storage (unicycle-public / unicycle-private)
 */
export async function POST(req: NextRequest) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser) {
      return NextResponse.json(
        { error: "Vui lòng đăng nhập để tải hình ảnh lên." },
        { status: 401 }
      );
    }

    const dbUser = await prisma.user.findFirst({
      where: sessionUser.email
        ? { OR: [{ id: sessionUser.id }, { email: sessionUser.email }] }
        : { id: sessionUser.id },
      select: { id: true, status: true },
    });

    if (dbUser && dbUser.status !== "ACTIVE") {
      return NextResponse.json(
        { error: "Tài khoản của bạn hiện không được phép tải tệp lên." },
        { status: 403 }
      );
    }

    const resolvedUserId = dbUser?.id || sessionUser.id;

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json(
        { error: "Dữ liệu tải lên phải là multipart/form-data hợp lệ." },
        { status: 400 }
      );
    }

    const rawPurpose = formData.get("purpose");
    const purpose =
      typeof rawPurpose === "string"
        ? (rawPurpose.trim() as ImageUploadPurpose)
        : null;

    if (!purpose || !ALLOWED_PURPOSES.has(purpose)) {
      return NextResponse.json(
        { error: "Mục đích tải ảnh (purpose) không hợp lệ." },
        { status: 400 }
      );
    }

    const file = formData.get("file");
    if (
      !file ||
      typeof file !== "object" ||
      !("arrayBuffer" in file) ||
      typeof file.arrayBuffer !== "function"
    ) {
      return NextResponse.json(
        { error: "Vui lòng đính kèm tệp hình ảnh hợp lệ." },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const uploaded = await uploadImageBuffer({
      buffer,
      purpose,
      userId: resolvedUserId,
    });

    return NextResponse.json(
      {
        url: uploaded.url,
        storageRef: uploaded.storageRef,
        sha256: uploaded.sha256,
        size: uploaded.size,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof StorageValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Lỗi POST /api/uploads/image:", error);
    return NextResponse.json(
      { error: "Không thể tải hình ảnh lên hệ thống lưu trữ lúc này." },
      { status: 500 }
    );
  }
}
