import { describe, it, expect } from 'vitest';
import { Issuer } from '../../dte/entities/issuer.entity.js';
import { Rut } from '../../shared/rut.vo.js';
import { FiscalValidationError } from '../../dte/errors/fiscal-domain.error.js';
import {
  resolveCaratulaResolucion,
  CERTIFICATION_NRO_RESOL
} from './certification-caratula.js';

const issuerWithRealResolution = Issuer.create({
  rut: Rut.of('76123456-0'),
  razonSocial: 'Empresa Emisora SpA',
  giro: 'Servicios de TI',
  actividadEconomica: 620100,
  direccion: 'Av. Andrés Bello 2777',
  comuna: 'Las Condes',
  fchResol: '2026-09-01',
  nroResol: 80
});

const issuerWithoutResolution = Issuer.create({
  rut: Rut.of('76123456-0'),
  razonSocial: 'Empresa Emisora SpA',
  giro: 'Servicios de TI',
  actividadEconomica: 620100,
  direccion: 'Av. Andrés Bello 2777',
  comuna: 'Las Condes'
});

describe('resolveCaratulaResolucion (hito C1: carátula de certificación)', () => {
  it('en CERTIFICATION conserva la fecha configurada y usa número de resolución 0', () => {
    const result = resolveCaratulaResolucion(
      'CERTIFICATION',
      issuerWithRealResolution
    );

    expect(result).toEqual({
      fchResol: '2026-09-01',
      nroResol: CERTIFICATION_NRO_RESOL
    });
    expect(result.fchResol).toBe('2026-09-01');
    expect(result.nroResol).toBe(0);
  });

  it('en CERTIFICATION admite la fecha de la empresa sin exigir número de resolución configurado', () => {
    const issuer = Issuer.create({
      rut: Rut.of('76123456-0'),
      razonSocial: 'Empresa Emisora SpA',
      giro: 'Servicios de TI',
      actividadEconomica: 620100,
      direccion: 'Av. Andrés Bello 2777',
      comuna: 'Las Condes',
      fchResol: '2025-04-10'
    });

    expect(resolveCaratulaResolucion('CERTIFICATION', issuer)).toEqual({
      fchResol: '2025-04-10',
      nroResol: 0
    });
  });

  it('en CERTIFICATION rechaza si falta la fecha de resolución de la empresa', () => {
    expect(() =>
      resolveCaratulaResolucion('CERTIFICATION', issuerWithoutResolution)
    ).toThrow(FiscalValidationError);
  });

  it('en PRODUCTION usa la resolución configurada del emisor', () => {
    const result = resolveCaratulaResolucion(
      'PRODUCTION',
      issuerWithRealResolution
    );

    expect(result).toEqual({ fchResol: '2026-09-01', nroResol: 80 });
  });

  it('en PRODUCTION rechaza si el emisor no tiene resolución configurada', () => {
    expect(() =>
      resolveCaratulaResolucion('PRODUCTION', issuerWithoutResolution)
    ).toThrow(FiscalValidationError);
  });
});
