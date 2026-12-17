import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { and, eq, isNull } from "drizzle-orm";
import { db, pool } from "@/db";
import { organizations, programLogos, users } from "@/db/schema";
import { LOGO_MAX_BYTES, processLogoUpload, sanitizeSvg, sniffLogo } from "@/lib/logo-upload";
import { canManageProgramLogo, readProgramLogoForViewer } from "@/lib/queries/programLogo";
import { deleteProgramLogo, storeProgramLogo } from "@/lib/programLogoStore";
import { UPLOAD_CSP } from "@/lib/upload-csp";
import nextConfig from "../../../next.config";

/*
 * Program logo uploads: file checks and SVG sanitising (pure), then who may upload, where an upload is
 * shown and what it overrides (against the seeded database; skipped when it is not running).
 */

const enc = (s: string) => new TextEncoder().encode(s);

async function png(w: number, h: number, rgba: [number, number, number, number] = [200, 30, 30, 255]) {
  return new Uint8Array(await sharp({ create: { width: w, height: h, channels: 4, background: { r: rgba[0], g: rgba[1], b: rgba[2], alpha: rgba[3] / 255 } } }).png().toBuffer());
}

const GOOD_SVG = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="40" fill="#900"/></svg>`;

describe("sniffLogo", () => {
  it("reads the type from the bytes, not the name", async () => {
    expect(sniffLogo(await png(64, 64))).toBe("png");
    expect(sniffLogo(new Uint8Array(await sharp(await png(64, 64)).webp().toBuffer()))).toBe("webp");
    expect(sniffLogo(enc(GOOD_SVG))).toBe("svg");
    expect(sniffLogo(enc("<html><svg></svg></html>"))).toBeNull();
    expect(sniffLogo(new Uint8Array(await sharp(await png(64, 64)).jpeg().toBuffer()))).toBeNull();
    expect(sniffLogo(enc("GIF89a....."))).toBeNull();
  });
});

describe("sanitizeSvg", () => {
  it("strips scripts, event handlers, foreignObject, external links and CSS imports", () => {
    const dirty = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" onload="alert(1)">
      <script>alert(1)</script><script type="text/ecmascript"><![CDATA[alert(2)]]></script>
      <foreignObject><iframe src="https://evil.example"></iframe><div>hi</div></foreignObject>
      <style>@import url(https://evil.example/x.css); .a{fill:red}</style>
      <a href="javascript:alert(3)"><rect width="5" height="5" onclick="alert(4)"/></a>
      <image href="https://evil.example/track.png" width="1" height="1"/>
      <use xlink:href="https://evil.example/s.svg#x"/><use href="#ok"/>
      <path d="M0 0L10 10" fill="url(https://evil.example/p)" style="background:url(https://evil.example/q)"/>
      <circle id="ok" cx="5" cy="5" r="4" fill="url(#g)"/>
      <animate attributeName="href" to="javascript:alert(5)"/>
    </svg>`;
    // An @import in a style element refuses the whole file.
    expect(sanitizeSvg(dirty)).toBeNull();
    const out = sanitizeSvg(dirty.replace(/<style>[\s\S]*?<\/style>/, "<style>.a{fill:red}</style>"))!;
    expect(out).toBeTruthy();
    for (const bad of ["<script", "alert", "onload", "onclick", "foreignObject", "iframe", "evil.example", "javascript", "<image", "<animate", "<a "]) {
      expect(out, bad).not.toContain(bad);
    }
    expect(out).toContain('href="#ok"');
    expect(out).toContain('fill="url(#g)"');
    expect(out).toContain("<circle");
  });

  it("refuses DOCTYPE/entities, non-SVG roots, broken markup and empty drawings", () => {
    expect(sanitizeSvg(`<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg viewBox="0 0 1 1"><text>&x;</text></svg>`)).toBeNull();
    expect(sanitizeSvg(`<html><svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg></html>`)).toBeNull();
    expect(sanitizeSvg(`<svg viewBox="0 0 1 1"><g><rect width="1" height="1"/></svg>`)).toBeNull();
    expect(sanitizeSvg(`<svg viewBox="0 0 1 1"><g/></svg>`)).toBeNull();
    expect(sanitizeSvg(`<svg viewBox="0 0 100 10"><rect width="1" height="1"/></svg>`)).toBeNull(); // a banner, not a mark
  });

  it("makes the root scale: a viewBox from width/height, no fixed size", () => {
    const out = sanitizeSvg(GOOD_SVG)!;
    expect(out).toMatch(/^<svg [^>]*viewBox="0 0 100 100"/);
    expect(out).not.toMatch(/<svg [^>]*\swidth=/);
    expect(out).toContain('preserveAspectRatio="xMidYMid meet"');
  });

  it("drops entity-encoded javascript: in attributes", () => {
    const out = sanitizeSvg(`<svg viewBox="0 0 2 2"><use href="&#106;avascript:alert(1)"/><rect width="1" height="1" fill="&#x6A;avascript:x"/></svg>`)!;
    expect(out).not.toMatch(/avascript/);
  });
});

