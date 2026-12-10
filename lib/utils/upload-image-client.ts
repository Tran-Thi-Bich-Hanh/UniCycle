export interface ClientUploadResult {
  url: string;
  storageRef: string;
  sha256: string;
  size: number;
}

/**
 * Tải Blob ảnh đã nén lên Supabase Storage thông qua POST /api/uploads/image
 */
export async function uploadCompressedImage(
  blob: Blob,
  purpose: "listing" | "avatar" | "student_card",
  fileName = "image.jpg"
): Promise<ClientUploadResult> {
  const formData = new FormData();
  formData.append("purpose", purpose);
  formData.append("file", blob, fileName);

  const res = await fetch("/api/uploads/image", {
    method: "POST",
    body: formData,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : "Không thể tải hình ảnh lên hệ thống lưu trữ."
    );
  }

  return {
    url: data.url,
    storageRef: data.storageRef,
    sha256: data.sha256,
    size: data.size,
  };
}
