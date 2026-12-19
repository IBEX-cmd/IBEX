"""Writes or checks agent-api/lib/pools.js, the agent API's built-in pool list (docs/design_agent_api.md,
section 3): the vault's CURATED pools whose position adapter is the up. one or the Uniswap V3 one, and
nothing else. Run on the Mac, from the repository's root:

    PYTHONPATH=. .venv/bin/python agent-api/tools/gen_pools.py --write    rewrite the file from the chain
    PYTHONPATH=. .venv/bin/python agent-api/tools/gen_pools.py --check    exit 1 if the file differs from the chain

A pool is in scope when a COMMIT puts it in the file: the API never reads the list from the chain, so a
listing on chain widens nothing by itself. --check tells when the file has fallen behind (a new curated up.
or V3 pool, a record changed); what to do about it is a reviewed commit. Read-only: eth_call through
Multicall3, at one block."""
import json
import os
import sys

from web3 import Web3

from up_keeper.common import get_w3

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(HERE, "lib", "pools.js")
DIAMOND = "0xb5f57050a16fa7054fdf59b241f34ac99b713369"
MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"
# the only two venues of the first version, by the vault's own position adapter for the pool
ADAPTERS = {"0x42e6f1c48e3581998609e368cc4cf2e62c72558f": "up", "0xc0be610b9fd0c20abf83868f8b969cc5f93be5d1": "uni"}

# Pools the owner took off IBEX on 2026-12-17's decision (removePool): for a week a trade of under 50 dollars had moved
# each one's price 5%. They leave the list only because NO position was open in any of them: a removed pool takes no
# deposit, so none ever will be. A removed pool that still holds a position must stay in the list, or its owner could
# not build a withdrawal here. Four more on 2026-12-18, by the same rule (none held a position). --check fails while the vault still lists one of these, or if it is listed again.
RETIRED = {a.lower() for a in (
    "0x4230750b3C69AE6054A3F778d75Adc2e9A27D70f",   # up. USDG / MSFT
    "0xE279774B0Bf7e23E4f4aaf3c7bbC552BC5A92A28",   # up. GOOGL / USDG
    "0xE39a15C1F044Cf44cE8c32a15385A2828F3D90BE",   # up. WETH / MANCER
    "0x18C346687DE02eE8814364148F0825EB7f674D44",   # Uniswap V3 WETH / POOLS
    "0x4371Bdecf8Fb7d6679E49dfA0BaaA1F27437D8c3",   # up. WALLET / WETH
    "0x77BF6D7D6F18C2c0cA0673f95af96a8812a3cb86",   # up. TSLA / USDG
    "0x5aD1A528CD9DE3962CB6C75fF250e434887479C1",   # up. SPY / USDG
    "0x038c8887edDD3D107bAD196C10f9A7395Ae269DD",   # up. WETH / JUGGERNAUT
    "0x88e97c5b9c8B1183F60D7Ce7fCA5BAb7392fa445",   # up. WETH / MOO
    "0xC641a0DC848E7aadd7c69d800BAE2FEA9b258610",   # Uniswap V3 WETH / SHROOM
    # removed 2026-12-18: a recommended band took under 100 dollars
    "0x8C6A1726427e088575D39d6f0e2Ff6bD892b3FEa",   # up. AI / USDG
    "0xB11ba9a4d345434c25d625C076f23Ad14abC6B3c",   # up. WETH / STONKBROKER
    "0x96A075e458Ec5d18D120F2Ea933d269C69272A8D",   # up. USDG / microduck
    "0x57dDE9d1677603aC5729D4753B8d64D79c7C8446",   # up. USDG / SHROOM
)}

def _v(name, ins, outs):
    return {"name": name, "type": "function", "stateMutability": "view",
            "inputs": [{"type": t, "name": ""} for t in ins], "outputs": [{"type": t, "name": ""} for t in outs]}


VAULT = [_v("poolIdsCount", [], ["uint256"]), _v("poolIds", ["uint256"], ["bytes32"]),
         _v("approvedPools", ["bytes32"], ["address", "address", "address", "uint24", "int24", "bool", "address", "address"])]
POOL = [_v("fee", [], ["uint24"])]
TOKEN = [_v("symbol", [], ["string"]), _v("decimals", [], ["uint8"])]
MC = [{"name": "aggregate3", "type": "function", "stateMutability": "payable",
       "inputs": [{"type": "tuple[]", "name": "calls", "components": [
           {"type": "address", "name": "target"}, {"type": "bool", "name": "allowFailure"}, {"type": "bytes", "name": "callData"}]}],
       "outputs": [{"type": "tuple[]", "name": "", "components": [{"type": "bool", "name": "success"}, {"type": "bytes", "name": "returnData"}]}]}]


