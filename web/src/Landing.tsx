import './landing.css'

/** Topographic contour backdrop — the brand's visual language.
 *  Nested closed curves, densest where the "slope" is steepest, drawn
 *  once as inline SVG so the page stays self-contained. */
function Contours() {
  const rings = Array.from({ length: 14 }, (_, i) => {
    const t = i / 13
    const rx = 120 + t * 620
    const ry = 70 + t * 300
    return (
      <ellipse key={i} cx="640" cy="420" rx={rx} ry={ry}
        transform={`rotate(-8 640 420)`}
        opacity={0.5 - t * 0.34} />
    )
  })
  return (
    <svg className="contours" viewBox="0 0 1280 720" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
      <g fill="none" stroke="currentColor" strokeWidth="1">{rings}</g>
    </svg>
  )
}

function Peak() {
  return (
    <svg className="peakmark" viewBox="0 0 48 34" aria-hidden="true">
      <path d="M2 32 L16 8 L24 20 L32 4 L46 32 Z" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinejoin="round" />
    </svg>
  )
}

const STATS = [
  { k: 'Performance fee', v: '4%', note: 'on earnings only — never on principal' },
  { k: 'Custody', v: 'None', note: 'positions stay yours; withdraw any time' },
  { k: 'Keeping', v: 'Metered', note: 'you prepay gas; every charge is on-chain' },
]

const STEPS = [
  { n: '01', h: 'Deposit into a range', p: 'One or both tokens. Pick a band, or take the recommendation computed from recorded pool behaviour.' },
  { n: '02', h: 'The keeper holds your footing', p: 'When price leaves your band, the vault re-centres it — on-chain gates decide, not us. Auto-compound if you want it.' },
  { n: '03', h: 'Earn while in range', p: 'Trading fees plus gauge emissions on gauged pools. Claim whenever; the position never leaves your control.' },
]

export default function Landing({ onLaunch }: { onLaunch: () => void }) {
  return (
    <div className="landing">
      <Contours />
      <nav className="lnav">
        <span className="brand"><Peak /> IBEX</span>
        <div className="lnav-right">
          <a href="https://robinhoodchain.blockscout.com/address/0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed"
            target="_blank" rel="noreferrer">Contracts</a>
          <button className="ghost" onClick={onLaunch}>Launch App</button>
        </div>
      </nav>

      <header className="hero">
        <h1>Built to climb<span className="dash"> — </span><em>stays in balance.</em></h1>
        <p className="lede">
          Automated liquidity management on Robinhood Chain. Your concentrated
          position tracks the price instead of falling out of range behind it —
          and it stays in your custody the entire time.
        </p>
        <div className="cta">
          <button className="primary" onClick={onLaunch}>Launch App</button>
          <span className="chainnote">Robinhood Chain · up. + Uniswap V3</span>
        </div>
      </header>

      <section className="stats">
        {STATS.map((s) => (
          <div className="stat" key={s.k}>
            <span className="stat-k">{s.k}</span>
            <span className="stat-v">{s.v}</span>
            <span className="stat-n">{s.note}</span>
          </div>
        ))}
      </section>

      <section className="how">
        <h2>How it works</h2>
        <div className="steps">
          {STEPS.map((s) => (
            <article className="step" key={s.n}>
              <span className="stepnum">{s.n}</span>
              <h3>{s.h}</h3>
              <p>{s.p}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="transparency">
        <h2>What we publish</h2>
        <ul>
          <li><b>Every contract is verified.</b> Vault, libraries, adapters and the gas meter — read the source before you deposit.</li>
          <li><b>Every keeper action is priced on-chain.</b> The meter measures the gas it used and charges your prepaid tank at a capped price. Nothing is our word against yours.</li>
          <li><b>Rebalancing costs money.</b> Re-centring pays swap fees; in a strong trend that cost is real. Recommended bands come from recorded pool behaviour, not marketing.</li>
        </ul>
      </section>

      <footer className="lfoot">
        <span><Peak /> IBEX</span>
        <span className="muted">Non-custodial. Chain 4663.</span>
      </footer>
    </div>
  )
}
