// POST /api/v1/build/deposit: the unsigned transactions that open a position (docs/design_agent_api.md, sections
// 4 and 5). The body holds exactly the nine fields below. An amount of "0" on one side makes it a one-token deposit.
import { buildHandler } from '../../../lib/handler.js'
import { depositAnswer } from '../../../lib/deposit_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', poolId: 'poolId', amount0: 'uint', amount1: 'uint', widthBps: 'uint', delaySeconds: 'uint', autoRebalance: 'bool', autoCompound: 'bool', stake: 'bool' },
  answer: (b) => depositAnswer(b, { readAndSimulate }),
})