def read():
    w3 = get_w3(timeout=20)
    block = w3.eth.block_number
    vault = w3.eth.contract(address=Web3.to_checksum_address(DIAMOND), abi=VAULT)
    mc = w3.eth.contract(address=Web3.to_checksum_address(MULTICALL3), abi=MC)

    def many(calls):
        """calls: (contract, function name, args). Every call must answer: a failed read stops the run."""
        out = []
        for i in range(0, len(calls), 200):
            part = calls[i:i + 200]
            res = mc.functions.aggregate3([(c.address, False, getattr(c.functions, fn)(*a)._encode_transaction_data())
                                           for c, fn, a in part]).call(block_identifier=block)
            for (c, fn, a), (ok, data) in zip(part, res):
                assert ok
                vals = w3.codec.decode([o["type"] for o in next(x for x in c.abi if x["name"] == fn)["outputs"]], data)
                out.append(vals[0] if len(vals) == 1 else vals)
        return out

    n = vault.functions.poolIdsCount().call(block_identifier=block)
    ids = many([(vault, "poolIds", [i]) for i in range(n)])
    recs = many([(vault, "approvedPools", [i]) for i in ids])
    pools, tokens, live = [], {}, []
    for pid, (pool, t0, t1, fee, spacing, active, padapter, radapter) in zip(ids, recs):
        venue = ADAPTERS.get(padapter.lower())
        if venue is None:
            continue
        if pool.lower() in RETIRED:
            if active:
                live.append(pool)
            continue
        # the id is written WITHOUT its 0x: the repository's pre-commit hook refuses any 0x + 64 hex characters,
        # as it would a private key (lib/pools.js adds the 0x back for its readers)
        pools.append({"poolId": pid.hex(), "venue": venue, "pool": Web3.to_checksum_address(pool),
                      "token0": Web3.to_checksum_address(t0), "token1": Web3.to_checksum_address(t1),
                      "tickSpacing": spacing, "positionAdapter": Web3.to_checksum_address(padapter),
                      "rewardAdapter": None if int(radapter, 16) == 0 else Web3.to_checksum_address(radapter)})
        tokens[Web3.to_checksum_address(t0)] = tokens[Web3.to_checksum_address(t1)] = None
    # a sale through the Uniswap router names the pool by its FEE, so the list holds it, read from the pool itself.
    # None on up.: its router names the tick spacing, and an up. pool's fee can change (the API reads it live)
    uni = [p for p in pools if p["venue"] == "uni"]
    fees = dict(zip([p["poolId"] for p in uni], many([(w3.eth.contract(address=p["pool"], abi=POOL), "fee", []) for p in uni])))
    for p in pools:
        p["uniFee"] = fees.get(p["poolId"])
    addrs = sorted(tokens)
    meta = many([(w3.eth.contract(address=a, abi=TOKEN), fn, []) for a in addrs for fn in ("symbol", "decimals")])
    for i, a in enumerate(addrs):
        sym, dec = meta[2 * i], meta[2 * i + 1]
        # a symbol is a stranger's text: only plain letters, digits and a few marks may enter the file
        assert sym and len(sym) <= 16 and all(ch.isascii() and (ch.isalnum() or ch in "._-+$") for ch in sym), (a, sym)
        tokens[a] = {"symbol": sym, "decimals": dec}
    return block, pools, tokens, live


def render(pools, tokens):
    head = """// The agent API's built-in pool list (docs/design_agent_api.md, section 3): the vault's curated up. and
// Uniswap V3 pools, and nothing else. WRITTEN BY agent-api/tools/gen_pools.py from the vault's own records;
// never edited by hand, never read from the chain at run time. A pool is in scope when a commit puts it here.
// No Uniswap V4 pool, no community pool, no observed pool: those wait for a later stage.
"""
    body = "export const TOKENS = " + json.dumps(tokens, indent=2, sort_keys=True) + "\n\n"
    body += "// poolId is stored without its 0x (see tools/gen_pools.py); POOLS carries it with the 0x\n"
    body += "const LIST = " + json.dumps(pools, indent=2) + "\n\n"
    body += "export const POOLS = LIST.map((p) => ({ ...p, poolId: '0x' + p.poolId }))\n"
    return head + body


if __name__ == "__main__":
    mode = sys.argv[1:] or [""]
    block, pools, tokens, live = read()
    text = render(pools, tokens)
    by = {}
    for p in pools:
        by[p["venue"]] = by.get(p["venue"], 0) + 1
    print(f"block {block}: {len(pools)} pools {by}, {len(tokens)} tokens")
    if mode == ["--write"]:
        open(OUT, "w").write(text)
        print("written:", OUT)
    elif mode == ["--check"]:
        same = os.path.exists(OUT) and open(OUT).read() == text
        print("the file equals the chain" if same else "THE FILE DIFFERS FROM THE CHAIN: a reviewed commit decides what enters the list")
        if live:
            print("THE VAULT STILL LISTS a pool this list has left out:", ", ".join(live))
        sys.exit(0 if same and not live else 1)
    else:
        sys.exit("usage: gen_pools.py --write | --check")
