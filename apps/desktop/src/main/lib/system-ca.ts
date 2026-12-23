import tls from 'node:tls'

/**
 * Node's TLS (global fetch, https) trusts only its bundled Mozilla roots, while
 * Chromium (`net.fetch`, the renderer) trusts the OS store. A root only the OS
 * trusts, such as an antivirus or corporate proxy that re-signs HTTPS or a
 * private CA, then works in the browser and fails in main with "self signed
 * certificate in certificate chain", e.g. a custom AI endpoint. Adding the OS
 * roots to Node's defaults closes that gap. Sync's SPKI pins are checked on top
 * of the chain, so they still apply.
 */
export function trustSystemCertificates(): void {
  tls.setDefaultCACertificates([
    ...tls.getCACertificates('default'),
    ...tls.getCACertificates('system')
  ])
}
