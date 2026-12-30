/**
 * Stub bundled only for Firefox builds, where native DOMParser is always available
 * in both extension pages and MV3 background scripts. Excluding linkedom removes
 * innerHTML/insertAdjacentHTML sinks that trigger AMO addons-linter warnings.
 */
export function parseHTML(_html: string): { document: Document } {
  throw new Error('Native DOMParser is expected in Firefox.');
}
