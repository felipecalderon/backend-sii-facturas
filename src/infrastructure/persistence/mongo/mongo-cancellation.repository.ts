import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type {
  CancellationRepository, CancellationRequest, CancellationSource
} from '../../../domain/dte/ports/cancellation.repository.js';
import type { CancellationDocument } from './schemas/cancellation.schema.js';

function sourceId(source: CancellationSource): string {
  return JSON.stringify([source.tenantId, source.environment, source.tipoDte, source.folio]);
}

@Injectable()
export class MongoCancellationRepository implements CancellationRepository {
  constructor(@InjectModel('InvoiceCancellation') private readonly model: Model<CancellationDocument>) {}

  public async find(source: CancellationSource) {
    return this.model.findById(sourceId(source)).lean().exec();
  }

  public async tryStart(request: CancellationRequest): Promise<boolean> {
    try {
      await this.model.create({ ...request, _id: sourceId(request) });
      return true;
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 11000) return false;
      throw err;
    }
  }

  public async release(request: CancellationRequest): Promise<void> {
    await this.model.deleteOne({ _id: sourceId(request), idempotencyKey: request.idempotencyKey });
  }

  public async flagForReview(request: CancellationRequest, folioNota?: number): Promise<void> {
    await this.model.updateOne(
      { _id: sourceId(request), idempotencyKey: request.idempotencyKey },
      { $set: { reviewRequired: true, folioNota } }
    );
  }
}
