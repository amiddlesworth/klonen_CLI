# Weekly re-crawl and staff change detection

Each week we re-read every program's football staff page and record who was hired, who
left, and whose title changed. The code is `pipeline/staff_changes.py`, with tests in
`pipeline/test_staff_changes.py`. All working files go under `pipeline/work/`, which is
gitignored. The only committed output is `data/staff_changes/<date>.json`.

## The weekly cycle

Run these from the repo root:

```sh
# 1. Re-crawl staff pages, skipping the cache for staff pages only (about 15-25 min)
python3 -I pipeline/staff_changes.py refresh --write-staff

# 2. Freeze this week's staff list
python3 -I pipeline/staff_changes.py snapshot

# 3. Compare it with the latest earlier snapshot. Writes data/staff_changes/<today>.json
python3 -I pipeline/staff_changes.py diff

# 4. Optional: fetch bios for new hires, then re-extract, resolve and seed as usual
python3 -I pipeline/crawl.py bios          # cached bios are reused; only new URLs hit the network
```

Step 1 does what `crawl.py staff` and then `crawl_pass2.py` do (see "Refresh" below for
the cache bypass). It runs pass 2 only on programs with no staff after stage 1. Its
output goes to `pipeline/work/recrawl/<date>/staff.json`. With `--write-staff` it also
replaces `pipeline/work/staff.json`. Leave that flag off while another job is reading
`staff.json`. You can then snapshot the recrawl file directly:
`snapshot --source pipeline/work/recrawl/<date>/staff.json`.

The first week has no earlier snapshot, so `diff` stops with "take one with 'snapshot'
first". In that case `snapshot` just records the baseline. The baseline for
2026-12-16 is already saved at `pipeline/work/snapshots/2026-12-16.json`.

Other options:

- `diff --prev 2026-12-09 --cur 2026-12-16` compares two specific snapshot dates. A
  value can also be a file path.
- `--date` sets `detected_on` and the output filename.
- `--out DIR` writes somewhere other than `data/staff_changes/`.
- `snapshot --force` overwrites a snapshot that already exists for that date.

## What the diff reports

The comparison runs one program at a time. People are matched in two steps:

1. **By bio URL slug.** `/coaches/levi-gallas/2572` gives `levi-gallas`. This still
   matches when SIDEARM renumbers the bio id between seasons.
2. **By normalized name.** This uses `resolve.parse_name`, which strips honorifics,
   class years, credentials and suffixes and folds accents.

Anyone left over on the new side is `hired`. Anyone left over on the old side is
`departed`. A matched person whose title changed gets a `title_change`, unless the
difference is only case, spacing or punctuation.

Title changes are labelled `promotion`, `lateral` or `demotion` by comparing the role
group from `resolve.classify` (imported read-only). The ranking is head_coach >
coordinator > position_coach > ga_analyst = support > other.

Safeguards:

- **`skipped`**: programs whose staff parsed on one side only. Examples are a page that
  403'd this week, moved, or was empty last week. These programs are not compared. A
  failed fetch is never reported as the whole staff leaving.
- **`suspect`**: programs whose staff list shrank by more than half. They are still
  compared, but check them before publishing. A parser or page-layout change is more
  likely than a mass firing.

Output shape:

```json
{"detected_on": "2026-12-23",
 "previous": {"date": "2026-12-16", "source": "pipeline/work/snapshots/2026-12-16.json"},
 "current":  {"date": "2026-12-23", "source": "pipeline/work/snapshots/2026-12-23.json"},
 "summary": {"programs_compared": 570, "hired": 3, "departed": 2, "title_change": 4,
             "promotion": 2, "lateral": 2, "demotion": 0},
 "skipped": [{"program_id": "ncaa-12", "previous_status": 200, "current_status": 403}],
 "suspect": [],
 "changes": [{"program_id": "ncaa-4", "kind": "title_change", "name": "…",
              "old_title": "Offensive Line Coach", "new_title": "Defensive Coordinator",
              "detected_on": "2026-12-23", "url": "…", "change": "promotion",
              "old_role_group": "position_coach", "new_role_group": "coordinator",
              "matched_by": "slug"}]}
```

`hired` rows have `old_title: null`. `departed` rows have `new_title: null`.

## Refresh: bypassing the cache for staff pages only

`crawl.fetch` caches every 200 response in `pipeline/work/cache/` and keeps it forever.
That is right for bios and for re-parsing, but it means rerunning `crawl.py staff`
returns last month's pages.

`refresh` leaves `crawl.py` unchanged. For the length of the staff crawl it points
`crawl.CACHE` at a fresh directory for that run, `pipeline/work/cache_refresh/<date>/`.
Afterwards it restores the original value (see the context manager `fresh_cache`).

