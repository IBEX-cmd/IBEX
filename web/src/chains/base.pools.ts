import { NET } from '../net'
import { pid, v4PoolId, type VaultPool } from '../pooltools'

const T_CBBTC = '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf' as const

export const BASE_POOLS: VaultPool[] = [
  {
    poolId: pid('uni:WETH/USDC:f3000'),
    label: 'WETH / USDC · 0.3%', venue: 'uni',
    pool: '0x6c561B446416E1A00E8E93E221854d6eA4171372',
    token0: { symbol: 'WETH', decimals: 18, addr: NET.weth }, token1: { symbol: 'USDC', decimals: 6, addr: NET.dollarToken },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:WETH/cbBTC:f500'),
    label: 'WETH / cbBTC · 0.05%', venue: 'uni',
    pool: '0x7AeA2E8A3843516afa07293a10Ac8E49906dabD1',
    token0: { symbol: 'WETH', decimals: 18, addr: NET.weth }, token1: { symbol: 'cbBTC', decimals: 8, addr: T_CBBTC },
    tickSpacing: 10, gauged: false,
  },
  {
    poolId: pid('uni:USDC/cbBTC:f500'),
    label: 'USDC / cbBTC · 0.05%', venue: 'uni',
    pool: '0xfBB6Eed8e7aa03B138556eeDaF5D271A5E1e43ef',
    token0: { symbol: 'USDC', decimals: 6, addr: NET.dollarToken }, token1: { symbol: 'cbBTC', decimals: 8, addr: T_CBBTC },
    tickSpacing: 10, gauged: false,
  },
  {
    poolId: pid('v4b:ETH/cbBTC:f500'),
    label: 'WETH / cbBTC · 0.05%', venue: 'v4',
    pool: '0xa5cBf6Eb723d6AD7084Ff314B7A4f245f87f2be0',
    token0: { symbol: 'WETH', decimals: 18, addr: NET.weth }, token1: { symbol: 'cbBTC', decimals: 8, addr: T_CBBTC },
    tickSpacing: 10, gauged: false, v4Id: v4PoolId('0x0000000000000000000000000000000000000000', T_CBBTC, 500, 10),
  },
]
export const BASE_STOCKS: readonly string[] = []
