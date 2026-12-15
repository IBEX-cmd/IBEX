// /api/read/positions: the same function as /api/v1/positions. Only the three read endpoints and the link endpoint answer under /api/read, so a
// reseller given this address passes on no transaction (the owner, 2026-12-15). Never add a build endpoint here.
export { default } from '../v1/positions.js'
