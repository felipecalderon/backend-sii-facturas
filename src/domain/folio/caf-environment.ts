import type { SiiEnvironment } from '../sii/values/sii-domain.types.js';
import { InvalidCafXmlError } from './errors/folio-domain.error.js';

// IDK identifica la clave del SII que firmó el CAF. También está en los
// CAF históricos, por lo que el filtro puede aplicarse dentro del $inc.
export function cafDocumentPattern(tipoDte: number): RegExp {
  return new RegExp('<TD>\\s*' + tipoDte + '\\s*</TD>');
}

export function cafKeyPattern(environment: SiiEnvironment): RegExp {
  if (environment === 'CERTIFICATION') return /<IDK>\s*100\s*<\/IDK>/;
  if (environment === 'PRODUCTION') return /<IDK>\s*300\s*<\/IDK>/;
  throw new InvalidCafXmlError('Ambiente SII desconocido');
}

export function configuredCafEnvironment(): SiiEnvironment {
  const env = process.env.SII_ENVIRONMENT || 'CERTIFICATION';
  if (env !== 'CERTIFICATION' && env !== 'PRODUCTION') {
    throw new InvalidCafXmlError('SII_ENVIRONMENT debe ser CERTIFICATION o PRODUCTION');
  }
  return env;
}
