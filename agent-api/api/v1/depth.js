// GET /api/v1/depth (docs/design_agent_api.md, stage 4a): every pool of the list, the dollars a trade must
// bring to move its price 5%, and which tokens have a dollar price here. No environment variable is read.
import { getHandler } from '../../lib/handler.js'
import { keptDepth } from '../../lib/depth.js'
import { readStages } from '../../lib/rpc.js'

// The read itself is kept a minute an instance in lib/depth.js (a failed one two seconds), where the positions
// answer shares it; the text of the answer is kept a second here, so a burst is not re-serialised each time.
export default getHandler({
  answer: async () => (await keptDepth({ readStages })).answer,
  keepMs: () => 1_000,
})