describe("processLogoUpload", () => {
  it("accepts PNG and WebP, resized to at most 256 px WebP", async () => {
    const r = await processLogoUpload(await png(800, 600));
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.kind).toBe("webp");
    const meta = await sharp(r.data).metadata();
    expect(meta.format).toBe("webp");
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(256);
    const w = await processLogoUpload(new Uint8Array(await sharp(await png(120, 120)).webp().toBuffer()));
    expect("error" in w ? w.error : w.kind).toBe("webp");
  });

  it("keeps a clean SVG as SVG", async () => {
    const r = await processLogoUpload(enc(GOOD_SVG));
    expect("error" in r ? r.error : r.kind).toBe("svg");
  });

  it("refuses files over 1 MB, other types, tiny images and banners", async () => {
    const big = new Uint8Array(LOGO_MAX_BYTES + 1);
    big.set(await png(64, 64));
    expect(await processLogoUpload(big)).toMatchObject({ error: expect.stringMatching(/1 MB/) });
    expect(await processLogoUpload(new Uint8Array(await sharp(await png(64, 64)).jpeg().toBuffer()))).toMatchObject({ error: expect.stringMatching(/PNG, SVG or WebP/) });
    expect(await processLogoUpload(enc("<script>alert(1)</script>"))).toMatchObject({ error: expect.any(String) });
    expect(await processLogoUpload(await png(20, 20))).toMatchObject({ error: expect.stringMatching(/at least/) });
    expect(await processLogoUpload(await png(1000, 100))).toMatchObject({ error: expect.stringMatching(/too wide/) });
    expect(await processLogoUpload(new Uint8Array())).toMatchObject({ error: expect.any(String) });
  });

  it("gives a white mark on transparency the dark tile", async () => {
    // A white disc on transparency (its corners stay transparent after trimming).
    const disc = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><circle cx="100" cy="100" r="90" fill="#fff"/></svg>`)).png().toBuffer();
    const r = await processLogoUpload(new Uint8Array(disc));
    expect("error" in r ? r.error : r.tile).toBe("dark");
    const red = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><circle cx="100" cy="100" r="90" fill="#a00"/></svg>`)).png().toBuffer();
    const r2 = await processLogoUpload(new Uint8Array(red));
    expect("error" in r2 ? r2.error : r2.tile).toBe("light");
    const svg = await processLogoUpload(enc(`<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="3" fill="#fff"/></svg>`));
    expect("error" in svg ? svg.error : svg.tile).toBe("dark");
  });
});

describe("serving uploads", () => {
  it("sends uploaded logos with a CSP that runs and loads nothing (overriding the site CSP)", async () => {
    const rules = await nextConfig.headers!();
    const last = [...rules].reverse().find((r) => r.source === "/api/program-logo/:id");
    expect(last?.headers).toContainEqual({ key: "Content-Security-Policy", value: UPLOAD_CSP });
    expect(rules.indexOf(last!)).toBeGreaterThan(rules.findIndex((r) => r.source === "/:path*"));
    expect(UPLOAD_CSP).toContain("default-src 'none'");
    expect(UPLOAD_CSP).toContain("sandbox");
  });
});

describe("canManageProgramLogo", () => {
  it("lets only the program's own account (or an admin) upload", () => {
    expect(canManageProgramLogo({ kind: "employer", orgId: "ncaa-2751" }, "ncaa-2751")).toBe(true);
    expect(canManageProgramLogo({ kind: "employer", orgId: "ncaa-2751" }, "ncaa-259")).toBe(false);
    expect(canManageProgramLogo({ kind: "employer", orgId: null }, "ncaa-259")).toBe(false);
    expect(canManageProgramLogo({ kind: "coach", orgId: null }, "ncaa-2751")).toBe(false);
    expect(canManageProgramLogo({ kind: "admin", orgId: null }, "ncaa-259")).toBe(true);
    expect(canManageProgramLogo(null, "ncaa-259")).toBe(false);
  });
});

/* ---------------------------------------------------------- against the seeded database */

let dbUp = false;
beforeAll(async () => {
  dbUp = await pool
    .query("select demo_scope from program_logos limit 1")
    .then(() => true)
    .catch(() => false);
});
afterAll(async () => {
  await pool.end().catch(() => undefined);
});

const SCOPE_A = "c".repeat(24);
const SCOPE_B = "d".repeat(24);
const ORG = "ncaa-2751"; // Pacific (OR): the demo athletic director's program
const OTHER = "ncaa-259"; // Rowan

