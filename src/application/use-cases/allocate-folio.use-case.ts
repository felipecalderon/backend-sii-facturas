import { FolioRepository } from '../../domain/folio/ports/folio.repository.js';
import { TipoDte } from '../../domain/dte/values/dte-type.vo.js';
import { Caf } from '../../domain/folio/entities/caf.entity.js';
import { Invoice } from '../../domain/dte/entities/invoice.entity.js';
import { TenantMismatchError } from '../../domain/folio/errors/folio-domain.error.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import { configuredCafEnvironment } from '../../domain/folio/caf-environment.js';
import type { SiiEnvironment } from '../../domain/sii/values/sii-domain.types.js';

export interface AllocateFolioDto {
  tenantId: string;
  tipoDte: number;
  environment?: SiiEnvironment;
  invoice?: Invoice;
}

export interface AllocateFolioResult {
  folio: number;
  tenantId: string;
  tipoDte: number;
  caf: Caf;
  invoice?: Invoice;
}

export class AllocateFolioUseCase {
  constructor(private readonly folioRepository: FolioRepository) {}

  public async execute(dto: AllocateFolioDto): Promise<AllocateFolioResult> {
    if (dto.invoice && dto.invoice.tenantId !== dto.tenantId) {
      throw new TenantMismatchError(dto.tenantId, dto.invoice.tenantId);
    }

    const tipoDteVo = TipoDte.of(dto.tipoDte);
    if (dto.invoice && dto.invoice.tipoDte.code !== tipoDteVo.code) {
      throw new FiscalValidationError('El tipo de DTE solicitado difiere del tipo de la factura');
    }
    const { folio, caf } = await this.folioRepository.allocateNextFolio(
      dto.tenantId,
      tipoDteVo,
      dto.environment ?? configuredCafEnvironment(),
      dto.invoice?.emisor.rut.toCanonical()
    );

    if (dto.invoice) {
      dto.invoice.assignFolio(folio);
    }

    return {
      folio,
      tenantId: dto.tenantId,
      tipoDte: tipoDteVo.code,
      caf,
      invoice: dto.invoice
    };
  }
}
