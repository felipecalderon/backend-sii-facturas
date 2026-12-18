import { describe, expect, it, vi } from 'vitest';
import type { Model } from 'mongoose';
import { TipoDte } from '../../../domain/dte/values/dte-type.vo.js';
import { NoActiveCafError } from '../../../domain/folio/errors/folio-domain.error.js';
import type { CafDocument } from './schemas/caf.schema.js';
import { MongoFolioRepository } from './mongo-folio.repository.js';

describe('MongoFolioRepository — aislamiento de CAF sin conexión a MongoDB', () => {
  it.each([
    { tipo: 56, ambiente: 'CERTIFICATION', idk: 100, otro: 300 },
    { tipo: 61, ambiente: 'CERTIFICATION', idk: 100, otro: 300 },
    { tipo: 34, ambiente: 'CERTIFICATION', idk: 100, otro: 300 },
    { tipo: 33, ambiente: 'CERTIFICATION', idk: 100, otro: 300 },
    { tipo: 34, ambiente: 'PRODUCTION', idk: 300, otro: 100 }
  ] as const)('filtra el incremento atómico y el diagnóstico para $tipo en $ambiente', async ({
    tipo, ambiente, idk, otro
  }) => {
    const model = {
      findOneAndUpdate: vi.fn().mockResolvedValue(null),
      findOne: vi.fn().mockReturnValue({ sort: vi.fn().mockResolvedValue(null) })
    };
    const repo = new MongoFolioRepository(model as unknown as Model<CafDocument>);
    await expect(repo.allocateNextFolio('tenant-a', TipoDte.of(tipo), ambiente, '76123456-0'))
      .rejects.toThrow(NoActiveCafError);

    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update] = model.findOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({
      tenantId: 'tenant-a', tipoDte: tipo, rutEmisor: '76123456-0', activo: true,
      $expr: { $lt: ['$ultimoFolioAsignado', '$rangoHasta'] }
    });
    expect(update).toEqual({ $inc: { ultimoFolioAsignado: 1 } });
    expect(`<IDK>${idk}</IDK>`).toMatch(filter.cafXml);
    expect(`<IDK>${otro}</IDK>`).not.toMatch(filter.cafXml);
    expect('<IDK>999</IDK>').not.toMatch(filter.cafXml);
    if (tipo === 56 || tipo === 61) {
      expect(`<TD>${tipo}</TD>`).toMatch(filter.$and[0].cafXml);
      expect(`<TD>${tipo === 56 ? 61 : 56}</TD>`).not.toMatch(filter.$and[0].cafXml);
    }
    expect(model.findOne.mock.calls[0][0]).toEqual({
      ...(filter.$and ? { $and: filter.$and } : {}),
      tenantId: 'tenant-a', tipoDte: tipo, rutEmisor: '76123456-0', cafXml: filter.cafXml
    });
  });
});
