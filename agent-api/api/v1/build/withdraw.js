// POST /api/v1/build/withdraw: the unsigned transaction that closes a position (docs/design_agent_api.md,
// sections 3 to 5). The body is {"address": "0x…", "positionId": "53"} and nothing else.
import { buildHandler } from '../../../lib/handler.js'
import { withdrawAnswer } from '../../../lib/withdraw_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', positionId: 'uint' },
  answer: async (b) => (BigInt(b.positionId) === 0n ? { status: 400, body: { error: 'positionId: not a position' } } : withdrawAnswer(b, { readAndSimulate })),
})
