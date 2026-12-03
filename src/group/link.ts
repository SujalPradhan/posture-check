import QRCode from 'qrcode';

export const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{5}$/;
export const normalCode = (value: string) => value.toUpperCase().replace(/[-\s]/g, '');
export const validCode = (value: string) => CODE_PATTERN.test(value);

/** Join link on the current page: ?join=CODE. */
export function joinLink(code: string, base: { origin: string; pathname: string } = location): string {
  return `${base.origin}${base.pathname}?join=${code}`;
}

/** Reads a join code from ?join=CODE or #join=CODE. Returns null when absent or malformed. */
export function readJoinCode(loc: { search: string; hash: string } = location): string | null {
  const fromQuery = new URLSearchParams(loc.search).get('join');
  const fromHash = /^#join[=/]?([^&]*)/i.exec(loc.hash)?.[1];
  const code = normalCode(fromQuery ?? fromHash ?? '');
  return validCode(code) ? code : null;
}

export function qrSvg(link: string): Promise<string> {
  return QRCode.toString(link, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
}

export function qrDataUrl(link: string, width = 280): Promise<string> {
  return QRCode.toDataURL(link, { width, margin: 2, errorCorrectionLevel: 'M' });
}
