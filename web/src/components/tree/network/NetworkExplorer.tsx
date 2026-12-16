"use client";
import Link from "next/link";
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import { Building2, ChevronsDownUp, ChevronsUpDown, Maximize, Minus, Network, Plus } from "lucide-react";
import { ContextLine } from "@/components/data/ContextLine";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Chip";
import { Icon } from "@/components/ui/Icon";
import { TextLink } from "@/components/ui/TextLink";
import { cn } from "@/lib/cn";
import { initials, tintFor, type Tint } from "@/lib/format";
import { textWidth } from "../metrics";
import { chainTo, layoutNetwork, ringNeighbour, type NetLayout } from "./radial";
import type { NetHop, NetNode, NetworkData } from "./types";
import { networkHref } from "./url";

const TINT_BG: Record<Tint, string> = {
  1: "fill-av1-bg",
  2: "fill-av2-bg",
  3: "fill-av3-bg",
  4: "fill-av4-bg",
  5: "fill-av5-bg",
  6: "fill-av6-bg",
};
const TINT_FG: Record<Tint, string> = {
  1: "fill-av1-fg",
  2: "fill-av2-fg",
  3: "fill-av3-fg",
  4: "fill-av4-fg",
  5: "fill-av5-fg",
  6: "fill-av6-fg",
};
const DEGREE_WORD = ["", "1st", "2nd", "3rd"] as const;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 2.5;
/** Ring 2 opens on its own when it is this small. */
const AUTO_OPEN_RING2 = 40;

type View = { k: number; x: number; y: number };

const nameWeight = (degree: number) => (degree <= 1 ? 600 : 500);
const countText = (n: NetNode, expanded: boolean) => (!expanded && n.children.length ? ` +${n.children.length}` : "");

function yearsText(hop: NetHop): string {
  return hop.years.map((p) => p.text).join("");
}

function hopLabel(hop: NetHop, orgs: NetworkData["orgs"]): string {
  const y = yearsText(hop);
  return `${orgs[hop.org]?.short ?? ""}${y ? ` · ${y}` : ""}`;
}

/** The accessible name of a person in the diagram: name, degree, role, and the link they hang from. */
function nodeLabel(n: NetNode, data: NetworkData, byId: Map<string, NetNode>, expanded: boolean): string {
  const parts = [n.name];
  if (n.degree) parts.push(`${DEGREE_WORD[n.degree]} degree`);
  const org = n.org !== null ? data.orgs[n.org]?.short : null;
  if (n.title) parts.push(`${n.title}${org ? ` at ${org}` : ""}`);
  if (n.hop && n.parent) {
    const p = byId.get(n.parent);
    parts.push(`with ${p?.id === data.viewerId ? "you" : (p?.name ?? "")} at ${data.orgs[n.hop.org]?.name}, ${n.hop.yearsLabel}, ${n.hop.relation}`);
  }
  if (n.children.length) parts.push(`${n.children.length} more through ${n.first}, ${expanded ? "shown" : "hidden"}`);
  if (n.id === data.viewerId) parts.push("you");
  return parts.join(". ");
}

/** The best person to reach at a school: the "Your way in" order (head coach, then nearest, then strongest). */
function schoolTarget(data: NetworkData, orgIndex: number): NetNode | null {
  const head = (n: NetNode) => (n.roleGroup === "head_coach" ? 0 : 1);
  const staff = data.nodes.filter((n) => n.org === orgIndex && n.degree > 0);
  staff.sort((a, b) => head(a) - head(b) || a.degree - b.degree || b.strength - a.strength || a.id.localeCompare(b.id));
  return staff[0] ?? null;
}

/**
 * The interactive network (§8.8 upgrade): degree rings around the coach, a branch opening in place on
 * click or Enter, pan and zoom (drag, pinch, Ctrl + scroll, the buttons, or + − 0 and Shift + arrows),
 * edge labels with program and seasons on the route in focus, and path mode: in the signed-in coach's own
 * network, the route to a chosen coach or school is drawn in ink and listed with where and when.
 */
