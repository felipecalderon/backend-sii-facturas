import {
  BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Query, Res
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBody, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CancelInvoiceUseCase, DEBIT_REASON } from '../../application/use-cases/cancel-invoice.use-case.js';
import { TenantId } from '../../infrastructure/http/decorators/tenant-id.decorator.js';
import { IdempotencyKey } from '../../infrastructure/http/decorators/idempotency-key.decorator.js';
import { CancellationQueryDto, CancelInvoiceDto, CancellationStatusDto } from './dto/cancel-invoice.dto.js';

@ApiTags('invoices')
@ApiHeader({ name: 'x-tenant-id', required: true })
@Controller('invoices')
export class CancellationsController {
  constructor(private readonly cancelInvoice: CancelInvoiceUseCase) {}

  @Post(':folio/cancel')
  @ApiOperation({
    summary: 'Anular una factura con un 61 o una nota de crédito con un 56',
    description: 'El folio y tipoDte identifican el documento aceptado. Para tipoDte=61 solo se admite CERTIFICATION. El servidor copia los datos del XML y referencia únicamente el 61 con CodRef=1.'
  })
  @ApiBody({ type: CancelInvoiceDto, examples: {
    factura: { value: { razonRef: 'Anulación total de la factura' } },
    notaCredito: { value: {} }
  } })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiResponse({ status: 202, type: CancellationStatusDto, description: 'Solicitud registrada. Falta la aceptación del SII.' })
  @ApiResponse({ status: 200, type: CancellationStatusDto, description: 'Solicitud previa, sin nuevo envío.' })
  @ApiResponse({ status: 409, description: 'Conflicto de anulación o de clave de idempotencia.' })
  @ApiResponse({ status: 404, description: 'No existe el documento en el tenant y ambiente seleccionados.' })
  @ApiResponse({ status: 422, description: 'XML, referencia, período o datos fiscales inválidos.' })
  public async cancel(
    @TenantId() tenantId: string,
    @Param('folio', ParseIntPipe) folio: number,
    @Query() query: CancellationQueryDto,
    @Body() body: CancelInvoiceDto,
    @IdempotencyKey() key: string | undefined,
    @Res({ passthrough: true }) response: Response
  ) {
    if (!key) throw new BadRequestException('Se requiere Idempotency-Key');
    if (query.tipoDte !== 61 && !body?.razonRef?.trim()) {
      throw new BadRequestException('Se requiere razonRef para anular una factura');
    }
    const result = await this.cancelInvoice.execute({
      tenantId, folio, tipoDte: query.tipoDte, environment: query.environment,
      razonRef: body?.razonRef ?? DEBIT_REASON, idempotencyKey: key
    });
    response.status(result.isDuplicate ? 200 : 202);
    return result;
  }

  @Get(':folio/cancellation')
  @ApiOperation({
    summary: 'Consultar la cadena factura, nota de crédito y nota de débito',
    description: 'Consulta local. Sincronizar primero el estado del documento emitido con tipoDte=61 o tipoDte=56. Solo el 56 aceptado revierte el efecto comercial del 61.'
  })
  @ApiResponse({ status: 200, type: CancellationStatusDto, description: 'Estado de la operación y documentos relacionados.' })
  @ApiResponse({ status: 404, description: 'No existe solicitud para este documento.' })
  public async status(
    @TenantId() tenantId: string,
    @Param('folio', ParseIntPipe) folio: number,
    @Query() query: CancellationQueryDto
  ) {
    return this.cancelInvoice.status({
      tenantId, folio, tipoDte: query.tipoDte, environment: query.environment
    });
  }
}
