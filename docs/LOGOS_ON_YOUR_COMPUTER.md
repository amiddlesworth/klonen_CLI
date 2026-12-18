# Downloading the Commons logos on your own computer

Wikimedia's image server (upload.wikimedia.org) rate-limits the cloud sessions' shared
address: every request gets "429, retry in 600 s", so `pipeline/logos_commons.py build`
cannot finish there. Run it from your own computer instead and push the result.

```bash
git clone https://github.com/amiddlesworth/klonen_CLI.git && cd klonen_CLI
git checkout coach-network-mvp
python3 -m pip install requests beautifulsoup4 pillow
LOGO_FETCH_CONTACT="you@example.com" python3 pipeline/logos_commons.py build
```

- `LOGO_FETCH_CONTACT` is the contact Wikimedia's robot policy asks for in the User-Agent.
  It is read from the environment and never written to the repository.
- It matches programs to Wikidata, then downloads about 795 logo files, one request a
  second (`LOGO_FETCH_GAP=4` slows it to one every 4 s). Expect about 15–60 minutes.
  If Wikimedia says to wait, the script waits; if it says the robot policy is not met,
  the script stops.
- It is safe to stop and rerun: everything it fetched is cached in `pipeline/work/`.

Then commit what it wrote and push:

```bash
python3 pipeline/logos_commons.py report
python3 pipeline/test_logos_commons.py
git add web/public/logos data/logos.json data/logos_commons_status.json
git commit -m "School logos from Wikimedia Commons"
git push origin coach-network-mvp
```

The next session reviews the logos (`python3 pipeline/logos_commons.py sheet <out.html>`),
reseeds the app and updates the demo.