export function NetworkExplorer({ data, viewerSlug, filters }: { data: NetworkData; viewerSlug: string | null; filters?: ReactNode }) {
  const byId = useMemo(() => new Map(data.nodes.map((n) => [n.id, n])), [data.nodes]);
  const center = byId.get(data.centerId)!;

  const initialExpanded = useMemo(() => {
    const set = new Set<string>();
    const ring2 = center.children.reduce((s, id) => s + (byId.get(id)?.children.length ?? 0), 0);
    if (ring2 > 0 && ring2 <= AUTO_OPEN_RING2) for (const id of center.children) set.add(id);
    if (data.pathTarget) for (const id of chainTo(byId, data.pathTarget).slice(0, -1)) set.add(id);
    return set;
  }, [byId, center, data.pathTarget]);

  const [expanded, setExpanded] = useState<Set<string>>(initialExpanded);
  const [selected, setSelected] = useState<string | null>(data.pathTarget);
  const [pathTo, setPathTo] = useState<string | null>(data.pathTarget);
  const [pathKey, setPathKey] = useState<string>(data.options.path ?? "");
  const [hover, setHover] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string>(data.pathTarget ?? data.centerId);
  const [view, setView] = useState<View | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const userMoved = useRef(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const labelWidth = useCallback(
    (id: string) => {
      const n = byId.get(id);
      if (!n) return 0;
      return textWidth(n.name, 12, nameWeight(n.degree)) + textWidth(countText(n, expanded.has(id)), 12, 500, true);
    },
    [byId, expanded],
  );
  const layout: NetLayout = useMemo(() => layoutNetwork(data.centerId, byId, expanded, labelWidth), [data.centerId, byId, expanded, labelWidth]);

  // Size of the viewport.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const fitTo = useCallback(
    (box: NetLayout["box"], maxK = 1.15): View | null => {
      if (!size) return null;
      const pad = 24;
      const bw = box.maxX - box.minX + pad * 2;
      const bh = box.maxY - box.minY + pad * 2;
      const k = Math.max(ZOOM_MIN, Math.min(maxK, size.w / bw, size.h / bh));
      return {
        k,
        x: size.w / 2 - k * ((box.minX + box.maxX) / 2),
        y: size.h / 2 - k * ((box.minY + box.maxY) / 2),
      };
    },
    [size],
  );

  /**
   * The opening view: everything when it fits with names at full size; otherwise names at full size
   * (12px), centred on the coach, and the viewer pans or uses Fit for the overview.
   */
  const readableFit = useCallback(
    (box: NetLayout["box"]): View | null => {
      const v = fitTo(box);
      if (!v || !size || v.k >= 1) return v;
      return { k: 1, x: size.w / 2, y: size.h / 2 };
    },
    [fitTo, size],
  );

  // Fit the drawing until the viewer pans or zooms; after that, keep their view and only make sure a
  // branch that just opened (or a route) is on screen.
  const lastBranch = useRef<string | null>(null);
  const fitChain = useRef<string | null>(data.pathTarget);
  useEffect(() => {
    if (!size) return;
    // A route just chosen: frame it, names readable.
    const target = fitChain.current;
    if (target && layout.nodes.has(target)) {
      fitChain.current = null;
      const pts = chainTo(byId, target)
        .map((x) => layout.nodes.get(x))
        .filter((p): p is NonNullable<typeof p> => !!p);
      const reach = (p: (typeof pts)[number]) => p.radius + p.r + 6 + labelWidth(p.id);
      const xs = pts.flatMap((p) => [p.x - p.r, p.x + p.r, Math.cos(p.angle) * reach(p)]);
      const ys = pts.flatMap((p) => [p.y - p.r, p.y + p.r, Math.sin(p.angle) * reach(p)]);
      userMoved.current = true;
      setView(
        fitTo(
          {
            minX: Math.min(...xs) - 40,
            maxX: Math.max(...xs) + 40,
            minY: Math.min(...ys) - 30,
            maxY: Math.max(...ys) + 30,
          },
          1.1,
        ),
      );
      return;
    }
    if (!userMoved.current || !view) {
      setView(readableFit(layout.box));
      return;
    }
    const id = lastBranch.current;
    if (!id) return;
    lastBranch.current = null;
    const ids = [id, ...(byId.get(id)?.children ?? [])].filter((x) => layout.nodes.has(x));
    const pts = ids.map((x) => layout.nodes.get(x)!);
    const box = {
      minX: Math.min(...pts.map((p) => p.x - 60)),
      maxX: Math.max(...pts.map((p) => p.x + 60)),
      minY: Math.min(...pts.map((p) => p.y - 40)),
      maxY: Math.max(...pts.map((p) => p.y + 40)),
    };
    const inView =
      box.minX * view.k + view.x >= 0 && box.maxX * view.k + view.x <= size.w && box.minY * view.k + view.y >= 0 && box.maxY * view.k + view.y <= size.h;
    if (!inView) setView(fitTo(box, view.k));
    // Only when the drawing or the size changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, size]);

  const zoomBy = useCallback(
    (factor: number, at?: { x: number; y: number }) => {
      if (!size) return;
      userMoved.current = true;
      const p = at ?? { x: size.w / 2, y: size.h / 2 };
      setView((v) => {
        if (!v) return v;
        const k = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, v.k * factor));
        return { k, x: p.x - ((p.x - v.x) * k) / v.k, y: p.y - ((p.y - v.y) * k) / v.k };
      });
    },
    [size],
  );
  const panBy = useCallback((dx: number, dy: number) => {
    userMoved.current = true;
    setView((v) => (v ? { ...v, x: v.x + dx, y: v.y + dy } : v));
  }, []);
  /** Fit: the whole network, however small (an overview; names then show only for the route in focus). */
  const reset = useCallback(() => {
    userMoved.current = true;
    setView(fitTo(layout.box));
  }, [fitTo, layout.box]);

  /** Keep a person on screen (keyboard focus moves, a route is chosen). */
  const reveal = useCallback(
    (id: string) => {
      const p = layout.nodes.get(id);
      if (!p || !view || !size) return;
      const sx = p.x * view.k + view.x;
      const sy = p.y * view.k + view.y;
      const m = 48;
      if (sx >= m && sx <= size.w - m && sy >= m && sy <= size.h - m) return;
      userMoved.current = true;
      setView({
        ...view,
        x: size.w / 2 - p.x * view.k,
        y: size.h / 2 - p.y * view.k,
      });
    },
    [layout, view, size],
  );

  const toggle = useCallback(
    (id: string, open?: boolean) => {
      const n = byId.get(id);
      if (!n || !n.children.length || id === data.centerId) return;
      setExpanded((prev) => {
        const next = new Set(prev);
        const willOpen = open ?? !next.has(id);
        if (willOpen) {
          next.add(id);
          lastBranch.current = id;
        } else {
          next.delete(id);
          // Closing a branch closes everything under it.
          const stack = [...n.children];
          while (stack.length) {
            const c = stack.pop()!;
            next.delete(c);
            stack.push(...(byId.get(c)?.children ?? []));
          }
        }
        return next;
      });
    },
    [byId, data.centerId],
  );

  const focusNode = useCallback(
    (id: string) => {
      setFocusId(id);
      requestAnimationFrame(() => {
        svgRef.current?.querySelector<SVGGElement>(`[data-node="${CSS.escape(id)}"]`)?.focus();
        reveal(id);
      });
    },
    [reveal],
  );

  // Path mode: the chain from the centre to the target, all of it opened and drawn in ink.
  const pathChain = useMemo(() => (pathTo ? chainTo(byId, pathTo) : null), [byId, pathTo]);
  const choosePath = useCallback(
    (key: string) => {
      setPathKey(key);
      let target: string | null = null;
      if (key.startsWith("coach:")) target = data.nodes.find((n) => n.slug === key.slice(6))?.id ?? null;
      else if (key.startsWith("school:"))
        target =
          schoolTarget(
            data,
            data.orgs.findIndex((o) => o.slug === key.slice(7)),
          )?.id ?? null;
      setPathTo(target);
      if (target) {
        setSelected(target);
        setExpanded((prev) => {
          const next = new Set(prev);
          for (const id of chainTo(byId, target).slice(0, -1)) if (id !== data.centerId) next.add(id);
          return next;
        });
        fitChain.current = target;
      }
      if (viewerSlug) {
        try {
          const url = networkHref(viewerSlug, {
            ...data.options,
            path: key || null,
          });
          window.history.replaceState(window.history.state, "", url);
        } catch {
          /* the route still shows */
        }
      }
    },
    [byId, data, viewerSlug],
  );

  // The highlighted chain: the route in path mode, else the person under the pointer or in focus.
  const activeChain = useMemo(() => {
    if (pathChain) return new Set(pathChain);
    const id = hover ?? (selected && selected !== data.centerId ? selected : null);
    return id ? new Set(chainTo(byId, id)) : null;
  }, [pathChain, hover, selected, byId, data.centerId]);

  // Pointer: drag to pan, pinch to zoom.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; m?: { x: number; y: number } } | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest("[data-node]") && e.pointerType === "mouse") return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y) };
    } else drag.current = { x: e.clientX, y: e.clientY, moved: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const rect = wrapRef.current!.getBoundingClientRect();
      const m = { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top };
      // Two fingers zoom about their midpoint and pan as it moves.
      if (pinch.current.m) panBy(m.x - pinch.current.m.x, m.y - pinch.current.m.y);
      if (pinch.current.d > 0) zoomBy(d / pinch.current.d, m);
      pinch.current = { d, m };
      return;
    }
    const dr = drag.current;
    if (!dr) return;
    const dx = e.clientX - dr.x;
    const dy = e.clientY - dr.y;
    if (!dr.moved && Math.hypot(dx, dy) < 4) return;
    if (!dr.moved) wrapRef.current?.setPointerCapture(e.pointerId);
    dr.moved = true;
    drag.current = { x: e.clientX, y: e.clientY, moved: true };
    panBy(dx, dy);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (!pointers.current.size) {
      // A drag that moved isn't a click on the node it ended on.
      if (drag.current?.moved) suppressClick.current = true;
      drag.current = null;
    }
  };
  const suppressClick = useRef(false);
  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const rect = wrapRef.current!.getBoundingClientRect();
    zoomBy(Math.exp(-e.deltaY * 0.0025), {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };
  // React's wheel listener is passive; Ctrl + scroll must not also zoom the page.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const stop = (e: globalThis.WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    el.addEventListener("wheel", stop, { passive: false });
    return () => el.removeEventListener("wheel", stop);
  }, []);

  const activate = (id: string) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    setSelected(id);
    setFocusId(id);
    toggle(id);
    // In path mode, choosing another coach moves the route there (the centre clears it).
    if (pathTo) {
      const n = byId.get(id);
      if (!n || id === data.centerId) {
        setPathTo(null);
        setPathKey("");
      } else {
        setPathTo(id);
        setPathKey(`coach:${n.slug}`);
      }
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "+" || e.key === "=") return (e.preventDefault(), zoomBy(1.25));
    if (e.key === "-" || e.key === "_") return (e.preventDefault(), zoomBy(0.8));
    if (e.key === "0") return (e.preventDefault(), reset());
    if (e.shiftKey && e.key.startsWith("Arrow")) {
      e.preventDefault();
      const step = 60;
      if (e.key === "ArrowLeft") panBy(step, 0);
      if (e.key === "ArrowRight") panBy(-step, 0);
      if (e.key === "ArrowUp") panBy(0, step);
      if (e.key === "ArrowDown") panBy(0, -step);
      return;
    }
    const id = focusId;
    const n = byId.get(id);
    if (!n) return;
    if (e.key === "Escape") {
      if (pathTo || selected) {
        e.preventDefault();
        setPathTo(null);
        setPathKey("");
        setSelected(null);
      }
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activate(id);
      return;
    }
    if (e.key === "Home") return (e.preventDefault(), focusNode(data.centerId));
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      if (n.degree === 0) {
        const first = layout.nodes.size > 1 ? center.children.find((c) => layout.nodes.has(c)) : null;
        if (first) focusNode(first);
        return;
      }
      const next = ringNeighbour(layout, id, e.key === "ArrowRight" ? 1 : -1);
      if (next) focusNode(next);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (n.parent) focusNode(n.parent);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const kids = n.id === data.centerId ? center.children : n.children;
      if (!kids.length) return;
      if (n.id !== data.centerId && !expanded.has(n.id)) toggle(n.id, true);
      focusNode(kids[0]);
    }
  };

  const sel = selected ? byId.get(selected) : null;
  const transform = view ? `translate(${view.x} ${view.y}) scale(${view.k})` : undefined;
  // Names render at 12px or larger (§11 rule 1): below full size, only the route in focus is named, and
  // its names, ring labels and link labels are drawn at 12px on screen.
  const allNames = !!view && view.k >= 0.999;
  const inv = view && view.k < 1 ? 1 / view.k : 1;
  const dim = !!activeChain;
  const ring2Total = data.totals[1];
  const anyClosed = center.children.some((id) => (byId.get(id)?.children.length ?? 0) > 0 && !expanded.has(id));

  // Path mode options: schools first (current programs of people here), then coaches.
  const schoolOptions = useMemo(() => {
    const idx = new Set<number>();
    for (const n of data.nodes) if (n.org !== null && n.degree > 0) idx.add(n.org);
    return [...idx]
      .map((i) => {
        const t = schoolTarget(data, i);
        const who = t ? `${t.roleGroup === "head_coach" ? "head coach" : t.first}, ${DEGREE_WORD[t.degree]}` : "";
        return {
          key: `school:${data.orgs[i].slug}`,
          label: `${data.orgs[i].short}${who ? ` (${who})` : ""}`,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [data]);
  const coachOptions = useMemo(
    () =>
      data.nodes
        .filter((n) => n.degree > 0)
        .map((n) => ({
          key: `coach:${n.slug}`,
          label: `${n.name} (${DEGREE_WORD[n.degree]})`,
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [data.nodes],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-x-2 gap-y-3">
        {filters && <div className="contents">{filters}</div>}
        {data.centerIsViewer && (
          <label className="flex min-w-0 flex-col gap-1 text-caption font-medium text-fg-2 max-md:w-full">
            Route to
            <span className="relative flex">
              <select
                value={pathKey}
                onChange={(e) => choosePath(e.target.value)}
                className="h-8 w-full min-w-0 appearance-none rounded-sm border border-control bg-surface pr-8 pl-2.5 text-small text-fg-1 md:w-64 max-md:h-11 max-md:text-[16px]"
              >
                <option value="">No route</option>
                <optgroup label="Schools (best way in)">
                  {schoolOptions.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Coaches">
                  {coachOptions.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </optgroup>
              </select>
              <Icon icon={ChevronsUpDown} size={14} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-fg-2" />
            </span>
          </label>
        )}
        <div className="ml-auto flex items-center gap-1">
          {center.children.some((id) => (byId.get(id)?.children.length ?? 0) > 0) && (
            <Button
              size="sm"
              variant="ghost"
              icon={anyClosed ? ChevronsUpDown : ChevronsDownUp}
              onClick={() => {
                if (anyClosed) {
                  setExpanded((prev) => new Set([...prev, ...center.children]));
                  userMoved.current = false;
                } else setExpanded(new Set());
              }}
            >
              {anyClosed ? `Open 2nd degree` : "Close all"}
            </Button>
          )}
          <Button size="sm" iconOnly icon={Minus} aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoomBy(0.8)} />
          <Button size="sm" iconOnly icon={Plus} aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(1.25)} />
          <Button size="sm" icon={Maximize} title="Fit the network (0)" onClick={reset}>
            Fit
          </Button>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0">
          <div
            ref={wrapRef}
            role="application"
            aria-roledescription="network diagram"
            aria-label={`Network of ${center.name}: ${data.totals[0]} 1st degree, ${data.totals[1]} 2nd degree, ${data.totals[2]} 3rd degree`}
            aria-describedby="network-help"
            onKeyDown={onKeyDown}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onWheel={onWheel}
            className="relative h-[560px] touch-pan-y overflow-hidden rounded-sm bg-surface-2 select-none max-md:h-[460px] cursor-grab active:cursor-grabbing"
          >
            <p id="network-help" className="sr-only">
              Arrow keys move along a ring; up moves toward the centre and down opens a branch. Enter shows or hides the people through a coach. Plus and minus
              zoom, Shift with the arrow keys pans, zero fits. The list view shows the same people.
            </p>
            <svg ref={svgRef} width="100%" height="100%" className="block">
              {transform && (
                <g transform={transform}>
                  {/* Degree rings */}
                  <g aria-hidden="true">
                    {layout.rings.map((r, i) => {
                      const a = layout.ringLabelAngle[i];
                      const lx = Math.cos(a) * r;
                      const ly = Math.sin(a) * r;
                      const text = `${DEGREE_WORD[i + 1]} · ${data.totals[i]}`;
                      const w = (textWidth(text, 12, 500, true) + 12) * inv;
                      return (
                        <g key={i}>
                          <circle r={r} fill="none" strokeWidth={1} vectorEffect="non-scaling-stroke" strokeDasharray="2 5" className="stroke-border-strong" />
                          <rect x={lx - w / 2} y={ly - 10 * inv} width={w} height={20 * inv} rx={10 * inv} className="fill-surface-2" />
                          <text x={lx} y={ly + 4 * inv} textAnchor="middle" fontSize={12 * inv} fontWeight={500} className="num fill-fg-3">
                            {text}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                  {/* Links */}
                  <g aria-hidden="true" fill="none" strokeLinecap="round">
                    {layout.edges.map((e) => {
                      const on = !!activeChain && activeChain.has(e.to) && activeChain.has(e.from);
                      return (
                        <path
                          key={`${e.from}-${e.to}`}
                          d={e.d}
                          strokeWidth={on ? 2.25 : 1.25}
                          vectorEffect="non-scaling-stroke"
                          className={cn("transition-opacity", on ? "stroke-fg-1" : "stroke-border-strong", dim && !on && "opacity-40")}
                        />
                      );
                    })}
                  </g>
                  {/* People */}
                  <g>
                    {[...layout.nodes.values()].map((p) => {
                      const n = byId.get(p.id)!;
                      const on = !activeChain || activeChain.has(p.id);
                      const isSel = selected === p.id;
                      const isYou = p.id === data.viewerId;
                      const tint = tintFor(n.slug);
                      const count = countText(n, p.expanded);
                      return (
                        <g
                          key={p.id}
                          data-node={p.id}
                          role="button"
                          tabIndex={focusId === p.id ? 0 : -1}
                          aria-label={nodeLabel(n, data, byId, p.expanded)}
                          aria-expanded={n.children.length && p.degree > 0 ? p.expanded : undefined}
                          aria-pressed={isSel}
                          onClick={() => activate(p.id)}
                          onFocus={() => setFocusId(p.id)}
                          onPointerEnter={(e) => e.pointerType === "mouse" && setHover(p.id)}
                          onPointerLeave={() => setHover((h) => (h === p.id ? null : h))}
                          className={cn("group/n cursor-pointer outline-none transition-opacity", dim && !on && "opacity-40")}
                        >
                          <circle cx={p.x} cy={p.y} r={Math.max(p.r + 6, 20)} className="fill-transparent" />
                          <circle cx={p.x} cy={p.y} r={p.r} className={cn(TINT_BG[tint], "group-hover/n:brightness-95")} />
                          {p.r >= 12 && (
                            <text
                              x={p.x}
                              y={p.y}
                              dominantBaseline="central"
                              textAnchor="middle"
                              fontSize={p.degree === 0 ? 16 : 12}
                              fontWeight={600}
                              aria-hidden="true"
                              className={TINT_FG[tint]}
                            >
                              {initials(n.name)}
                            </text>
                          )}
                          {isYou && (
                            <circle cx={p.x} cy={p.y} r={p.r + 3} strokeWidth={2} vectorEffect="non-scaling-stroke" className="fill-none stroke-accent" />
                          )}
                          {(isSel || pathTo === p.id) && (
                            <circle
                              cx={p.x}
                              cy={p.y}
                              r={p.r + (isYou ? 6 : 3)}
                              strokeWidth={2}
                              vectorEffect="non-scaling-stroke"
                              className="fill-none stroke-fg-1"
                            />
                          )}
                          <circle
                            cx={p.x}
                            cy={p.y}
                            r={p.r + 8}
                            strokeWidth={2}
                            vectorEffect="non-scaling-stroke"
                            className="invisible fill-none stroke-focus group-focus-visible/n:visible"
                          />
                          {(allNames || p.degree === 0 || activeChain?.has(p.id) || focusId === p.id || hover === p.id) && (
                            <text
                              transform={`translate(${p.label.x} ${p.label.y}) rotate(${p.label.rotate})`}
                              textAnchor={p.label.anchor}
                              dominantBaseline={p.degree === 0 ? "hanging" : "central"}
                              fontSize={(p.degree === 0 ? 14 : 12) * inv}
                              fontWeight={nameWeight(p.degree)}
                              className={cn("fill-fg-1 group-hover/n:underline", p.degree >= 2 && "fill-fg-2")}
                              aria-hidden="true"
                            >
                              {n.name}
                              {count && (
                                <tspan fontWeight={500} className="num fill-fg-3">
                                  {count}
                                </tspan>
                              )}
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </g>
                  {/* Where and when, on the links in focus */}
                  {activeChain && (
                    <g aria-hidden="true" className="pointer-events-none">
                      {layout.edges
                        .filter((e) => activeChain.has(e.to) && activeChain.has(e.from))
                        .map((e) => {
                          const hop = byId.get(e.to)?.hop;
                          if (!hop) return null;
                          const text = hopLabel(hop, data.orgs);
                          const w = (textWidth(text, 12, 500, true) + 14) * inv;
                          return (
                            <g key={`l-${e.to}`}>
                              <rect
                                x={e.mid.x - w / 2}
                                y={e.mid.y - 11 * inv}
                                width={w}
                                height={22 * inv}
                                rx={11 * inv}
                                strokeWidth={1}
                                vectorEffect="non-scaling-stroke"
                                className="fill-surface stroke-border"
                              />
                              <text x={e.mid.x} y={e.mid.y + 4 * inv} textAnchor="middle" fontSize={12 * inv} fontWeight={500} className="num fill-fg-1">
                                {text}
                              </text>
                            </g>
                          );
                        })}
                    </g>
                  )}
                </g>
              )}
            </svg>
          </div>
          <p className="mt-2 text-caption text-fg-3">
            {!allNames && view ? (
              "Overview: zoom in to read every name."
            ) : (
              <>
                <span className="pointer-coarse:hidden">Drag to pan · Ctrl + scroll to zoom · Click a coach to open their branch</span>
                <span className="pointer-fine:hidden">Drag to pan · Pinch to zoom · Tap a coach to open their branch</span>
              </>
            )}
          </p>
        </div>

        <aside aria-label="Selected coach" aria-live="polite" className="min-w-0 rounded-sm bg-surface-2 p-4">
          {sel && sel.id !== data.centerId ? (
            <Details node={sel} data={data} byId={byId} expanded={expanded.has(sel.id)} onToggle={() => toggle(sel.id)} viewerSlug={viewerSlug} />
          ) : (
            <Overview data={data} centerName={center.name} pathKey={pathKey} ring2Total={ring2Total} />
          )}
        </aside>
      </div>
    </div>
  );
}

function Overview({ data, centerName, pathKey, ring2Total }: { data: NetworkData; centerName: string; pathKey: string; ring2Total: number }) {
  const shown = [1, 2, 3].map((d) => data.nodes.filter((n) => n.degree === d).length);
  return (
    <div className="space-y-3">
      <p className="text-body font-semibold text-fg-1">{data.centerIsViewer ? "Your network" : `${centerName}'s network`}</p>
      <dl className="grid grid-cols-3 gap-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col-reverse">
            <dt className="text-caption text-fg-2">{DEGREE_WORD[i + 1]} degree</dt>
            <dd className="num text-stat-sm text-fg-1">{data.totals[i]}</dd>
          </div>
        ))}
      </dl>
      <p className="text-small text-fg-2">Select a coach to see the route: where and when each pair on it worked together.</p>
      {data.centerIsViewer && !pathKey && <p className="text-small text-fg-2">Or pick a school under Route to for your best way in.</p>}
      <p className="text-caption text-fg-3">
        Each person appears once, through their strongest link.
        {ring2Total > 0 && " A number after a name counts the people reached through that coach."}
        {shown.some((s, i) => s < data.totals[i]) &&
          ` The strongest are drawn: ${shown.map((s, i) => `${s} of ${data.totals[i]} ${DEGREE_WORD[i + 1]}`).join(", ")}.`}
      </p>
    </div>
  );
}

function Details({
  node,
  data,
  byId,
  expanded,
  onToggle,
  viewerSlug,
}: {
  node: NetNode;
  data: NetworkData;
  byId: Map<string, NetNode>;
  expanded: boolean;
  onToggle: () => void;
  viewerSlug: string | null;
}) {
  const chain = chainTo(byId, node.id).map((id) => byId.get(id)!);
  const org = node.org !== null ? data.orgs[node.org] : null;
  const fromWord = (n: NetNode) => (n.id === data.viewerId ? "You" : n.name);
  const ask = data.centerIsViewer && chain.length > 2 ? chain[1] : null;
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <Avatar name={node.name} tintKey={node.slug} size={40} />
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-1.5">
            <Link href={`/in/${node.slug}`} className="target-24 text-body font-semibold text-fg-1 underline-offset-2 hover:underline">
              {node.name}
            </Link>
            <Chip kind="outline">{DEGREE_WORD[node.degree]}</Chip>
          </p>
          {node.title && (
            <p className="text-caption text-fg-3">
              {node.title}
              {org ? ` · ${org.short}` : ""}
            </p>
          )}
        </div>
      </div>
      <div>
        <p className="text-caption font-medium text-fg-2">{data.centerIsViewer ? "Your route" : `Route from ${byId.get(data.centerId)?.first}`}</p>
        <ol className="mt-1">
          {chain.map((n, i) => (
            <Fragment key={n.id}>
              {i > 0 && n.hop && (
                <li className="relative pb-1 pl-5 text-caption text-fg-2 before:absolute before:inset-y-0 before:left-[3px] before:w-px before:bg-border-strong">
                  <span className="sr-only">
                    {data.orgs[n.hop.org]?.name}, {n.hop.yearsLabel}, {n.hop.relation}
                  </span>
                  <span aria-hidden="true" className="flex flex-wrap items-center gap-x-1">
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      <Icon icon={Building2} size={12} className="text-fg-3" />
                      <span className="font-medium">{data.orgs[n.hop.org]?.short}</span>
                      {n.hop.years.length > 0 && <span className="text-fg-3"> ·</span>}
                    </span>
                    {n.hop.years.length > 0 && (
                      <span className="num font-medium whitespace-nowrap">
                        {n.hop.years.map((y, j) =>
                          y.inferred ? (
                            <span key={j} className="inf" title={`Inferred: ${n.hop!.reasons.join(" · ")}`}>
                              {y.text}
                            </span>
                          ) : (
                            <Fragment key={j}>{y.text}</Fragment>
                          ),
                        )}
                        <span className="font-normal text-fg-3"> ·</span>
                      </span>
                    )}
                    <span className="whitespace-nowrap text-fg-3">
                      {n.hop.relation}
                      {n.hop.more ? ` · +${n.hop.more} more` : ""}
                    </span>
                  </span>
                </li>
              )}
              <li className="relative py-0.5 pl-5">
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-[7px] left-0 size-[7px] rounded-full",
                    i === chain.length - 1 ? "bg-fg-1" : "bg-surface shadow-[inset_0_0_0_1.5px_var(--control)]",
                  )}
                />
                <span className="text-small font-semibold text-fg-1">{fromWord(n)}</span>
              </li>
            </Fragment>
          ))}
        </ol>
        {ask && (
          <ContextLine icon={Network} className="mt-1">
            Ask {ask.first} for an introduction
          </ContextLine>
        )}
      </div>
      {node.children.length > 0 && (
        <div>
          <Button size="sm" onClick={onToggle} icon={expanded ? ChevronsDownUp : ChevronsUpDown}>
            {expanded ? `Hide people through ${node.first}` : `Show ${node.children.length} through ${node.first}`}
          </Button>
          {node.hidden > 0 && (
            <p className="mt-1 text-caption text-fg-3">
              {node.hidden} more through {node.first} aren&apos;t drawn; the strongest links are.
            </p>
          )}
        </div>
      )}
      <ul className="space-y-1 text-small">
        <li>
          <TextLink href={`/in/${node.slug}`} arrow target24>
            Open profile
          </TextLink>
        </li>
        <li>
          <TextLink href={networkHref(node.slug)} arrow target24>
            {node.first}&apos;s network
          </TextLink>
        </li>
        {viewerSlug && !data.centerIsViewer && node.id !== data.viewerId && (
          <li>
            <TextLink href={networkHref(viewerSlug, { path: `coach:${node.slug}` })} arrow target24>
              Your route to {node.first}
            </TextLink>
          </li>
        )}
      </ul>
    </div>
  );
}
