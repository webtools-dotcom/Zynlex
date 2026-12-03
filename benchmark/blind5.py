"""The blind headless round (docs/headless-plan.md, Phase 5), resumable.

    python blind5.py            run, or carry on where it stopped
    python blind5.py --status   what's done, what's left, and the last stop

Every finished run is appended to results-blind5.jsonl at once. A run that dies
because of the account or the API (usage or rate limit, overload) is not
recorded: run.py stops the round with exit code 3, and the next start redoes
that run. Starting again is always safe: done runs are skipped, and each start
takes ports no earlier start used.
"""
import json, os, subprocess, sys, time
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
TAG = "blind5"
TOOLS = ["zheadless", "playwright", "devtools", "agentbrowser"]
TASKS = ["booksearch", "order", "returnconfirm", "renew", "pages", "menu", "stale", "limit"]  # fixture5, in the order its author recommends
REPEATS = 3
RESULTS = os.path.join(HERE, f"results-{TAG}.jsonl")
STATE = os.path.join(HERE, f"{TAG}-state.json")
LOG = os.path.join(HERE, f"{TAG}.log")


def done_rows():
    if not os.path.exists(RESULTS):
        return []
    return [json.loads(l) for l in open(RESULTS, encoding="utf-8") if l.strip()]


def status():
    rows = done_rows()
    total = len(TOOLS) * len(TASKS) * REPEATS
    print(f"{len(rows)}/{total} runs done")
    per = Counter(r["tool"] for r in rows)
    for t in TOOLS:
        print(f"  {t:13} {per[t]:3}/{len(TASKS) * REPEATS}  passed {sum(r['pass'] for r in rows if r['tool'] == t)}")
    state = json.load(open(STATE)) if os.path.exists(STATE) else {}
    if state:
        print(f"starts: {state.get('starts', 0)}, last stop: {state.get('last_stop') or 'none'}")
    return len(rows) == total


def main():
    if not TASKS:
        sys.exit("TASKS is empty: commit fixture5 and its task ids first.")
    if "--status" in sys.argv:
        status()
        return
    state = json.load(open(STATE)) if os.path.exists(STATE) else {"starts": 0}
    state["starts"] += 1
    # A fresh block of ports per start (run.py adds 1.. per run).
    port_base = 6000 + 200 * state["starts"]
    json.dump(state, open(STATE, "w"))
    cmd = [sys.executable, "run.py", "--tools", ",".join(TOOLS), "--tasks", ",".join(TASKS),
           "--repeats", str(REPEATS), "--tag", TAG, "--host-per-run", "--resume",
           "--shuffle-seed", TAG, "--port-base", str(port_base)]
    with open(LOG, "a", encoding="utf-8") as log:
        log.write(f"\n=== start {state['starts']} at {time.strftime('%Y-%m-%d %H:%M:%S')}, ports from {port_base}\n")
        log.flush()
        p = subprocess.Popen(cmd, cwd=HERE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                             encoding="utf-8", errors="replace")
        last = ""
        for line in p.stdout:
            log.write(line)
            log.flush()
            print(line, end="", flush=True)
            if line.startswith("STOPPED"):
                last = line.strip()
        code = p.wait()
    state["last_stop"] = last if code == 3 else ("complete" if code == 0 else f"exit {code}")
    json.dump(state, open(STATE, "w"))
    complete = status()
    sys.exit(0 if complete else (3 if code == 3 else 1))


if __name__ == "__main__":
    main()
