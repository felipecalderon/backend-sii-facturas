import { describe, expect, it, vi } from 'vitest';
import type { Model } from 'mongoose';
import { MongoCancellationRepository } from './mongo-cancellation.repository.js';
import { CancellationSchema, type CancellationDocument } from './schemas/cancellation.schema.js';

describe('Reserva de anulación en MongoDB sin conexión', () => {
  const original = {
    tenantId: 'tenant-test', environment: 'CERTIFICATION', tipoDte: 33, folio: 15,
    razonRef: 'Anulación', idempotencyKey: 'key-a'
  } as const;

  it('la unicidad de la factura es independiente de la clave de petición', async () => {
    const create = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce({ code: 11000 })
      .mockResolvedValueOnce({});
    const repository = new MongoCancellationRepository({ create } as unknown as Model<CancellationDocument>);
    expect(await repository.tryStart(original)).toBe(true);
    expect(await repository.tryStart({ ...original, idempotencyKey: 'key-b' })).toBe(false);
    expect(await repository.tryStart({ ...original, tipoDte: 34, idempotencyKey: 'key-c' })).toBe(true);
    const ids = create.mock.calls.map(([record]) => record._id);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).not.toBe(ids[2]);
    expect(CancellationSchema.indexes()).toContainEqual([
      { tenantId: 1, idempotencyKey: 1 }, expect.objectContaining({ unique: true })
    ]);
  });

  it('propaga fallos de base sin confundirlos con reintentos', async () => {
    const create = vi.fn().mockRejectedValue(new Error('fallo de conexión'));
    const repository = new MongoCancellationRepository({ create } as unknown as Model<CancellationDocument>);
    await expect(repository.tryStart(original)).rejects.toThrow('fallo de conexión');
  });
});
