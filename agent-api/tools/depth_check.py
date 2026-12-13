"""Holds lib/depth.js against the keeper's own depth_usd (up_keeper/vaultkeeper_v2.py), for every pool of the
list at one block: the same spot, liquidity, levels and raw tick answers go into the keeper's function, with
its 25,000-dollar cap and its limit of reads lifted, and the two dollar figures must agree. Read only.

    PYTHONPATH=. .venv/bin/python agent-api/tools/depth_check.py      (exit 0: every pool agrees)
"""
import json, os, subprocess, sys

from up_keeper import vaultkeeper_v2 as vk

HERE = os.path.dirname(os.path.abspath(__file__))
TOLERANCE = 1e-6      # relative; the keeper counts in floating point, the API in whole numbers
FLOOR_USD = 0.02      # the API rounds each side down to raw units and the sum to a cent


def main() -> int:
    run = subprocess.run(["node", os.path.join(HERE, "depth_dump.mjs")], capture_output=True, text=True, timeout=120)
    if run.returncode != 0:
        print("the dump failed:", run.stderr.strip()[:300])
        return 2
    data = json.loads(run.stdout)
    vk.PUBLIC_REF_CAP_USD = float("inf")
    vk.PUBLIC_WALK_MAX_READS = 10 ** 9
    bad = checked = skipped = 0
    for p in data["pools"]:
        if p.get("skipped"):
            skipped += 1
            continue
        calls = p["calls"]

        def read(data_hex, calls=calls):
            return bytes.fromhex(calls[data_hex][2:])   # KeyError: the keeper wants a read the API did not make

        usd0, usd1 = 1.0001 ** p["l0"] / 1e6, 1.0001 ** p["l1"] / 1e6
        try:
            theirs = vk.depth_usd(read, p["spacing"], p["spot"], int(p["liquidity"]), usd0, usd1)
        except KeyError as e:
            print(f"FAIL {p['pool']}: the keeper's walk asked for a read the API did not make ({str(e)[:24]})")
            bad += 1
            continue
        ours = int(p["usdg"]) / 1e6
        checked += 1
        if abs(ours - theirs) > max(FLOOR_USD, TOLERANCE * theirs):
            print(f"FAIL {p['pool']}: API {ours:.6f}  keeper {theirs:.6f}")
            bad += 1
    print(f"block {data['block']}: {checked} pools compared, {skipped} skipped (no figure), {bad} differ")
    if bad or checked == 0:
        return 1
    print("ALL POOLS AGREE WITH THE KEEPER'S depth_usd")
    return 0


if __name__ == "__main__":
    sys.exit(main())
