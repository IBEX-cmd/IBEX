// The chains configured beside the one a visitor lands on: one line per chain, each from a file of its own in
// this folder (<chain>.ts, the chain's facts). None yet. chainfacts.ts adds these to its table; it and the
// build's test load this file outside the app, so a chain's facts file imports nothing but a type.
import type { ChainFacts } from '../chainfacts.ts'

export const MORE_FACTS: Record<number, ChainFacts> = {
}
