"""
Build the static data files behind the portfolio's course-recommender demo.

Input
  --recs   recommendations.pkl   {learner_id: [{course_id, title, score}, ...]}   (from the notebook's deployment cell)
  --extra  learner_extra.json    OPTIONAL. Learner histories + held-out next course, exported from the notebook
                                 so the demo can show "because you took..." and whether the model hit the truth.

Output (under --out, default site/recommender/data)
  index.json     small metadata file + a sample of learner IDs for autocomplete
  courses.json   course table: title, school, popularity, related courses, top learners
  s/<k>.json     256 shards of learner records, found via FNV-1a(learner_id) % 256

The demo is fully static: the browser computes the shard number, fetches one ~30KB file and
reads the learner out of it. No server, no model inference at request time.

Usage
  python build_recommender_data.py --recs flask_api/recommendations.pkl [--extra learner_extra.json]
"""
import argparse
import heapq
import json
import pickle
import random
import re
import shutil
from collections import Counter
from pathlib import Path

import numpy as np

N_SHARDS = 256
DATA_VERSION = 1
SAMPLE_IDS = 400
RELATED_PER_COURSE = 8
TOP_LEARNERS_PER_COURSE = 8
RELATED_FROM_TOP_K = 10          # co-recommendation counted over each learner's top-10 only

COURSE_RE = re.compile(r"^C_course-v1:([^+]+)\+([^+]+)\+(.+)$")


def fnv1a(s: str) -> int:
    """32-bit FNV-1a. IDs are ASCII, so this matches the JS charCodeAt version exactly."""
    h = 0x811C9DC5
    for b in s.encode("ascii"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def parse_course_id(cid: str):
    m = COURSE_RE.match(cid)
    return (m.group(1), m.group(2), m.group(3)) if m else (None, None, None)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--recs", required=True, type=Path)
    ap.add_argument("--extra", type=Path, default=None)
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[1] / "recommender" / "data")
    args = ap.parse_args()

    print("loading", args.recs)
    with open(args.recs, "rb") as f:
        recs = pickle.load(f)
    extra = json.load(open(args.extra, encoding="utf-8")) if args.extra else None

    # ---- course table -------------------------------------------------------
    titles = {}
    for lst in recs.values():
        for r in lst:
            titles.setdefault(r["course_id"], r["title"])
    if extra:
        for cid, t in zip(extra["courses"], extra["titles"]):
            titles.setdefault(cid, t)
    course_ids = sorted(titles)
    cidx = {c: i for i, c in enumerate(course_ids)}
    n_courses = len(course_ids)
    print(f"{len(recs):,} learners | {n_courses} courses | history: {bool(extra)}")

    # ---- per-course stats: popularity, co-recommendation, top learners ---------
    pop = np.zeros(n_courses, dtype=np.int64)
    heaps = [[] for _ in range(n_courses)]
    user_ids = list(recs)
    co = np.zeros((n_courses, n_courses), dtype=np.float32)
    chunk = 8000
    for start in range(0, len(user_ids), chunk):
        part = user_ids[start:start + chunk]
        X = np.zeros((len(part), n_courses), dtype=np.float32)
        for row, u in enumerate(part):
            for rank, r in enumerate(recs[u]):
                ci = cidx[r["course_id"]]
                pop[ci] += 1
                h = heaps[ci]
                item = (r["score"], u)
                if len(h) < TOP_LEARNERS_PER_COURSE:
                    heapq.heappush(h, item)
                elif item > h[0]:
                    heapq.heapreplace(h, item)
                if rank < RELATED_FROM_TOP_K:
                    X[row, ci] = 1.0
        co += X.T @ X
    np.fill_diagonal(co, 0.0)
    denom = np.sqrt(np.outer(np.maximum(pop, 1), np.maximum(pop, 1))).astype(np.float32)
    cosine = co / denom

    courses_out = []
    for i, cid in enumerate(course_ids):
        school, code, term = parse_course_id(cid)
        rel = [int(j) for j in np.argsort(-cosine[i])[:RELATED_PER_COURSE] if cosine[i, j] > 0]
        top = [[u, round(float(s), 2)] for s, u in sorted(heaps[i], reverse=True)]
        courses_out.append({"id": cid, "t": titles[cid], "s": school, "c": code, "r": term,
                            "n": int(pop[i]), "rel": rel, "top": top})

    # ---- learner shards ---------------------------------------------------
    hist, held = {}, {}
    if extra:
        remap = [cidx[c] for c in extra["courses"]]            # extra index -> our index
        hist = {u: [remap[i] for i in h] for u, h in extra["history"].items()}
        held = {u: remap[i] for u, i in extra["heldout"].items()}

    shards = [dict() for _ in range(N_SHARDS)]
    for u in user_ids:
        rec = {"r": [[cidx[r["course_id"]], round(r["score"], 2)] for r in recs[u]]}
        if u in hist:
            rec["h"] = hist[u]
        if u in held:
            rec["x"] = held[u]
        shards[fnv1a(u) % N_SHARDS][u] = rec

    # ---- write ----------------------------------------------------------------
    out = args.out
    if out.exists():
        shutil.rmtree(out)
    (out / "s").mkdir(parents=True)
    dump = lambda obj, p: p.write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")

    for k, sh in enumerate(shards):
        dump(sh, out / "s" / f"{k}.json")
    dump({"v": DATA_VERSION, "courses": courses_out}, out / "courses.json")
    # popularity facts quoted verbatim in the demo's "read this honestly" notes
    top_pop = int(np.argmax(pop))
    rank1 = Counter(cidx[recs[u][0]["course_id"]] for u in user_ids)
    pop_stats = {"i": top_pop,
                 "in_lists": round(float(pop[top_pop]) / len(user_ids), 4),
                 "at_rank1": round(rank1[top_pop] / len(user_ids), 4),
                 "distinct_rank1": len(rank1)}
    rng = random.Random(42)
    dump({"v": DATA_VERSION, "n_users": len(user_ids), "n_courses": n_courses, "shards": N_SHARDS,
          "has_history": bool(extra), "n_with_history": len(hist), "n_with_heldout": len(held),
          "pop": pop_stats, "sample": rng.sample(user_ids, SAMPLE_IDS)}, out / "index.json")
    print("popularity:", pop_stats)

    # ---- report + self-check ------------------------------------------------------
    total = sum(p.stat().st_size for p in out.rglob("*.json"))
    sizes = [p.stat().st_size for p in (out / "s").glob("*.json")]
    print(f"wrote {len(sizes)} shards (avg {sum(sizes)/len(sizes)/1024:.0f} KB, max {max(sizes)/1024:.0f} KB) "
          f"+ courses.json ({(out/'courses.json').stat().st_size/1024:.0f} KB) | total {total/1e6:.1f} MB")
    print("shard balance (min/max learners):", min(map(len, shards)), "/", max(map(len, shards)))
    probe = "U_10000168"
    if probe in recs:
        k = fnv1a(probe) % N_SHARDS
        back = json.loads((out / "s" / f"{k}.json").read_text(encoding="utf-8"))
        assert probe in back and len(back[probe]["r"]) == len(recs[probe])
        print(f"self-check ok: {probe} -> fnv1a={fnv1a(probe)} -> shard {k}")
    print("schools:", Counter(c["s"] for c in courses_out).most_common(5))


if __name__ == "__main__":
    main()
