/** Is a newer build of the site out than the one this tab runs? Every build gives its entry script a name of
 *  its own (/assets/index-<hash>.js), and the page at "/" names it. No imports: buildname.test.mjs reads it. */

/** The entry script a page names, or null. Anything that is not our page (the edge's challenge, an error page)
 *  names none, and then nothing is concluded. */
export const entryOf = (html: string): string | null =>
  html.match(/<script[^>]*\ssrc="(\/assets\/index-[\w-]+\.js)"/)?.[1] ?? null

/** True only when both names are known and differ. */
export const isNewer = (mine: string | null, served: string | null): boolean => !!mine && !!served && mine !== served
