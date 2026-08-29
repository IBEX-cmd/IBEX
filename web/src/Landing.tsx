import './landing.css'
import hero from './assets/ibex-hero.webp'
import wordmark from './assets/ibex-wordmark.png'
import tagline from './assets/ibex-tagline.png'
import feather from './assets/feather.png'

/** Deliberately spare. The lockup and the photograph carry it; anything that
 *  needs explaining — mechanics, fees, risks — lives in the docs. */
export default function Landing({ onLaunch }: { onLaunch: () => void }) {
  return (
    <div className="landing">
      <header className="top">
        <div className="lockup">
          <img className="feather" src={feather} alt="" aria-hidden="true" />
          <div className="marks">
            <img className="wordmark" src={wordmark} alt="IBEX" />
            <img className="tagline" src={tagline} alt="Built to climb" />
          </div>
        </div>
        <p className="lede">Optimizing your yield on Robinhood Chain.</p>
        <button className="primary" onClick={onLaunch}>Launch App</button>
      </header>

      <div className="hero-wrap">
        <img className="hero-img" src={hero} alt="" aria-hidden="true" />
      </div>

      <footer className="lfoot">
        <nav className="flinks">
          <a href="#/docs">Docs</a>
          <a href="https://robinhoodchain.blockscout.com/address/0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed"
            target="_blank" rel="noreferrer">Contracts</a>
          <a href="https://x.com/IBEX_Robinhood" target="_blank" rel="noreferrer">X</a>
        </nav>
        <span className="managed">
          <svg className="claudemark" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4.7 16.3 9.1 6.2c.3-.7.9-1.1 1.6-1.1h.7c.7 0 1.3.4 1.6 1.1l4.4 10.1"
              fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            <path d="M7.2 12.9h7.9" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round"/>
          </svg>
          Managed by Claude
        </span>
        <span className="muted">Non-custodial · Chain 4663</span>
      </footer>
    </div>
  )
}
