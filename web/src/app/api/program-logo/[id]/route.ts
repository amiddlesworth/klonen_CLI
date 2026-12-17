import { NextResponse, type NextRequest } from "next/server";
import { currentDemoScope } from "@/lib/demo-scope";
import { readProgramLogoForViewer } from "@/lib/queries/programLogo";
import { UPLOAD_CSP } from "@/lib/upload-csp";

export const dynamic = "force-dynamic";

/**
 * GET /api/program-logo/[id]: a logo uploaded for a program (lib/actions/programLogo.ts). A public upload
 * is served to everyone; a demo upload only to the browser that made it (404 otherwise). The file was
 * sanitised or re-encoded on upload; it is still served with a locked-down CSP and nosniff, so an SVG
 * opened on its own can run nothing and load nothing.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(id)) return new NextResponse("Not found", { status: 404 });
  const row = await readProgramLogoForViewer(id, await currentDemoScope()).catch(() => null);
  if (!row || !["image/svg+xml", "image/webp"].includes(row.contentType)) return new NextResponse("Not found", { status: 404 });
  const body = Buffer.from(row.data, "base64");
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "Content-Type": row.contentType,
      "Content-Length": String(body.length),
      "Content-Security-Policy": UPLOAD_CSP,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      // The id changes on every upload: a public file never changes; a demo one is private to its browser.
      "Cache-Control": row.demoScope ? "private, no-store" : "public, max-age=31536000, immutable",
    },
  });
}
