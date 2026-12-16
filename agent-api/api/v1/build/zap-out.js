// POST /api/v1/build/zap-out: after a withdrawal has landed, the approval and then the sale that turn one of the two
// tokens it paid into the other (docs/design_agent_zap_out.md). The body holds exactly the three fields below.
// Nothing is kept between two requests: each answer asks the caller to send something and ask again.
import { buildHandler } from '../../../lib/handler.js'
import { zapOutAnswer } from '../../../lib/zap_build.js'
import { readTxAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', withdrawTx: 'hash', into: 'address' },
  keep: false,
  answer: async (b) => zapOutAnswer(b, { readTxAndSimulate }),
})
