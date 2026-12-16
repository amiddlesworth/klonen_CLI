import "server-only";
import type { ScopeMenuProps, ScopeOption } from "@/components/feed/ScopeMenu";
import { defaultScope, feedHref, sameScope, scopeLabel, type FeedFilterParam, type FeedKindParam, type FeedScope } from "@/components/feed/scope";
import { COLLEGE_LEVELS, levelFull, levelProse } from "@/lib/format";
import { getLevelCoverage } from "./levels";
import { conferenceLevels, conferenceNames } from "./searchx";

/**
 * The feed scope menu's options (§8.5): "All levels", the six college levels in the fixed order
 * (enabled once the registry has programs at that level), then the conferences of the chosen level
 * (or of the viewer's level when every level shows), the viewer's conference first. Each option is a
 * feed URL that keeps the filter and move kind and starts again at page 1; the viewer's default scope
 * keeps the URL clean.
 */
export async function getScopeMenu(
  scope: FeedScope,
  viewer: { level: string | null; conferenceAbbr: string | null },
  filter: FeedFilterParam,
  kind: FeedKindParam | null,
): Promise<ScopeMenuProps> {
  const [coverage, names, levelsByConf] = await Promise.all([getLevelCoverage(), conferenceNames(), conferenceLevels()]);
  const fallback = defaultScope(viewer.level);
  const href = (s: Omit<FeedScope, "isDefault">) => feedHref(filter, { kind, scope: { ...s, isDefault: sameScope({ ...s, isDefault: false }, fallback) } });
  const covered = new Map(coverage.map((c) => [c.level, c]));

  const levels: ScopeOption[] = [
    { key: "all", label: "All levels", href: href({ level: null, conference: null }), checked: !scope.level && !scope.conference },
    ...COLLEGE_LEVELS.map((level) => {
      const c = covered.get(level);
      return {
        key: level,
        label: levelLabel(level),
        href: href({ level, conference: null }),
        checked: scope.level === level && !scope.conference,
        disabled: !c,
        description: c ? undefined : "Added as staff pages are read",
      };
    }),
  ];

  const confLevel = scope.level ?? fallback.level;
  const confs = confLevel
    ? Object.entries(levelsByConf)
        .filter(([, level]) => level === confLevel)
        .map(([abbr]) => abbr)
        .sort((a, b) => Number(b === viewer.conferenceAbbr) - Number(a === viewer.conferenceAbbr) || a.localeCompare(b))
    : [];
  const conferences: ScopeOption[] = confs.map((abbr) => ({
    key: `conf-${abbr}`,
    label: abbr === viewer.conferenceAbbr ? `${abbr} · yours` : abbr,
    title: names[abbr],
    href: href({ level: confLevel, conference: abbr }),
    checked: scope.conference === abbr,
  }));

  return {
    label: scopeLabel(scope),
    levels,
    conferences,
    conferencesLabel: confLevel ? `Conferences in ${levelProse(confLevel)}` : "Conferences",
  };
}

/** "Division I FBS", "Division III", "NAIA", "Junior college (NJCAA, CCCAA)". */
function levelLabel(level: string): string {
  return (levelFull(level) ?? level).replace(/^NCAA /, "");
}
