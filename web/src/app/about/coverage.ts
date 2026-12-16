import { COLLEGE_LEVELS, levelProse } from "@/lib/format";
import type { LevelCoverage } from "@/lib/queries/levels";

/**
 * Which levels the program list covers, all from the data (getLevelCoverage: registry programs per
 * level and how many have staff listed): "Programs come from the public directory of Division III
 * football programs. Program pages cover 244 Division III programs so far, 196 of them with staff
 * listed. FBS, FCS, Division II, NAIA and junior college programs are added as their staff pages are
 * read." Nothing about a level's directory is said until that level has registry programs.
 */
export function coverageSentence(coverage: LevelCoverage[] | null): string {
  const sources = "Coaches and their coaching stints are read from public athletics staff pages and staff bios.";
  if (!coverage?.length) return sources;
  const covered = coverage.map((c) => c.level);
  const prose = (l: string) => levelProse(l) ?? l;
  const scope = `Programs come from the public ${coverage.length === 1 ? "directory" : "directories"} of ${join(covered.map(prose))} football programs.`;
  const list = join(
    coverage.map((c) => {
      const staff = c.withStaff === c.programs ? "all with staff listed" : `${c.withStaff.toLocaleString("en-US")} of them with staff listed`;
      return `${c.programs.toLocaleString("en-US")} ${prose(c.level)} programs (${staff})`;
    }),
  );
  const missing = COLLEGE_LEVELS.filter((l) => !covered.includes(l)).map(prose);
  const later = missing.length
    ? ` ${capitalize(join(missing))} programs are added as their staff pages are read.`
    : "";
  return `${scope} Program pages cover ${list} so far.${later} ${sources}`;
}

const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "a", "a and b", "a, b and c". */
function join(words: string[]): string {
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
