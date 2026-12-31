import type { ChainFacts } from '../chainfacts.ts'

export const BASE_FACTS: ChainFacts = {
  id: 8453,
  name: 'Base',
  scan: 'https://base.blockscout.com',
  dexscreener: 'https://dexscreener.com/base',
  gecko: 'base',
  blob: 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/base/',
  lookbackBlocks: [200, 1_000, 5_000, 20_000, 45_000],
  indexStaleBlocks: 3000,
  routePrefix: '/base',
  keyPrefix: 'base.',
  gasKeptEth: '0.0003',
  bundled: false,
  hotPools: false,
  simulator: false,
  inSwitch: true,
  colours: { accent: '#96c0ff', fill: '#5b9dff', onFill: '#04101f', accentDim: '#3068d0', bandEdge: '#5b9dff', selBg: '#101a2e66', dot: '#96c0ff' },
  preview: { colour: '#e8efe9', word: 'white' },
  badge: { text: 'Base', colour: '#0000ff', onColour: '#ffffff' },
  mark: '/chainmarks/base.svg',
}
