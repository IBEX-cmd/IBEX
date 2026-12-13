// For tools/depth_check.py: one depth read of the live list, with what each figure was made from. Read only.
import { depthRead } from '../lib/depth.js'
import { readStages } from '../lib/rpc.js'
const out = await depthRead({ readStages, keepRaw: true })
if (!out.raw) { console.error('the chain could not be read: ' + JSON.stringify(out.answer.chain)); process.exit(2) }
console.log(JSON.stringify({ block: out.block, pools: out.raw }))
