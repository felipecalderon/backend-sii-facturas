import type { SiiEnvironment } from '../../sii/values/sii-domain.types.js';

export interface CancellationSource {
  tenantId: string;
  environment: SiiEnvironment;
  tipoDte: number;
  folio: number;
}

export interface CancellationRequest extends CancellationSource {
  idempotencyKey: string;
  razonRef: string;
}

export interface CancellationRecord extends CancellationRequest {
  reviewRequired?: boolean;
  folioNota?: number;
}

export interface CancellationRepository {
  find(source: CancellationSource): Promise<CancellationRecord | null>;
  tryStart(request: CancellationRequest): Promise<boolean>;
  release(request: CancellationRequest): Promise<void>;
  flagForReview(request: CancellationRequest, folioNota?: number): Promise<void>;
}

export const CANCELLATION_REPOSITORY_TOKEN = 'CANCELLATION_REPOSITORY';
