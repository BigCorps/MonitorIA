import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/src/lib/auth";
import { vmpayDocumentSupportPath, vmpayDocuments } from "@/src/lib/help/vmpay";
import { createAdminClient } from "@/src/lib/supabase/admin";

const bucketName = "monitoria-vmpay-documents";
const downloadLifetime = 60;
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ document: string }> },
) {
  const { document } = await params;
  const file = vmpayDocuments.find(({ id }) => id === document);
  if (!file) return new NextResponse(null, { status: 404, headers });

  const user = await getAuthenticatedUser();
  if (!user) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(login, { status: 303, headers });
  }

  const support = new URL(vmpayDocumentSupportPath, request.url);
  // The support team authorizes individual accounts, including after new sign-ups.
  const recipients = process.env.MONITORIA_VMPAY_DOCUMENT_USER_IDS?.split(",").map((id) => id.trim());
  if (!recipients?.includes(user.id)) {
    return NextResponse.redirect(support, { status: 303, headers });
  }

  const { storage } = createAdminClient();
  const { data: bucket, error: bucketError } = await storage.getBucket(bucketName);
  if (bucketError || bucket?.public !== false) {
    return NextResponse.redirect(support, { status: 303, headers });
  }

  const { data, error } = await storage.from(bucketName)
    .createSignedUrl(file.filename, downloadLifetime, { download: file.filename });
  if (error || !data?.signedUrl) {
    return NextResponse.redirect(support, { status: 303, headers });
  }
  return NextResponse.redirect(data.signedUrl, { status: 303, headers });
}
