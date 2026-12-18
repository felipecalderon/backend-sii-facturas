import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { CancelInvoiceUseCase } from '../../application/use-cases/cancel-invoice.use-case.js';
import { CancellationsController } from './cancellations.controller.js';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

it('expone la anulación por factura y su consulta local sin aceptar importes del cliente', async () => {
  const scope = { tenantId: 'tenant-test', folio: 7, tipoDte: 34, environment: 'CERTIFICATION' };
  const pending = { estadoAnulacion: 'PENDING', notaCredito: { tipoDte: 61, folio: 9 } };
  const service = {
    execute: vi.fn().mockResolvedValueOnce({ ...pending, isDuplicate: false })
      .mockResolvedValueOnce({ ...pending, isDuplicate: true }),
    status: vi.fn().mockResolvedValue(pending)
  };
  const module = await Test.createTestingModule({
    controllers: [CancellationsController],
    providers: [{ provide: CancelInvoiceUseCase, useValue: service }]
  }).compile();
  const app = module.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  await app.init();
  try {
    const spec = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    const operation = spec.paths['/invoices/{folio}/cancel'].post!;
    expect(operation.parameters).toContainEqual(expect.objectContaining({
      name: 'tipoDte', in: 'query', schema: expect.objectContaining({ enum: [33, 34, 61] })
    }));
    expect(spec.components?.schemas?.CancellationStatusDto).toMatchObject({
      properties: { notaDebito: expect.anything(), estadoComercialFactura: expect.anything() }
    });
    const http = request(app.getHttpServer());
    const query = { tipoDte: 34, environment: 'CERTIFICATION' };
    const cancel = () => http.post('/invoices/7/cancel').query(query)
      .set('x-tenant-id', scope.tenantId).send({ razonRef: 'Anulación', montoTotal: 1, folio: 99 });
    await cancel().expect(400);
    await cancel().set('Idempotency-Key', 'key-1').expect(202);
    await cancel().set('Idempotency-Key', 'key-1').expect(200);
    expect(service.execute).toHaveBeenCalledWith({
      ...scope, razonRef: 'Anulación', idempotencyKey: 'key-1'
    });
    await http.get('/invoices/7/cancellation').query(query)
      .set('x-tenant-id', scope.tenantId).expect(200, pending);
    expect(service.status).toHaveBeenCalledWith(scope);
    const credit = { tipoDte: 61, environment: 'CERTIFICATION' };
    service.execute.mockResolvedValueOnce({ ...pending, isDuplicate: false });
    await http.post('/invoices/85/cancel').query(credit).set('x-tenant-id', scope.tenantId)
      .set('Idempotency-Key', 'nd-85').send({}).expect(202);
    expect(service.execute).toHaveBeenLastCalledWith({
      ...credit, tenantId: scope.tenantId, folio: 85,
      razonRef: 'Anulación total de nota de crédito', idempotencyKey: 'nd-85'
    });
    await http.get('/invoices/85/cancellation').query(credit).set('x-tenant-id', scope.tenantId).expect(200);
    expect(service.status).toHaveBeenLastCalledWith({ ...credit, tenantId: scope.tenantId, folio: 85 });
    await http.post('/invoices/7/cancel').query(query).set('x-tenant-id', scope.tenantId)
      .set('Idempotency-Key', 'sin-razon').send({}).expect(400);
  } finally {
    await app.close();
  }
});
