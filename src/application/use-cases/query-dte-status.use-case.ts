import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import type { SiiDteStatusGateway } from '../../domain/sii/ports/sii-gateway.port.js';
import type { SiiDteStatusResult, SiiEnvironment } from '../../domain/sii/values/sii-domain.types.js';
import {
  readStandaloneCreditNoteData, readVerifiedDteQueryData
} from '../../infrastructure/xml/signed-dte-query-data.js';
import { configuredCafEnvironment } from '../../domain/folio/caf-environment.js';
import type { AuthenticateSiiUseCase } from './authenticate-sii.use-case.js';

export interface QueryDteStatusDto {
  tenantId: string;
  tipoDte: number;
  environment?: SiiEnvironment;
  folio: number;
  signedDteXml?: string;
  envioDteXml?: string;
}

export class QueryDteStatusUseCase {
  private readonly authenticateSii: Pick<AuthenticateSiiUseCase, 'execute'>;
  private readonly gateway: SiiDteStatusGateway;

  constructor(
    authenticateSii: Pick<AuthenticateSiiUseCase, 'execute'>,
    gateway: SiiDteStatusGateway
  ) {
    this.authenticateSii = authenticateSii;
    this.gateway = gateway;
  }

  public async execute(dto: QueryDteStatusDto): Promise<SiiDteStatusResult> {
    const missingEnvelope = dto.envioDteXml == null;
    if (!dto.signedDteXml || (missingEnvelope && (dto.tipoDte !== 61 ||
        dto.environment !== 'CERTIFICATION' || configuredCafEnvironment() !== 'CERTIFICATION'))) {
      throw new FiscalValidationError('La consulta requiere el DTE firmado y su sobre EnvioDTE guardado');
    }

    // Un sobre presente pero inválido nunca habilita el diagnóstico sin sobre.
    const data = dto.envioDteXml == null
      ? await readStandaloneCreditNoteData(dto.signedDteXml, dto.folio)
      : readVerifiedDteQueryData(dto.signedDteXml, dto.envioDteXml, dto.tipoDte, dto.folio);
    const environment = dto.environment ?? 'CERTIFICATION';
    const { token } = await this.authenticateSii.execute({
      tenantId: dto.tenantId,
      environment
    });
    return this.gateway.queryDteStatus({ ...data, token, env: environment });
  }
}
