import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SchoolLogo } from "./SchoolLogo";

// Vitest compiles the components' JSX with the classic runtime (React.createElement).
Object.assign(globalThis, { React });

describe("SchoolLogo", () => {
  it("shows the school's logo on a fixed square tile, lazy, with a descriptive alt", () => {
    const html = renderToStaticMarkup(<SchoolLogo logo="/logos/ncaa-259.webp" shortName="Rowan" name="Rowan University" size={40} />);
    expect(html).toContain('src="/logos/ncaa-259.webp"');
    expect(html).toContain('alt="Rowan University logo"');
    expect(html).toContain('width="40"');
    expect(html).toContain('height="40"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain("object-contain");
    expect(html).toContain("size-10");
    expect(html).toContain("bg-logo-tile");
    expect(html).not.toContain("bg-logo-tile-dark");
  });

  it("uses the dark tile for white logos and loads header logos eagerly", () => {
    const html = renderToStaticMarkup(<SchoolLogo logo="/logos/x.svg" tile="dark" eager shortName="X" name="X College" size={56} />);
    expect(html).toContain("bg-logo-tile-dark");
    expect(html).toContain('loading="eager"');
    expect(html).toContain("size-14");
  });

  it("falls back to the initials mark without a logo", () => {
    const html = renderToStaticMarkup(<SchoolLogo logo={null} shortName="Rowan" name="Rowan University" size={40} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("RU");
  });
});
