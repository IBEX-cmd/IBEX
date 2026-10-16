import './landing.css'
import hero from './assets/ibex-hero.webp'
import wordmark from './assets/ibex-wordmark.png'
import tagline from './assets/ibex-tagline.png'
import feather from './assets/feather.png'
import head from './assets/ibex-head.png'

/** Deliberately spare. The lockup and the photograph carry it; anything that
 *  needs explaining — mechanics, fees, risks — lives in the docs. */
export default function Landing({ onLaunch }: { onLaunch: () => void }) {
  return (
    <div className="landing">
      <header className="top">
        <div className="lockup">
          {/* our own mark leads; the chain's feather sits second */}
          <img className="headmark" src={head} alt="" aria-hidden="true" />
          <div className="marks">
            <img className="wordmark" src={wordmark} alt="IBEX" />
            <img className="tagline" src={tagline} alt="Built to climb" />
          </div>
          <img className="feather" src={feather} alt="" aria-hidden="true" />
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
          <a href="https://t.me/IBEX_Portal" target="_blank" rel="noreferrer">Telegram</a>
          <a href="#/docs/terms">Terms</a>
        </nav>
        {/* Accurate as of now: Claude proposes bands, the deterministic keeper
            executes. Revisit once the manager clears its validation gate. */}
        <span className="managed">
          <svg className="sparkmark" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3.2 13.7 9 19.5 10.7 13.7 12.4 12 18.2 10.3 12.4 4.5 10.7 10.3 9 Z"
              fill="currentColor"/>
            <path d="M18.4 15.4 19.2 17.9 21.7 18.7 19.2 19.5 18.4 22 17.6 19.5 15.1 18.7 17.6 17.9 Z"
              fill="currentColor" opacity="0.7"/>
          </svg>
          AI-assisted band recommendations
        </span>
        <span className="muted">© 2026 IBEX · Non-custodial · Chain 4663</span>
      </footer>
    </div>
  )
}