describe("stored uploads", () => {
  it("a demo upload is shown only in its browser and changes no public logo", async () => {
    if (!dbUp) return;
    const [ad] = await db.select().from(users).where(eq(users.id, "u-demo-ad")).limit(1);
    const [before] = await db.select({ logoUrl: organizations.logoUrl, src: organizations.logoSource }).from(organizations).where(eq(organizations.id, ORG));
    const res = await storeProgramLogo({ user: ad, orgId: ORG, bytes: enc(GOOD_SVG), fileName: "mark.svg", scope: SCOPE_A });
    try {
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.scoped).toBe(true);
      const id = Number(res.url.split("/").pop());
      const [row] = await db.select().from(programLogos).where(eq(programLogos.id, id));
      expect(row).toMatchObject({ source: "user_upload", uploadedByUserId: "u-demo-ad", demoScope: SCOPE_A, kind: "svg" });
      expect(await readProgramLogoForViewer(id, SCOPE_A)).not.toBeNull();
      expect(await readProgramLogoForViewer(id, SCOPE_B)).toBeNull();
      expect(await readProgramLogoForViewer(id, null)).toBeNull();
      const [after] = await db.select({ logoUrl: organizations.logoUrl, src: organizations.logoSource }).from(organizations).where(eq(organizations.id, ORG));
      expect(after).toEqual(before);
      // A demo account never uploads without a browser scope.
      expect((await storeProgramLogo({ user: ad, orgId: ORG, bytes: enc(GOOD_SVG), scope: null })).ok).toBe(false);
    } finally {
      await deleteProgramLogo({ user: ad, orgId: ORG, scope: SCOPE_A });
    }
    expect((await db.select().from(programLogos).where(and(eq(programLogos.orgId, ORG), eq(programLogos.demoScope, SCOPE_A)))).length).toBe(0);
  });

  it("refuses other programs and other accounts", async () => {
    if (!dbUp) return;
    const [ad] = await db.select().from(users).where(eq(users.id, "u-demo-ad")).limit(1);
    const [coach] = await db.select().from(users).where(eq(users.id, "u-demo-coach")).limit(1);
    expect(await storeProgramLogo({ user: ad, orgId: OTHER, bytes: enc(GOOD_SVG), scope: SCOPE_A })).toMatchObject({ ok: false });
    expect(await storeProgramLogo({ user: coach, orgId: ORG, bytes: enc(GOOD_SVG), scope: SCOPE_A })).toMatchObject({ ok: false });
    expect((await db.select().from(programLogos).where(eq(programLogos.demoScope, SCOPE_A))).length).toBe(0);
  });

  it("a program account's own (non-demo) upload overrides the logo everywhere and removal restores it", async () => {
    if (!dbUp) return;
    // A throwaway non-demo program account for this test only: no real person or program is marked claimed.
    const testUser = { id: `u-test-logo-${Date.now()}`, email: "logo-test@example.com", name: "Logo Test", kind: "employer" as const, orgId: ORG, isDemo: false };
    await db.insert(users).values(testUser);
    const [before] = await db.select({ logoUrl: organizations.logoUrl, logoTile: organizations.logoTile, logoSource: organizations.logoSource }).from(organizations).where(eq(organizations.id, ORG));
    try {
      const res = await storeProgramLogo({ user: testUser, orgId: ORG, bytes: await png(300, 300), fileName: "logo.png", scope: null });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const [now] = await db.select({ logoUrl: organizations.logoUrl, logoSource: organizations.logoSource }).from(organizations).where(eq(organizations.id, ORG));
      expect(now).toEqual({ logoUrl: res.url, logoSource: "user_upload" });
      const [row] = await db.select().from(programLogos).where(and(eq(programLogos.orgId, ORG), isNull(programLogos.demoScope)));
      expect(row).toMatchObject({ uploadedByUserId: testUser.id, kind: "webp", previousLogoUrl: before.logoUrl, previousLogoSource: before.logoSource });
      expect(await readProgramLogoForViewer(row.id, null)).not.toBeNull();
      // A second upload keeps the original logo to restore.
      const again = await storeProgramLogo({ user: testUser, orgId: ORG, bytes: enc(GOOD_SVG), scope: null });
      expect(again.ok).toBe(true);
      const [row2] = await db.select().from(programLogos).where(and(eq(programLogos.orgId, ORG), isNull(programLogos.demoScope)));
      expect(row2.previousLogoUrl).toBe(before.logoUrl);
      await deleteProgramLogo({ user: testUser, orgId: ORG, scope: null });
      const [restored] = await db.select({ logoUrl: organizations.logoUrl, logoTile: organizations.logoTile, logoSource: organizations.logoSource }).from(organizations).where(eq(organizations.id, ORG));
      expect(restored).toEqual(before);
    } finally {
      await db.delete(programLogos).where(eq(programLogos.uploadedByUserId, testUser.id));
      await db.update(organizations).set(before).where(eq(organizations.id, ORG));
      await db.delete(users).where(eq(users.id, testUser.id));
    }
  });
});
