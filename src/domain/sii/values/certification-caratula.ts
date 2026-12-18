import { Issuer } from '../../dte/entities/issuer.entity.js';
import { FiscalValidationError } from '../../dte/errors/fiscal-domain.error.js';
import { SiiEnvironment } from './sii-domain.types.js';

export interface CaratulaResolucion {
  fchResol: string;
  nroResol: number;
}

/**
 * El número de resolución es fijo en certificación; la fecha corresponde
 * a la empresa registrada en ese ambiente y debe configurarse en el emisor.
 */
export const CERTIFICATION_NRO_RESOL = 0;

/**
 * Resuelve los valores de resolución (fchResol / nroResol) que debe llevar
 * la carátula del EnvioDTE según el ambiente SII.
 *
 * - CERTIFICATION: usa la fecha configurada para la empresa y número 0.
 *   Si falta la fecha, falla antes de consumir folio.
 * - PRODUCTION: usa la resolución configurada del emisor; si no está
 *   configurada, falla antes de consumir folio.
 */
export function resolveCaratulaResolucion(
  environment: SiiEnvironment,
  emisor: Issuer
): CaratulaResolucion {
  if (environment === 'CERTIFICATION') {
    if (emisor.fchResol === undefined) {
      throw new FiscalValidationError(
        'En certificación el emisor debe tener configurada fchResol con la fecha de resolución registrada para la empresa en ese ambiente antes de emitir. Configúrela vía PUT /tenants/issuer.'
      );
    }

    return {
      fchResol: emisor.fchResol,
      nroResol: CERTIFICATION_NRO_RESOL
    };
  }

  const fchResol = emisor.fchResol;
  const nroResol = emisor.nroResol;
  if (fchResol === undefined || nroResol === undefined) {
    throw new FiscalValidationError(
      'En producción el emisor debe tener configurados fchResol y nroResol (resolución de autorización de facturación electrónica) antes de emitir. Configúrelos vía PUT /tenants/issuer.'
    );
  }

  return { fchResol, nroResol };
}