- **Fetched fresh:** every staff page URL, once per run.
- **Not refetched:** bios. They stay in the main cache. New hires have new bio URLs, so
  the next `crawl.py bios` fetches only those.
- **Resumable:** rerunning `refresh` on the same date reuses that date's directory, so
  an interrupted run picks up where it stopped and does not refetch from the sites.
- **Politeness:** this is still `crawl.fetch`, so nothing changes. robots.txt is read
  fresh each run (it is only held in memory). There is at most one request per second
  per host, or the site's Crawl-delay or Request-rate if that is slower. 429 and 5xx
  responses honour Retry-After, with exponential backoff otherwise. A host that asks
  for a longer pause than we will wait is skipped. The user agent is the same. Sites
  that answer 403 or disallow us stay skipped (crawl_pass2's `SKIP`). We never work
  around a block.
- **Disk:** old `cache_refresh/<date>/` directories can be deleted once their snapshot
  is taken. Each one is roughly the size of the staff pages, about 100-300 MB.

If `crawl.py` later gets a real `--refresh` flag, the clean design is the same idea
inside `fetch`. Add a `refresh` set of URL kinds (or a predicate). For a matching URL,
skip the cache read and still write the cache, and add a `fetched_at` field to each
cache entry so "older than N days" can replace "always". `staff_changes.refresh` would
then just set that flag.

## How long it takes

These are estimates from the current crawl: 671 programs, 414 parsed in stage 1 and
about 450 after pass 2. The rate is one request per second per host, with 12 hosts in
parallel.

| Step | Requests | Time |
|---|---|---|
| refresh stage 1 (staff pages) | ~1-3 per parsed program, up to 9 (robots.txt + 8 paths) for the ~250 that fail | 8-15 min |
| refresh pass 2 (empty programs, in parallel; the old serial `crawl_pass2.py` took ~1 h) | ~5-12 per program for ~150 (403s and robots blocks are skipped) | 4-8 min |
| snapshot + diff | none | < 1 s |
| bios for new hires | one per hire; a normal week is tens | 1-2 min |
| extraction + resolve + seed for changed programs | — | depends on the extraction job |

Expect 15-25 minutes of crawling per week. Slow or rate-limited hosts set the tail.

## Running it on a schedule outside this container

The cycle needs Python 3.11+ with `requests` and `beautifulsoup4`. It also needs the
`pipeline/` code and `registry.json`. Most important, it needs **persistent storage for
`pipeline/work/snapshots/`**, because each diff needs last week's snapshot. Here are
two workable setups.

**A small always-on box** (a $5-10/month VPS, or any machine that stays on)

1. Clone the repo, run `pip install requests beautifulsoup4`, and copy
   `pipeline/work/registry.json` and the current snapshot into place.
2. Add a weekly cron entry or a systemd timer, for example Tuesdays 09:17 UTC:
   `17 9 * * 2 cd /srv/klonen_cli && python3 -I pipeline/staff_changes.py refresh --write-staff && python3 -I pipeline/staff_changes.py snapshot && python3 -I pipeline/staff_changes.py diff >> pipeline/work/recrawl.log 2>&1`
3. Publish the result: commit `data/staff_changes/<date>.json`, or load it into Postgres
   (below). Back up `pipeline/work/snapshots/`. They are small, about 1-2 MB each.

**CI on a schedule** (for example a GitHub Actions `schedule:` workflow with Postgres)

- The runner is wiped after every run, so snapshots must live somewhere durable. One
  option is to commit them to a data branch. Another is a cloud bucket. The cleanest is a
  `staff_snapshots(date, program_id, payload jsonb)` table in the same Postgres the app
  uses. `diff --prev` then gets a small loader that reads last week's rows to a file.
- Secrets: `DATABASE_URL` for that Postgres (Neon or a managed instance; see
  docs/ARCHITECTURE.md). No site credentials are needed.
- Store `data/staff_changes/<date>.json` in Postgres too, in a `staff_changes` table
  that matches the record shape above. The app can then show "new on staff" and
  "promoted" without a redeploy. Have the job open a PR with the JSON, or write to the
  table directly.
- Keep one job per week and do not run jobs concurrently. Politeness is enforced per
  process, so two crawls at once would double the rate against each host.
- Hosted runner IPs are shared and sometimes blocked by athletics CDNs. If 403s rise
  compared with the box, run the crawl from the box and use CI only for diff and publish.

Either way, the crawl must run from a single process per week. Keep the descriptive
user agent (`CoachGraphResearch`) so site owners can see who is crawling.
