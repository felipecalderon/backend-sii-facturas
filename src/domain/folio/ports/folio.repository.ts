import { Caf } from '../entities/caf.entity.js';
import { TipoDte } from '../../dte/values/dte-type.vo.js';
import type { SiiEnvironment } from '../../sii/values/sii-domain.types.js';

export interface FolioStatus {
  rangoDesde: number;
  rangoHasta: number;
  ultimoAsignado: number;
  disponibles: number;
  activo: boolean;
}

export interface SaveCafResult {
  caf: Caf;
  created: boolean;
}

export interface FolioRepository {
  saveCaf(caf: Caf): Promise<SaveCafResult>;
  findActiveCaf(tenantId: string, tipoDte: TipoDte, environment?: SiiEnvironment): Promise<Caf | null>;
  allocateNextFolio(
    tenantId: string,
    tipoDte: TipoDte,
    environment: SiiEnvironment,
    rutEmisor?: string
  ): Promise<{ folio: number; caf: Caf }>;
  getFolioStatus(
    tenantId: string,
    tipoDte: TipoDte,
    environment?: SiiEnvironment
  ): Promise<FolioStatus | null>;
}

export const FOLIO_REPOSITORY_TOKEN = 'FOLIO_REPOSITORY';
